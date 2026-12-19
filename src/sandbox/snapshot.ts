/** Reads pinned fixture files and archives them without checkout filters. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export type Files = Map<string, { executable: boolean; contents: Buffer }>;

/** Rejects paths outside the portable fixture subset. */
export function validatePath(path: string) {
  if (
    !/^[A-Za-z0-9_./-]{1,100}$/.test(path) ||
    path
      .split("/")
      .some(
        (name) =>
          !name || name === "." || name === ".." || /^\.(git|env)/i.test(name),
      )
  ) {
    throw new Error("Unsupported fixture path or mode");
  }
}

/** Reads bounded regular files directly from an exact trusted Git commit. */
export async function snapshot(cwd: string, commit: string) {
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
  const files: Files = new Map();
  for (const entry of entries.toString("latin1").split("\0").filter(Boolean)) {
    const match =
      /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)\t([A-Za-z0-9_./-]+)$/.exec(
        entry,
      );
    if (!match) throw new Error("Unsupported fixture path or mode");
    const [, mode, oid, size, path] = match;
    // Repository hosting and editor metadata is not needed to run fixtures.
    if (/^(?:\.github\/|\.pi\/|\.gitignore$)/.test(path)) continue;
    validatePath(path);
    bytes += Number(size);
    if (bytes > 1024 * 1024 || ++count > 64)
      throw new Error("Fixture snapshot exceeds its limits");
    const { stdout: contents } = await git(["cat-file", "blob", oid]);
    files.set(path, { executable: mode === "100755", contents });
  }
  return files;
}

/** Serializes validated fixture files for stdin extraction. */
export function archive(files: Files) {
  const chunks = [];
  for (const [path, { executable, contents }] of files) {
    chunks.push(
      tarHeader(path, executable, contents.length),
      contents,
      Buffer.alloc((512 - (contents.length % 512)) % 512),
    );
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}

/** Writes a regular-file tar header for an already-validated ASCII path. */
function tarHeader(path: string, executable: boolean, bytes: number) {
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write(executable ? "0000755" : "0000644", 100);
  header.write("0000000", 108);
  header.write("0000000", 116);
  header.write(bytes.toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write("ustar\x00", 257);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  return header;
}
