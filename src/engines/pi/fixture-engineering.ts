/** Runs the two general Pi roles on an explicitly selected trusted fixture. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { implementerEdit } from "./implementer-tools.js";
import { investigatorTools } from "./investigator-tools.js";
import { createEngineeringSession } from "./role-session.js";
import type { prepareFixtureBackend } from "../../sandbox/provider.js";

const issueText = z.string().trim().min(1).max(8192);

type SessionInput = Pick<
  Parameters<typeof createEngineeringSession>[0],
  "agentDir" | "model" | "modelRuntime" | "codexFetch"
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
  if (session.codexFetch) {
    if (
      session.model.provider !== "openai-codex" ||
      session.model.api !== "openai-codex-responses" ||
      endpoint.href !== "https://chatgpt.com/backend-api"
    )
      throw new Error("Expected the built-in Pi Codex model");
  } else if (
    endpoint.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error("Fixture engineering requires a loopback model endpoint");
  }
  const stop = signal;
  const task = {
    ...fixture,
    signal: stop,
    redact,
    runReadOnly: backend.runReadOnly,
  };
  const reader = investigatorTools(task);

  const editor = implementerEdit({ ...task, sealEdit: backend.sealEdit });

  /** Disposes every role session and rejects incomplete or canceled model output. */
  async function prompt(
    role: "investigate" | "implement",
    tools: Parameters<typeof createEngineeringSession>[0]["tools"],
    input: string,
    observations: typeof reader.observations | typeof editor.observations,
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
    let output = "";
    const usage = { input: 0, output: 0 };
    try {
      stop.throwIfAborted();
      await active.prompt(input);
      stop.throwIfAborted();
      const last = active.messages.at(-1);
      if (last?.role !== "assistant" || last.stopReason !== "stop")
        throw new Error("Incomplete fixture role output");
      output = active.getLastAssistantText() ?? "";
      outcome = "response_received";
      const candidate = role === "implement" ? await editor.seal() : undefined;
      if (candidate) outcome = "public_checks_passed";
      return { output, usage, candidate };
    } finally {
      for (const message of active.messages)
        if (message.role === "assistant") {
          usage.input += message.usage.input;
          usage.output += message.usage.output;
        }
      stop.removeEventListener("abort", abort);
      active.dispose();
      // Keep recent diagnostics within the audit row limit, regardless of tool count.
      const entries = observations();
      const recent = entries.slice(-24).map(({ output, target, ...item }) => ({
        ...item,
        target: target.slice(0, 64).toWellFormed(),
        output: output.replaceAll("\0", "").slice(-256).toWellFormed(),
      }));
      while (Buffer.byteLength(JSON.stringify(recent)) > 13500) recent.shift();
      await onStage?.(role, {
        outcome: stop.aborted ? "canceled" : outcome,
        usage,
        note: note(output).slice(0, 256).toWellFormed(),
        observationCount: entries.length,
        observations: recent,
      });
    }
  }

  const context = JSON.stringify({
    issue: issueText.parse(fixture.issue),
    base: fixture.commit,
    recipes: Object.keys(fixture.recipes),
  });
  const inspected = await prompt(
    "investigate",
    [...reader.tools],
    `Task data: ${context}\nUse run_reproduction to measure the reported behavior. Summarize expected versus observed behavior, hypotheses and unknowns in plain text. The runner attaches actual tool evidence.`,
    reader.observations,
  );
  // Evidence comes from this session's tool journal, never from model-supplied IDs.
  const evidence = reader
    .observations()
    .filter(
      (entry) =>
        entry.commit === fixture.commit &&
        ["passed", "failed"].includes(entry.outcome),
    );
  // Keep the latest reproduction even when a long investigation has many reads.
  const reproduction = evidence.findLast(
    (entry) => entry.operation === "run_reproduction",
  );
  if (reproduction) {
    evidence.splice(evidence.indexOf(reproduction), 1);
    evidence.push(reproduction);
  }
  while (
    evidence.length > 1 &&
    Buffer.byteLength(JSON.stringify(evidence)) > 12000
  )
    evidence.shift();
  const report = {
    note: note(inspected.output),
    evidenceIds: evidence.map((entry) => entry.id),
  };
  if (
    !report.note ||
    !evidence.some((entry) => entry.operation === "run_reproduction")
  ) {
    throw new Error(
      "Investigation references invalid or missing task evidence",
    );
  }
  /** Keep model prose advisory, redacted and safe to store in PostgreSQL JSON. */
  function note(output: string) {
    let value = output.trim().replaceAll("\0", "");
    for (const secret of redact?.filter(Boolean) ?? [])
      value = value.replaceAll(secret, "[redacted]");
    return value.slice(0, 1024).toWellFormed();
  }
  const written = await prompt(
    "implement",
    [...editor.tools],
    `Task data: ${context}\nApproved edit paths: ${JSON.stringify(fixture.allowedPaths)}\nValidated investigation data: ${JSON.stringify({ report, evidence })}\nRead just the relevant line range if the investigation excerpt is insufficient. Apply all required edits to the current draft, inspect_diff, then run_check for every public recipe. Correct failures before finishing. Only approved paths may change. Finish with a short plain-text note describing the change, checks and any caveats. Autopilot saves this as implementation.txt; do not edit that file yourself.`,
    editor.observations,
  );
  // The staged edit, not the advisory note, is the input to sealing and verification.
  const { candidate } = written;
  if (!candidate) throw new Error("Missing checked draft");
  const summary = note(written.output);
  await writeFile(join(session.agentDir, "implementation.txt"), summary, {
    mode: 0o600,
  });
  return {
    report,
    evidence,
    summary,
    candidate,
    usage: { investigate: inspected.usage, implement: written.usage },
  };
}
