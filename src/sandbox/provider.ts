/** Selects an installed sandbox adapter before engineering work can be leased. */
import { sealFixtureEdit } from "./candidate.js";
import type { ReadOnlyFixtureRunner } from "./fixture-runner.js";
import { fixtureImage, runArchive, runReadOnlyDockerFixture } from "./local.js";
import { archive } from "./snapshot.js";

/** Read-only sandbox capability required by the current engineering slice. */
type FixtureBackend = Readonly<{
  image: string;
  runReadOnly: ReadOnlyFixtureRunner;
  sealEdit: typeof sealFixtureEdit;
  preflight: () => Promise<boolean>;
}>;

const docker: FixtureBackend = {
  image: fixtureImage,
  runReadOnly: runReadOnlyDockerFixture,
  sealEdit: sealFixtureEdit,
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
      { mode: "review" },
    );
    return result.outcome === "exited" && result.code === 0;
  },
};

/** Resolves an explicit operator setting with no default or fallback. */
export async function prepareFixtureBackend(
  provider: string | undefined,
  installed: ReadonlyMap<string, FixtureBackend> = new Map([
    ["docker", docker],
  ]),
) {
  if (!provider) throw new Error("SANDBOX_PROVIDER is required");
  const adapter = installed.get(provider);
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
