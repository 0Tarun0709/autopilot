/** Stages one bounded edit for the trusted fixture implementation role. */
import { Type } from "typebox";
import { z } from "zod";
import type { sealFixtureEdit } from "../../sandbox/candidate.js";
import { validatePath } from "../../sandbox/snapshot.js";

const edit = z.strictObject({
  path: z.string().max(100),
  before: z.string().min(1).max(2048),
  after: z.string().max(2048),
});

/** Keeps model proposals inert until the application closes the tool and seals the edit. */
export function implementerEdit({
  cwd,
  commit,
  signal,
  allowedPaths,
  sealEdit,
}: {
  cwd: string;
  commit: string;
  signal: AbortSignal;
  allowedPaths: readonly string[];
  sealEdit: typeof sealFixtureEdit;
}) {
  const paths = new Set(allowedPaths);
  let pending: z.infer<typeof edit> | undefined;
  let closed = false;
  let attempts = 0;
  return {
    tool: {
      name: "edit",
      label: "Propose a fixture edit",
      description:
        "Stage one exact text replacement on an approved source file. Does not execute or verify the change.",
      parameters: Type.Object(
        {
          path: Type.String({ maxLength: 100 }),
          before: Type.String({ minLength: 1, maxLength: 2048 }),
          after: Type.String({ maxLength: 2048 }),
        },
        { additionalProperties: false },
      ),
      /** Allows one valid proposal and bounds invalid attempts as well. */
      async execute(_id: string, args: z.input<typeof edit>) {
        signal.throwIfAborted();
        if (closed || pending || ++attempts > 4)
          throw new Error("Fixture edit quota exhausted");
        const change = edit.parse(args);
        validatePath(change.path);
        if (!paths.has(change.path))
          throw new Error("File is not approved for this task");
        if (
          change.before === change.after ||
          change.before.includes("\0") ||
          change.after.includes("\0")
        )
          throw new Error("Invalid fixture edit");
        pending = change;
        return {
          content: [
            {
              type: "text" as const,
              text: "Edit staged for application validation; no checks have run.",
            },
          ],
          details: {},
        };
      },
    },
    /** Consumes the proposal once after the session, never from a tool call. */
    async seal() {
      signal.throwIfAborted();
      if (closed || !pending) throw new Error("No unsealed fixture edit");
      closed = true;
      const candidate = await sealEdit({ ...pending, cwd, commit, signal });
      signal.throwIfAborted();
      return candidate;
    },
  };
}
