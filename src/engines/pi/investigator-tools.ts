/** Binds Pi investigation operations to one pinned, read-only sandbox fixture. */
import { Type } from "typebox";
import type { ReadOnlyFixtureRunner } from "../../sandbox/fixture-runner.js";
import { validatePath } from "../../sandbox/snapshot.js";

/** Creates a bounded tool roster and a task-local observation journal. */
export function investigatorTools({
  runReadOnly,
  cwd,
  commit,
  recipes,
  signal,
  redact = [],
}: {
  runReadOnly: ReadOnlyFixtureRunner;
  cwd: string;
  commit: string;
  recipes: Readonly<Record<string, string>>;
  signal: AbortSignal;
  redact?: readonly string[];
}) {
  const approved = new Map(Object.entries(recipes));
  const secrets = [...redact].filter(Boolean);
  const journal: Readonly<{
    id: string;
    commit: string;
    operation: "read" | "run_reproduction";
    target: string;
    outcome: string;
    output: string;
  }>[] = [];
  let attempts = 0;
  /** Assign monotonic evidence IDs while the parent run remains live. */
  function begin() {
    signal.throwIfAborted();
    attempts++;
  }

  /** Runs a fixed command in a fresh copy; never presents truncated output as evidence. */
  async function observe(
    operation: "read" | "run_reproduction",
    target: string,
    command: string,
  ) {
    const id = `e${attempts}`;
    const result = await runReadOnly({
      cwd,
      commit,
      command,
      signal,
    });
    const outcome =
      result.outcome === "exited"
        ? result.code === 0
          ? "passed"
          : "failed"
        : result.outcome;
    let output = result.outcome === "exited" ? result.output : "";
    for (const secret of secrets)
      output = output.replaceAll(secret, "[redacted]");
    const observation = Object.freeze({
      id,
      commit,
      operation,
      target,
      outcome: Buffer.byteLength(output) > 4096 ? "output_limit" : outcome,
      output: Buffer.byteLength(output) > 4096 ? "" : output,
    });
    journal.push(observation);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(observation) }],
      details: observation,
    };
  }

  return {
    tools: [
      {
        name: "read",
        label: "Read pinned source",
        description:
          "Read a pinned file or an inclusive range of up to 80 lines (1-based).",
        parameters: Type.Object(
          {
            path: Type.String({ maxLength: 100 }),
            first: Type.Optional(Type.Integer({ minimum: 1, maximum: 100000 })),
            last: Type.Optional(Type.Integer({ minimum: 1, maximum: 100000 })),
          },
          { additionalProperties: false },
        ),
        /** Accepts only portable repository-relative paths. */
        async execute(
          _id: string,
          {
            path,
            first,
            last,
          }: { path: string; first?: number; last?: number },
        ) {
          begin();
          if (typeof path !== "string")
            throw new Error("Expected a relative fixture path");
          validatePath(path);
          if (first === undefined && last === undefined)
            return observe(
              "read",
              path,
              `test -f './${path}' && cat './${path}'`,
            );
          if (
            first === undefined ||
            last === undefined ||
            !Number.isInteger(first) ||
            !Number.isInteger(last) ||
            first < 1 ||
            last > 100000 ||
            last < first ||
            last - first >= 80
          )
            throw new Error("Invalid fixture line range");
          return observe(
            "read",
            `${path}:${first}-${last}`,
            `test -f './${path}' && sed -n '${first},${last}p' './${path}'`,
          );
        },
      },
      {
        name: "run_reproduction",
        label: "Run approved reproduction",
        description: "Run an operator-approved reproduction by its recipe ID.",
        parameters: Type.Object(
          { recipe: Type.String({ maxLength: 64 }) },
          { additionalProperties: false },
        ),
        /** Resolves recipe IDs without interpreting model-supplied shell. */
        async execute(_id: string, { recipe }: { recipe: string }) {
          begin();
          const command = approved.get(recipe);
          if (!command) throw new Error("Unknown reproduction recipe");
          return observe("run_reproduction", recipe, command);
        },
      },
    ] as const,
    /** Returns a copy so callers cannot mutate the journal. */
    observations: () => [...journal],
  };
}
