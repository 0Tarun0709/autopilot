/** Runs trusted Git fixtures in an offline, resource-bounded Docker container. */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

export const fixtureImage =
  "busybox@sha256:ab3c17bffe320906cb217e1ef8d840a2c188a4a133b53216f6f10acb6360981d";
const exec = promisify(execFile);
const maxOutput = 16 * 1024;

/** Builds a bounded archive of regular files from an exact trusted commit. */
async function snapshot(cwd: string, commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new Error("Expected a pinned Git commit");
  const git = (args: string[]) =>
    exec(
      "git",
      ["--no-replace-objects", "-c", "core.attributesFile=/dev/null", ...args],
      {
        cwd,
        encoding: "buffer",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 5_000,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_ATTR_NOSYSTEM: "1",
        },
      },
    );
  const { stdout: kind } = await git(["cat-file", "-t", commit]);
  if (kind.toString().trim() !== "commit")
    throw new Error("Expected a Git commit object");
  const { stdout: entries } = await git(["ls-tree", "-r", "-l", "-z", commit]);
  let bytes = 0;
  let count = 0;
  // Build the archive from blobs directly: checkout filters and export attributes cannot change it.
  const archive: Buffer[] = [];
  for (const entry of entries.toString("latin1").split("\0").filter(Boolean)) {
    const match =
      /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)\t([A-Za-z0-9_./-]+)$/.exec(
        entry,
      );
    if (!match) throw new Error("Unsupported fixture path or mode");
    const [, mode, oid, size, path] = match;
    if (
      path.length > 100 ||
      path
        .split("/")
        .some(
          (segment) =>
            !segment ||
            segment === "." ||
            segment === ".." ||
            /^\.(git|env)/i.test(segment),
        )
    ) {
      throw new Error("Unsupported fixture path or mode");
    }
    bytes += Number(size);
    if (bytes > 1024 * 1024 || ++count > 64)
      throw new Error("Fixture snapshot exceeds its limits");
    const { stdout: contents } = await git(["cat-file", "blob", oid]);
    archive.push(
      tarHeader(path, mode, contents.length),
      contents,
      Buffer.alloc((512 - (contents.length % 512)) % 512),
    );
  }
  return Buffer.concat([...archive, Buffer.alloc(1024)]);
}

/** Writes a plain tar header for one already-validated ASCII regular-file path. */
function tarHeader(path: string, mode: string, bytes: number) {
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write(mode.slice(-3).padStart(7, "0"), 100);
  header.write("0000000", 108);
  header.write("0000000", 116);
  header.write(bytes.toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\x0000", 257);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  return header;
}

/** Runs a fixed operator command without host mounts, credentials, or network access. */
export async function runFixture({
  cwd,
  commit,
  command,
  signal,
  seconds = 5,
}: {
  cwd: string;
  commit: string;
  command: string;
  signal?: AbortSignal;
  seconds?: number;
}) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
    throw new Error("Invalid fixture deadline");
  signal?.throwIfAborted();
  const input = await snapshot(cwd, commit);
  signal?.throwIfAborted();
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
      "--log-driver=none",
      "--network=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=65534:65534",
      "--pids-limit=32",
      "--cpus=1",
      "--memory=128m",
      "--memory-swap=128m",
      "--tmpfs=/work:rw,nosuid,nodev,size=8m,mode=1777",
      "--workdir=/work",
      "--entrypoint=/bin/sh",
      "-i",
      fixtureImage,
      "-c",
      'exec timeout -s KILL "$1" sh -c \'umask 077; tar -xf - && exec env -i PATH=/bin HOME=/work sh -c "$1"\' fixture "$2"',
      "fixture",
      String(seconds),
      command,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let output = Buffer.alloc(0);
  let stopped: "canceled" | "timeout" | "output_limit" | undefined;
  const stop = (reason: NonNullable<typeof stopped>) => {
    if (stopped) return;
    stopped = reason;
    // The in-container timeout remains the backstop if the client or runner dies.
    void exec("docker", ["rm", "-f", name], { timeout: 5_000 }).catch(() => {});
  };
  const abort = () => stop("canceled");
  const timer = setTimeout(() => stop("timeout"), (seconds + 3) * 1000);
  const killClient = setTimeout(
    () => proc.kill("SIGKILL"),
    (seconds + 8) * 1000,
  );
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  /** Keeps stdout and stderr together within one fixed byte budget. */
  function collect(chunk: Buffer) {
    const available = maxOutput - output.length;
    output = Buffer.concat([output, chunk.subarray(0, available)]);
    if (chunk.length > available) stop("output_limit");
  }
  proc.stdout.on("data", collect);
  proc.stderr.on("data", collect);
  proc.stdin.on("error", () => {});
  proc.stdin.end(input);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", resolve);
    });
    return {
      code,
      outcome: stopped ?? (code === 137 ? "timeout" : "exited"),
      output: output.toString(),
    };
  } finally {
    clearTimeout(timer);
    clearTimeout(killClient);
    signal?.removeEventListener("abort", abort);
    await exec("docker", ["rm", "-f", name], { timeout: 5_000 }).catch(
      () => {},
    );
  }
}
