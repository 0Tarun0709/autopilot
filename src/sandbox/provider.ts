/** Selects an installed sandbox adapter before engineering work can be leased. */
import { reviewCandidate, sealFixtureEdit } from "./candidate.js";
import type { ReadOnlyFixtureRunner } from "./fixture-runner.js";
import { fixtureImage, runArchive, runFixture } from "./local.js";
import { archive } from "./snapshot.js";

/** Read-only sandbox capability required by the current engineering slice. */
type FixtureBackend = Readonly<{
  image: string;
  runReadOnly: ReadOnlyFixtureRunner;
  sealEdit: typeof sealFixtureEdit;
  preflight: () => Promise<boolean>;
}>;

/** Binds every operation to the same operator-selected Docker image. */
function docker(image: string): FixtureBackend {
  return {
    image,
    async runReadOnly({ draft, ...input }) {
      if (!draft) return runFixture({ ...input, mode: "review", image });
      if (draft.base !== input.commit) throw new Error("Draft base mismatch");
      return reviewCandidate(input.cwd, draft, input.command, {
        image,
        signal: input.signal,
      });
    },
    sealEdit: (input) => sealFixtureEdit({ ...input, image }),
    /** Exercises the pinned image and the same read-only mode used by investigators. */
    async preflight() {
      const input = archive(
        new Map([
          ["probe", { executable: false, contents: Buffer.from("ready\n") }],
        ]),
      );
      const result = await runArchive(
        input,
        'test "$(cat ./probe)" = ready && ! test -w ./probe && ! test -w . && ! test -e /sys/class/net/eth0',
        { mode: "review", image },
      );
      return result.outcome === "exited" && result.code === 0;
    },
  };
}

/** Resolves an explicit operator setting with no default or fallback. */
export async function prepareFixtureBackend(
  provider: string | undefined,
  installed?: ReadonlyMap<string, FixtureBackend>,
  dockerImage = fixtureImage,
) {
  if (!provider) throw new Error("SANDBOX_PROVIDER is required");
  const adapter = (installed ?? new Map([["docker", docker(dockerImage)]])).get(
    provider,
  );
  if (!adapter)
    throw new Error("SANDBOX_PROVIDER is not installed or approved");
  const { image, runReadOnly, sealEdit, preflight } = adapter;
  if (
    !image ||
    typeof runReadOnly !== "function" ||
    typeof sealEdit !== "function" ||
    typeof preflight !== "function"
  ) {
    throw new Error("Sandbox adapter is missing required capabilities");
  }
  if (!(await preflight()))
    throw new Error("Sandbox provider preflight failed");
  return Object.freeze({ provider, image, runReadOnly, sealEdit });
}
