/** Runs the two general Pi roles on an explicitly selected trusted fixture. */
import { z } from "zod";
import { implementerEdit } from "./implementer-tools.js";
import { investigatorTools } from "./investigator-tools.js";
import { createEngineeringSession } from "./role-session.js";
import type { prepareFixtureBackend } from "../../sandbox/provider.js";

const text = z.string().trim().min(1).max(512);
const refs = z
  .array(z.string().regex(/^e[1-8]$/))
  .min(1)
  .max(8);
const investigation = z.strictObject({
  expected: text,
  observed: text,
  evidenceIds: refs,
  hypotheses: z.array(text).max(4),
  unknowns: z.array(text).max(4),
});
const implementation = z.strictObject({
  changed: text,
  limitations: z.array(text).max(4),
});
type SessionInput = Pick<
  Parameters<typeof createEngineeringSession>[0],
  "agentDir" | "model" | "modelRuntime"
>;

/** Hands validated, current-task observations to a fresh implementer before sealing. */
export async function engineerFixture({
  fixture,
  session,
  backend,
  guidance,
  signal,
  redact,
  onStage,
}: {
  fixture: {
    cwd: string;
    commit: string;
    issue: string;
    recipes: Readonly<Record<string, string>>;
    allowedPaths: readonly string[];
  };
  session: SessionInput;
  backend: Awaited<ReturnType<typeof prepareFixtureBackend>>;
  guidance: { investigate: string; implement: string };
  signal: AbortSignal;
  redact?: readonly string[];
  onStage?: (
    role: "investigate" | "implement",
    audit: Record<string, unknown>,
  ) => Promise<void>;
}) {
  if (!session.model) throw new Error("Expected a configured fixture model");
  const endpoint = new URL(session.model.baseUrl);
  if (
    endpoint.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error("Fixture engineering requires a loopback model endpoint");
  }
  const stop = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const task = {
    ...fixture,
    signal: stop,
    redact,
    runReadOnly: backend.runReadOnly,
  };
  const reader = investigatorTools(task);

  /** Disposes every role session and rejects incomplete or canceled model output. */
  async function prompt(
    role: "investigate" | "implement",
    tools: Parameters<typeof createEngineeringSession>[0]["tools"],
    input: string,
    observations: typeof reader.observations,
  ) {
    stop.throwIfAborted();
    const active = await createEngineeringSession({
      ...session,
      cwd: session.agentDir,
      role,
      guidanceDigest: guidance[role],
      tools,
    });
    const abort = () => {
      void active.abort();
    };
    stop.addEventListener("abort", abort, { once: true });
    let outcome = "incomplete";
    const usage = { input: 0, output: 0 };
    try {
      stop.throwIfAborted();
      await active.prompt(input);
      stop.throwIfAborted();
      const last = active.messages.at(-1);
      if (last?.role !== "assistant" || last.stopReason !== "stop")
        throw new Error("Incomplete fixture role output");
      const output = active.getLastAssistantText() ?? "";
      if (Buffer.byteLength(output) > 4096)
        throw new Error("Oversized fixture role output");
      const result: unknown = JSON.parse(output);
      outcome = "response_received";
      return { result, usage };
    } finally {
      for (const message of active.messages)
        if (message.role === "assistant") {
          usage.input += message.usage.input;
          usage.output += message.usage.output;
        }
      stop.removeEventListener("abort", abort);
      active.dispose();
      // Keep evidence identifiers even when raw output would exceed audit limits.
      await onStage?.(role, {
        outcome: stop.aborted ? "canceled" : outcome,
        usage,
        observations: observations().map(({ output, target, ...item }) => ({
          ...item,
          target: target.slice(0, 100),
          output: output.slice(0, 160),
        })),
      });
    }
  }

  const context = JSON.stringify({
    issue: text.parse(fixture.issue),
    base: fixture.commit,
    recipes: Object.keys(fixture.recipes),
  });
  const inspected = await prompt(
    "investigate",
    [...reader.tools],
    `Task data: ${context}\nReturn only JSON with expected, observed, evidenceIds, hypotheses and unknowns. Use run_reproduction to measure the reported behavior.`,
    reader.observations,
  );
  const report = investigation.parse(inspected.result);
  const observed = reader.observations();
  const evidence = report.evidenceIds.map((id) =>
    observed.find((entry) => entry.id === id),
  );
  if (
    new Set(report.evidenceIds).size !== evidence.length ||
    evidence.some(
      (entry) =>
        !entry ||
        entry.commit !== fixture.commit ||
        !["passed", "failed"].includes(entry.outcome),
    ) ||
    !evidence.some((entry) => entry?.operation === "run_reproduction")
  ) {
    throw new Error(
      "Investigation references invalid or missing task evidence",
    );
  }
  const implementationReader = investigatorTools(task);
  const editor = implementerEdit({ ...task, sealEdit: backend.sealEdit });
  const written = await prompt(
    "implement",
    [implementationReader.tools[0], editor.tool],
    `Task data: ${context}\nApproved edit paths: ${JSON.stringify(fixture.allowedPaths)}\nValidated investigation data: ${JSON.stringify({ report, evidence })}\nRead the pinned file, then stage an edit. Return only JSON with changed and limitations.`,
    implementationReader.observations,
  );
  const summary = implementation.parse(written.result);
  const candidate = await editor.seal();
  return {
    report,
    evidence,
    summary,
    candidate,
    usage: { investigate: inspected.usage, implement: written.usage },
  };
}
