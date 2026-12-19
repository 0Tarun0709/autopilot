/** Runs trusted Git fixtures in an offline, resource-bounded Docker container. */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { archive, snapshot } from "./snapshot.js";
import type { ReadOnlyFixtureRunner } from "./fixture-runner.js";

export const fixtureImage =
  "busybox@sha256:ab3c17bffe320906cb217e1ef8d840a2c188a4a133b53216f6f10acb6360981d";
const exec = promisify(execFile);
const maxOutput = 16 * 1024;
export type FixtureOptions = {
  signal?: AbortSignal;
  seconds?: number;
  image?: string;
};
type Mode = "write" | "review" | "capture";

/** Runs an operator command against a pinned fixture commit. */
export async function runFixture({
  cwd,
  commit,
  command,
  ...options
}: FixtureOptions & {
  cwd: string;
  commit: string;
  command: string;
  mode?: Exclude<Mode, "capture">;
}) {
  options.signal?.throwIfAborted();
  return runArchive(archive(await snapshot(cwd, commit)), command, options);
}

/** Executes a platform-created archive; readers cannot modify the root-owned source tree. */
export async function runArchive(
  input: Buffer,
  command: string,
  {
    signal,
    seconds = 5,
    mode = "write",
    image = fixtureImage,
  }: FixtureOptions & { mode?: Mode } = {},
) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
    throw new Error("Invalid fixture deadline");
  if (image !== fixtureImage && !/^node@sha256:[0-9a-f]{64}$/.test(image))
    throw new Error("Expected a digest-pinned fixture image");
  signal?.throwIfAborted();
  const review = mode === "review";
  const node = image !== fixtureImage;
  const path = node ? "/usr/local/bin:/usr/bin:/bin" : "/bin";
  // Alpine lacks setuidgid; clear supplementary groups before dropping root.
  const shell =
    node && review
      ? `/usr/local/bin/node -e 'process.setgroups([]);process.setgid(65534);process.setuid(65534);process.execve("/bin/sh",["sh",...process.argv.slice(1)],process.env)' --`
      : `${review ? "setuidgid nobody " : ""}sh`;
  const task =
    mode === "capture"
      ? 'sh -c "$1" >&2 || exit 42; tar -cf - . || exit 125'
      : 'sh -c "$1" || exit 42';
  const script = `umask 022; tar -xf - || exit 125; exec env -i PATH=${path} HOME=/work ${shell} -c "$1" fixture "$2"`;
  const name = `autopilot-fixture-${randomUUID()}`;
  const proc = spawn(
    "docker",
    [
      "run",
      "--pull=never",
      "--rm",
      "--init",
      "--name",
      name,
      "--label=org.autopilot.fixture=v1",
      "--log-driver=none",
      "--network=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      ...(review
        ? ["--user=0:0", "--cap-add=SETUID", "--cap-add=SETGID"]
        : ["--user=65534:65534"]),
      "--pids-limit=32",
      "--cpus=1",
      "--memory=128m",
      "--memory-swap=128m",
      `--tmpfs=/work:rw,nosuid,nodev,size=8m,mode=${review ? "0755" : "1777"}`,
      "--workdir=/work",
      "--entrypoint=/bin/sh",
      "-i",
      image,
      "-c",
      'exec /bin/busybox timeout -k 1 "$1" sh -c "$2" fixture "$3" "$4"',
      "fixture",
      String(seconds),
      script,
      task,
      command,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let output = Buffer.alloc(0);
  let exported = Buffer.alloc(0);
  let stopped: "canceled" | "timeout" | "output_limit" | undefined;
  /** Stops the container; the in-container timeout backs up runner death. */
  function stop(reason: NonNullable<typeof stopped>) {
    if (stopped) return;
    stopped = reason;
    void remove();
  }
  /** Removes this invocation's container, if Docker has not already done so. */
  async function remove() {
    await exec("docker", ["rm", "-f", name], { timeout: 5_000 }).catch(
      () => {},
    );
  }
  const abort = () => stop("canceled");
  const timer = setTimeout(() => stop("timeout"), (seconds + 3) * 1000);
  const killClient = setTimeout(
    () => proc.kill("SIGKILL"),
    (seconds + 8) * 1000,
  );
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  /** Bounds combined check output; archive bytes have a separate cap. */
  function collect(chunk: Buffer) {
    const available = maxOutput - output.length;
    output = Buffer.concat([output, chunk.subarray(0, available)]);
    if (chunk.length > available) stop("output_limit");
  }
  proc.stdout.on("data", (chunk: Buffer) => {
    if (mode !== "capture") return collect(chunk);
    if (exported.length + chunk.length > 2 * 1024 * 1024)
      return stop("output_limit");
    exported = Buffer.concat([exported, chunk]);
  });
  proc.stderr.on("data", collect);
  proc.stdin.on("error", () => {});
  proc.stdin.end(input);
  try {
    const code = await new Promise<number | null>((resolve) => {
      proc.once("error", () => resolve(null));
      proc.once("close", resolve);
    });
    const outcome: Awaited<ReturnType<ReadOnlyFixtureRunner>>["outcome"] =
      stopped ??
      (code === 143
        ? "timeout"
        : code === 0 || code === 42
          ? "exited"
          : "infrastructure");
    return {
      code,
      outcome,
      output: output.toString(),
      ...(mode === "capture" ? { exported } : {}),
    };
  } finally {
    clearTimeout(timer);
    clearTimeout(killClient);
    signal?.removeEventListener("abort", abort);
    await remove();
  }
}
