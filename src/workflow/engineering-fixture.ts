/** Runs one explicitly selected engineering fixture under a durable local lease. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Pool } from "pg";
import {
  claimEngineering,
  completeEngineering,
  isEngineeringLeaseLive,
  recordEngineeringStage,
  reserveEngineeringRequest,
} from "../db/engineering-dispatch.js";
import type { RunKey } from "../db/run-leases.js";
import {
  codexFetch,
  configuredCodexModel,
  openCodexModel,
} from "../engines/pi/codex-model.js";
import { engineerFixture } from "../engines/pi/fixture-engineering.js";
import {
  localModelSettings,
  startRequestBroker,
} from "../engines/pi/request-broker.js";

type Task = Parameters<typeof engineerFixture>[0];

/** Reads the documented local model settings; hosted keys are not used. */
function configuredLocalModel() {
  return localModelSettings.parse({
    provider: process.env.AUTOPILOT_LOCAL_PROVIDER,
    model: process.env.AUTOPILOT_LOCAL_MODEL,
    port: Number(process.env.AUTOPILOT_LOCAL_PORT),
    apiKey: process.env.AUTOPILOT_LOCAL_API_KEY,
  });
}

/** Claims only a frozen run and stores a candidate proposal, never a publication decision. */
export async function runEngineeringFixture(
  pool: Pool,
  key: RunKey,
  {
    fixture,
    backend,
    model,
    signal,
  }: {
    fixture: Task["fixture"];
    backend: Task["backend"];
    model?: Parameters<typeof startRequestBroker>[0];
    signal: AbortSignal;
  },
) {
  const mode = process.env.AUTOPILOT_ENGINEERING_MODEL_SOURCE || "local";
  if (!model && mode !== "local" && mode !== "pi-codex")
    throw new Error("Unknown engineering model source");
  const codex =
    !model && mode === "pi-codex"
      ? configuredCodexModel(process.env)
      : undefined;
  const config = codex
    ? undefined
    : localModelSettings.parse(model ?? configuredLocalModel());
  signal.throwIfAborted();
  const claim = await claimEngineering(pool, key, backend, fixture.commit);
  if (!claim) return "not_claimed";
  const { token } = claim;
  const lifetime = new AbortController();
  const stop = AbortSignal.any([signal, lifetime.signal]);

  /** Stops work in progress when authority or the lease is lost, even between requests. */
  async function watchLease() {
    try {
      while (!stop.aborted) {
        await delay(1000, undefined, { signal: stop });
        if (!(await isEngineeringLeaseLive(pool, key, token))) {
          lifetime.abort();
          return;
        }
      }
    } catch {
      if (!stop.aborted) lifetime.abort();
    }
  }

  const scratch = await mkdtemp(join(tmpdir(), "autopilot-engineering-"));
  const watcher = watchLease();
  try {
    const reserve = () => reserveEngineeringRequest(pool, key, token);
    const broker = config
      ? await startRequestBroker(config, reserve, stop)
      : undefined;
    try {
      let session: Task["session"];
      if (codex) {
        const { runtime, model } = await openCodexModel(codex, stop);
        session = {
          agentDir: scratch,
          modelRuntime: runtime,
          model,
          codexFetch: codexFetch(reserve, stop),
        };
      } else {
        if (!config || !broker) throw new Error("Missing local model broker");
        const modelsPath = join(scratch, "models.json");
        const provider = `local-engineering-${config.provider}`;
        await writeFile(
          modelsPath,
          JSON.stringify({
            providers: {
              [provider]: {
                api: "openai-completions",
                apiKey: broker.key,
                baseUrl: broker.url,
                models: [
                  { id: config.model, contextWindow: 8192, maxTokens: 512 },
                ],
              },
            },
          }),
          { mode: 0o600 },
        );
        const runtime = await ModelRuntime.create({
          authPath: join(scratch, "auth.json"),
          modelsPath,
        });
        session = {
          agentDir: scratch,
          modelRuntime: runtime,
          model: runtime.getModel(provider, config.model),
        };
      }
      const result = await engineerFixture({
        fixture,
        backend,
        guidance: claim.guidance,
        redact: config?.apiKey ? [config.apiKey] : [],
        onStage: (role, audit) =>
          recordEngineeringStage(pool, key, claim.token, role, audit),
        signal: stop,
        session,
      });
      stop.throwIfAborted();
      return (await completeEngineering(pool, key, claim.token, {
        outcome: "candidate_proposed",
        ...result,
      }))
        ? "candidate_proposed"
        : "lease_lost";
    } finally {
      broker?.close();
    }
  } finally {
    lifetime.abort();
    await watcher;
    await rm(scratch, { recursive: true, force: true });
  }
}
