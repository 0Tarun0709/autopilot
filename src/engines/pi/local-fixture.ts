/** Uses fresh loopback Pi sessions to investigate and propose fixes for trusted fixtures. */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { sealCandidate } from "../../sandbox/candidate.js";
import { runFixture } from "../../sandbox/local.js";

const totals = z.strictObject({
  expected: z.number().int().nonnegative(),
  actual: z.number().int().nonnegative(),
});
const report = totals.extend({ summary: z.string().trim().min(1).max(160) });
const line = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x20-\x7e]+$/);
const proposal = z.strictObject({ replacement: line });
const evidenceRecord = z.strictObject({
  base: z.string().regex(/^[a-f0-9]{40}$/),
  investigation: report,
});

/** Runs a read-only fixture session without discovering project or user resources. */
export async function probeLocalPi({
  cwd,
  commit,
  port,
  modelId,
  providerId,
  upstreamApiKey,
  investigate = false,
  implementation,
  maxRequests = 3,
  signal,
}: {
  cwd: string;
  commit: string;
  port: number;
  modelId: string;
  providerId: string;
  upstreamApiKey?: string;
  investigate?: boolean;
  implementation?: z.input<typeof evidenceRecord>;
  maxRequests?: number;
  signal?: AbortSignal;
}) {
  if (
    !/^[a-z0-9-]{1,48}$/.test(providerId) ||
    !/^[\w.:/-]{1,128}$/.test(modelId) ||
    modelId.endsWith(":cloud") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isInteger(maxRequests) ||
    maxRequests < 0 ||
    maxRequests > 4
  )
    throw new Error("Invalid local inference limits");
  const deadline = AbortSignal.timeout(90_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  stop.throwIfAborted();
  const evidence = implementation
    ? evidenceRecord.parse(implementation)
    : undefined;
  if (evidence && (investigate || evidence.base !== commit))
    throw new Error(
      "Expected investigation evidence for the pinned implementation base",
    );
  const skill = evidence
    ? "implement-fix"
    : investigate
      ? "investigate-issue"
      : undefined;
  const guidance = skill
    ? await readFile(
        new URL(`../../../../skills/${skill}/SKILL.md`, import.meta.url),
        "utf8",
      )
    : undefined;
  const guidanceDigest = guidance
    ? createHash("sha256").update(guidance).digest("hex")
    : undefined;
  const scratch = await mkdtemp(join(tmpdir(), "autopilot-pi-"));
  let requests = 0;
  let failure: "quota_exhausted" | "local_unavailable" | undefined;
  let observed: string | undefined;
  let calls = 0;
  let investigation: z.infer<typeof report> | undefined;
  const sessionKey = randomUUID();
  const upstream = `http://127.0.0.1:${port}/v1/chat/completions`;
  const proxy = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${sessionKey}`) {
      res.writeHead(401).end();
      return;
    }
    if (requests >= maxRequests) {
      failure = "quota_exhausted";
      res.writeHead(429).end();
      return;
    }
    requests++;
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 32_768) throw new Error("Oversized model request");
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      const response = await fetch(upstream, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(upstreamApiKey
            ? { authorization: `Bearer ${upstreamApiKey}` }
            : {}),
        },
        body: JSON.stringify({
          ...payload,
          model: modelId,
          temperature: 0,
          max_tokens: 128,
          ...(observed !== undefined && (evidence || investigate)
            ? { response_format: { type: "json_object" } }
            : {}),
        }),
        redirect: "error",
        signal: stop,
      });
      if (!response.ok || !response.body)
        throw new Error("Local model unavailable");
      res.writeHead(200, {
        "content-type":
          response.headers.get("content-type") ?? "text/event-stream",
      });
      await pipeline(Readable.fromWeb(response.body), res, { signal: stop });
    } catch {
      failure ??= "local_unavailable";
      if (!res.headersSent) res.writeHead(503).end();
      else res.destroy();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("Local model broker did not bind");
    const modelsPath = join(scratch, "models.json");
    await writeFile(
      modelsPath,
      JSON.stringify({
        providers: {
          [`local-fixture-${providerId}`]: {
            api: "openai-completions",
            apiKey: sessionKey,
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [
              {
                id: modelId,
                contextWindow: 4096,
                maxTokens: 128,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );
    const modelRuntime = await ModelRuntime.create({
      authPath: join(scratch, "auth.json"),
      modelsPath,
    });
    const model = modelRuntime.getModel(`local-fixture-${providerId}`, modelId);
    if (!model) throw new Error("Local model configuration failed");
    const resourceLoader: ResourceLoader = {
      getExtensions: () => ({
        extensions: [],
        errors: [],
        runtime: createExtensionRuntime(),
      }),
      getSkills: () => ({ skills: [], diagnostics: [] }),
      getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [], diagnostics: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () =>
        guidance ??
        "Call read_fixture exactly once, then finish. No other tools are available.",
      getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [],
      getAppendSystemPromptSources: () => [],
      extendResources: () => {},
      reload: async () => {},
    };
    const { session } = await createAgentSession({
      cwd: scratch,
      agentDir: scratch,
      modelRuntime,
      model,
      scopedModels: [{ model, thinkingLevel: "off" }],
      thinkingLevel: "off",
      sessionManager: SessionManager.inMemory(scratch),
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: false },
        retry: { enabled: false },
      }),
      resourceLoader,
      noTools: "builtin",
      customTools: [
        {
          name: "read_fixture",
          label: "Read fixture",
          description: "Read the pinned fixture value from Docker.",
          parameters: Type.Object({}),
          /** Executes a fixed sandbox operation; never interprets model-supplied commands. */
          async execute() {
            if (++calls !== 1) throw new Error("Fixture tool quota exhausted");
            const result = await runFixture({
              cwd,
              commit,
              command: evidence ? "cat src/coupon.sh" : "cat src/fixture",
              signal: stop,
            });
            if (result.code !== 0 || result.outcome !== "exited")
              throw new Error("Fixture read failed");
            observed = evidence ? result.output : result.output.trim();
            return { content: [{ type: "text", text: observed }], details: {} };
          },
        },
      ],
    });
    const abort = () => {
      void session.abort();
    };
    stop.addEventListener("abort", abort, { once: true });
    try {
      stop.throwIfAborted();
      if (session.getActiveToolNames().join() !== "read_fixture")
        throw new Error("Unexpected Pi tool configuration");
      await session.prompt(
        evidence
          ? `Read the coupon source and propose a one-line fix. Investigation data: ${JSON.stringify(evidence.investigation)}`
          : investigate
            ? "Call read_fixture, then return only a JSON object with expected, actual, and summary."
            : "Use read_fixture to read the pinned coupon fixture.",
      );
      stop.throwIfAborted();
      const assistant = session.messages.filter(
        (message) => message.role === "assistant",
      );
      const last = assistant.at(-1);
      let candidate: Awaited<ReturnType<typeof sealCandidate>> | undefined;
      if (
        !failure &&
        observed &&
        calls === 1 &&
        last?.stopReason === "stop" &&
        (evidence || investigate)
      ) {
        try {
          const response: unknown = JSON.parse(
            (session.getLastAssistantText() ?? "")
              .trim()
              .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"),
          );
          if (evidence) {
            const { replacement } = proposal.parse(response);
            const source = observed.trimEnd().split("\n");
            const code = source.pop();
            if (
              code &&
              replacement !== code &&
              source.every((value) => value.startsWith("#"))
            ) {
              const bytes = Buffer.from(
                [...source, replacement, ""].join("\n"),
              ).toString("base64");
              // The proposal is data only; the fixed writer and path are platform-owned.
              candidate = await sealCandidate(
                cwd,
                commit,
                `printf '%s' '${bytes}' | base64 -d > src/coupon.sh`,
                { signal: stop },
              );
            }
          } else {
            const measured = totals.parse(JSON.parse(observed));
            const parsed = report.parse(response);
            if (
              parsed.expected === measured.expected &&
              parsed.actual === measured.actual
            )
              investigation = parsed;
          }
        } catch {
          stop.throwIfAborted();
          // Invalid output or a rejected change cannot produce an accepted result.
        }
      }
      const status =
        failure ??
        (observed !== undefined &&
        calls === 1 &&
        (!investigate || investigation !== undefined) &&
        (!evidence || candidate !== undefined) &&
        last?.stopReason === "stop"
          ? "observed"
          : "incomplete");
      return {
        status,
        observed,
        ...(status === "observed" && investigation
          ? { investigation, guidanceDigest, base: commit }
          : {}),
        ...(status === "observed" && candidate
          ? { candidate, guidanceDigest, base: commit }
          : {}),
        requests,
        inputTokens: assistant.reduce((total, m) => total + m.usage.input, 0),
        outputTokens: assistant.reduce((total, m) => total + m.usage.output, 0),
      };
    } finally {
      stop.removeEventListener("abort", abort);
      session.dispose();
    }
  } finally {
    proxy.close();
    proxy.closeAllConnections();
    await rm(scratch, { recursive: true, force: true });
  }
}
