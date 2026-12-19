/** Assembles fresh Pi sessions with explicit tools and no resource discovery. */
import {
  createAgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  isolatedRoleResources,
  roleGuidance,
  type EngineeringRole,
} from "./role-guidance.js";

type SessionOptions = NonNullable<Parameters<typeof createAgentSession>[0]>;
type ModelOptions = Pick<SessionOptions, "modelRuntime" | "model">;
type Tools = NonNullable<SessionOptions["customTools"]>;
const readOnlyTools = [
  "read",
  "grep",
  "find",
  "ls",
  "run_reproduction",
  "read_evidence",
];
const implementationTools = [
  ...readOnlyTools,
  "edit",
  "write",
  "inspect_diff",
  "run_check",
];

/** Creates a memory-only session and verifies its effective tool roster. */
export async function createIsolatedSession({
  cwd,
  agentDir,
  model,
  modelRuntime,
  guidance,
  tools,
  codexFetch,
}: ModelOptions & {
  cwd: string;
  agentDir: string;
  guidance: string;
  tools: Tools;
  codexFetch?: typeof fetch;
}) {
  const names = tools.map(({ name }) => name).sort();
  if (
    !model ||
    !modelRuntime ||
    !names.length ||
    new Set(names).size !== names.length
  )
    throw new Error("Expected explicit model, runtime and unique tools");
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model,
    modelRuntime,
    scopedModels: [{ model, thinkingLevel: "off" }],
    thinkingLevel: "off",
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager: SettingsManager.inMemory({
      compaction: { enabled: false },
      retry: { enabled: false },
      cacheWarming: "off",
    }),
    resourceLoader: isolatedRoleResources(guidance),
    noTools: "builtin",
    customTools: tools,
  });
  if (
    JSON.stringify(session.getActiveToolNames().sort()) !==
    JSON.stringify(names)
  ) {
    session.dispose();
    throw new Error("Unexpected Pi tool configuration");
  }
  // Use the native Pi OAuth adapter but force every Codex request through the fenced HTTP transport.
  if (codexFetch) {
    session.agent.streamFunction = (requested, context, options) => {
      if (
        requested !== model &&
        (requested.provider !== model.provider ||
          requested.id !== model.id ||
          requested.api !== model.api)
      )
        throw new Error("Unexpected Codex model route");
      return modelRuntime.streamSimple(model, context, {
        ...options,
        apiKey: undefined,
        fetch: codexFetch,
        transport: "sse",
        maxRetries: 0,
      });
    };
  }
  return session;
}

/** Opens a general role using only operations supplied by a trusted task adapter. */
export async function createEngineeringSession(
  options: ModelOptions & {
    cwd: string;
    agentDir: string;
    role: EngineeringRole;
    guidanceDigest: string;
    tools: Tools;
    codexFetch?: typeof fetch;
  },
) {
  const allowlist =
    options.role === "investigate" ? readOnlyTools : implementationTools;
  if (options.tools.some(({ name }) => !allowlist.includes(name)))
    throw new Error("Tool is not allowed for this engineering role");
  const pinned = await roleGuidance(
    options.role,
    "engineering",
    options.guidanceDigest,
  );
  return createIsolatedSession({ ...options, guidance: pinned.text });
}
