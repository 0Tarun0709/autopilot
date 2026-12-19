/** Contract for running a trusted operation on a fresh, read-only pinned fixture. */
import type { SealedCandidate } from "./candidate.js";

export type ReadOnlyFixtureRunner = (input: {
  draft?: SealedCandidate;
  cwd: string;
  commit: string;
  command: string;
  signal: AbortSignal;
}) => Promise<{
  outcome:
    "exited" | "canceled" | "timeout" | "output_limit" | "infrastructure";
  code: number | null;
  output: string;
}>;
