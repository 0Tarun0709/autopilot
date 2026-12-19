/** Keeps bounded implementation revisions private until approved checks pass on the final tree. */
import { Type } from "typebox";
import { z } from "zod";
import type {
  sealFixtureEdit,
  SealedCandidate,
} from "../../sandbox/candidate.js";
import type { ReadOnlyFixtureRunner } from "../../sandbox/fixture-runner.js";
import { validatePath } from "../../sandbox/snapshot.js";
import { investigatorTools } from "./investigator-tools.js";

const edit = z.strictObject({
  path: z.string().max(100),
  before: z.string().min(1).max(8192),
  after: z.string().max(8192),
});

/** Applies sequential exact replacements in disposable copies; never writes to the checkout. */
export function implementerEdit({
  cwd,
  commit,
  signal,
  allowedPaths,
  sealEdit,
  runReadOnly,
  recipes,
  redact = [],
}: {
  cwd: string;
  commit: string;
  signal: AbortSignal;
  allowedPaths: readonly string[];
  sealEdit: typeof sealFixtureEdit;
  runReadOnly: ReadOnlyFixtureRunner;
  recipes: Readonly<Record<string, string>>;
  redact?: readonly string[];
}) {
  const paths = new Set(allowedPaths);
  const approved = new Map(Object.entries(recipes));
  const checked = new Map<string, boolean>();
  const changes: z.infer<typeof edit>[] = [];
  const journal: {
    id: string;
    commit: string;
    operation: string;
    target: string;
    outcome: string;
    output: string;
    tree?: string;
  }[] = [];
  let draft: SealedCandidate | undefined;
  let closed = false;
  let rejected = false;

  /** Stop stale calls and prevent work after handoff. */
  function active() {
    signal.throwIfAborted();
    if (closed) throw new Error("No unsealed fixture edit");
  }

  /** Return only bounded, redacted text to the session and its evidence journal. */
  function clean(value: string) {
    for (const secret of redact)
      if (secret) value = value.replaceAll(secret, "[redacted]");
    return value.replaceAll("\0", "").slice(0, 4096).toWellFormed();
  }

  /** Record the exact draft for each accepted or rejected operation. */
  function record(
    operation: string,
    target: string,
    outcome: string,
    output: string,
  ) {
    const details = {
      id: `i${journal.length + 1}`,
      commit,
      operation,
      target: clean(target).slice(0, 100).toWellFormed(),
      outcome,
      output: clean(output),
      tree: draft?.tree,
    };
    journal.push(details);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(details) }],
      details,
    };
  }

  const reader = investigatorTools({
    cwd,
    commit,
    signal,
    recipes,
    redact,
    runReadOnly: (input) => {
      active();
      return runReadOnly({ ...input, draft });
    },
  });

  /** Run a public recipe against the current immutable draft, never the independent verifier. */
  async function check(recipe: string) {
    active();
    const command = approved.get(recipe);
    if (!command || !draft)
      throw new Error("Expected approved check and staged edit");
    const current = draft;
    checked.set(recipe, false);
    const result = await runReadOnly({
      cwd,
      commit,
      signal,
      command,
      draft: current,
    });
    active();
    if (current !== draft) throw new Error("Draft changed during check");
    const outcome =
      result.outcome === "exited"
        ? result.code === 0
          ? "passed"
          : "failed"
        : result.outcome;
    checked.set(recipe, outcome === "passed");
    return record(
      "run_check",
      recipe,
      outcome,
      result.outcome === "exited" ? result.output : "",
    );
  }

  const tool = {
    name: "edit",
    executionMode: "sequential" as const,
    label: "Edit current draft",
    description:
      "Apply one unique exact replacement to the current draft. Read back changes before retrying.",
    parameters: Type.Object(
      {
        path: Type.String({ maxLength: 100 }),
        before: Type.String({ minLength: 1, maxLength: 8192 }),
        after: Type.String({ maxLength: 8192 }),
      },
      { additionalProperties: false },
    ),
    /** Preserve the last valid revision on failure, but require a corrected edit before submission. */
    async execute(_id: string, args: z.input<typeof edit>) {
      active();
      rejected = true;
      try {
        const change = edit.parse(args);
        validatePath(change.path);
        if (!paths.has(change.path))
          throw new Error("File is not approved for this task");
        if (
          change.before === change.after ||
          change.after.includes("\0") ||
          change.before.includes("\0")
        )
          throw new Error("Invalid fixture edit");
        const next = await sealEdit({
          ...change,
          cwd,
          commit,
          signal,
          previous: draft,
        });
        active();
        draft = next;
        changes.push(change);
        checked.clear();
        rejected = false;
        return record(
          "edit",
          change.path,
          "applied",
          "Draft updated; inspect changes and run approved checks.",
        );
      } catch (error) {
        record(
          "edit",
          typeof args?.path === "string" ? args.path : "",
          "rejected",
          "Edit not applied",
        );
        throw error;
      }
    },
  };

  return {
    tool,
    tools: [
      {
        ...reader.tools[0],
        executionMode: "sequential" as const,
        label: "Read draft",
        description:
          "Read the latest draft, optionally by inclusive 1-based line range (up to 80 lines).",
      },
      tool,
      {
        name: "inspect_diff",
        label: "Inspect staged changes",
        executionMode: "sequential" as const,
        description:
          "Show ordered before/after replacements, optionally one edit by 1-based number.",
        parameters: Type.Object(
          { index: Type.Optional(Type.Integer({ minimum: 1 })) },
          { additionalProperties: false },
        ),
        /** Display only accepted replacements, never arbitrary host paths. */
        async execute(_id: string, { index }: { index?: number }) {
          active();
          const edits =
            index === undefined ? changes : changes.slice(index - 1, index);
          return record(
            "inspect_diff",
            "draft",
            "passed",
            JSON.stringify(edits),
          );
        },
      },
      {
        name: "run_check",
        label: "Check draft",
        executionMode: "sequential" as const,
        description:
          "Run an approved public recipe by ID against the current draft. Correct failures before finishing.",
        parameters: Type.Object(
          { recipe: Type.String({ maxLength: 64 }) },
          { additionalProperties: false },
        ),
        /** Do not accept commands from the model. */
        execute: (_id: string, { recipe }: { recipe: string }) => check(recipe),
      },
    ] as const,
    /** Include tool failures and draft checks even if the role never completes. */
    observations: () => [...reader.observations(), ...journal],
    /** Auto-run any outstanding public checks; passing an earlier draft never suffices. */
    async seal() {
      active();
      if (!draft || rejected || !approved.size)
        throw new Error(
          "Incomplete implementation: missing edit, unresolved rejection or no checks",
        );
      for (const recipe of approved.keys()) {
        if (!checked.has(recipe)) await check(recipe);
        if (!checked.get(recipe))
          throw new Error("Implementation failed an approved check");
      }
      active();
      closed = true;
      return draft;
    },
  };
}
