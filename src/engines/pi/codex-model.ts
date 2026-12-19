/** Opt-in Pi Codex OAuth transport for a bounded, publication-disabled fixture run. */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const provider = "openai-codex";
const endpoint = "https://chatgpt.com/backend-api/codex/responses";
const settings = z.strictObject({
  model: z.string().trim().min(1),
  authPath: z.string().trim().min(1),
  includedUsage: z.literal("1"),
});

/** Requires a separate opt-in attesting that paid credits and auto-reload are off. */
export function configuredCodexModel(env: NodeJS.ProcessEnv) {
  return settings.parse({
    model: env.AUTOPILOT_CODEX_MODEL,
    authPath: env.AUTOPILOT_PI_AUTH_PATH || join(getAgentDir(), "auth.json"),
    includedUsage: env.AUTOPILOT_CODEX_INCLUDED_USAGE_ONLY,
  });
}

/** Reserves against the active lease before each actual HTTP request; redirects are errors. */
export function codexFetch(
  reserve: () => Promise<boolean>,
  signal: AbortSignal,
  forward = globalThis.fetch,
): typeof fetch {
  return async (url, init) => {
    if (String(url) !== endpoint || init?.method !== "POST")
      throw new Error("Unexpected Codex destination");
    const stop = init.signal ? AbortSignal.any([signal, init.signal]) : signal;
    stop.throwIfAborted();
    if (!(await reserve())) throw new Error("Codex request not authorized");
    stop.throwIfAborted();
    return forward(url, { ...init, signal: stop, redirect: "error" });
  };
}

/** Uses Pi's credential store directly; no model overrides, API keys, or copied credentials. */
export async function openCodexModel(
  config: ReturnType<typeof configuredCodexModel>,
  signal: AbortSignal,
) {
  const info = await stat(config.authPath);
  if (!info.isFile() || (info.mode & 0o077) !== 0)
    throw new Error("Expected a private Pi auth file");
  const runtime = await ModelRuntime.create({
    authPath: config.authPath,
    modelsPath: null,
    refreshOnCreate: false,
    signal,
  });
  const model = runtime.getPhysicalModel(provider, config.model);
  if (!model || model.api !== "openai-codex-responses")
    throw new Error("Unknown Pi Codex model");
  if (
    !(await runtime.listCredentials({ signal })).some(
      (credential) =>
        credential.providerId === provider && credential.type === "oauth",
    )
  )
    throw new Error("Sign in to openai-codex in Pi first");
  return { runtime, model };
}
