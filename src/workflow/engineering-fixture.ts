/** Runs one explicitly selected engineering fixture under a durable local lease. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Pool } from "pg";
import {
  claimEngineering,
  completeEngineering,
  recordEngineeringStage,
  reserveEngineeringRequest,
} from "../db/engineering-dispatch.js";
import type { RunKey } from "../db/run-leases.js";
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
    model = configuredLocalModel(),
    signal,
  }: {
    fixture: Task["fixture"];
    backend: Task["backend"];
    model?: Parameters<typeof startRequestBroker>[0];
    signal: AbortSignal;
  },
) {
  const config = localModelSettings.parse(model);
  signal.throwIfAborted();
  const claim = await claimEngineering(pool, key, backend, fixture.commit);
  if (!claim) return "not_claimed";
  const stop = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const scratch = await mkdtemp(join(tmpdir(), "autopilot-engineering-"));
  try {
    const broker = await startRequestBroker(
      config,
      () => reserveEngineeringRequest(pool, key, claim.token),
      stop,
    );
    try {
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
      const result = await engineerFixture({
        fixture,
        backend,
        guidance: claim.guidance,
        redact: config.apiKey ? [config.apiKey] : [],
        onStage: (role, audit) =>
          recordEngineeringStage(pool, key, claim.token, role, audit),
        signal: stop,
        session: {
          agentDir: scratch,
          modelRuntime: runtime,
          model: runtime.getModel(provider, config.model),
        },
      });
      stop.throwIfAborted();
      return (await completeEngineering(pool, key, claim.token, {
        outcome: "candidate_proposed",
        ...result,
      }))
        ? "candidate_proposed"
        : "lease_lost";
    } finally {
      broker.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
