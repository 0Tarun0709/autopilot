/** Extracts and seals fixture changes without trusting a proposed file list. */
import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { archive, snapshot, validatePath, type Files } from "./snapshot.js";
import { fixtureImage, runArchive, type FixtureOptions } from "./local.js";

/** Decodes only the regular-file subset emitted by the fixed fixture archiver. */
function readArchive(data: Buffer): Files {
  const files: Files = new Map();
  const seen = new Set<string>();
  let total = 0;
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) {
      if (
        data.length - offset >= 512 &&
        data.length % 512 === 0 &&
        data.subarray(offset).every((b) => b === 0)
      )
        return files;
      break;
    }
    const path = header.toString("latin1", 0, 100).split("\0")[0];
    const type = header.toString("ascii", 156, 157);
    const mode = octal(header.subarray(100, 108));
    const size = octal(header.subarray(124, 136));
    if (
      !path.startsWith("./") ||
      (type !== "0" && type !== "5") ||
      header.subarray(345, 500).some(Boolean)
    )
      throw new Error("Unsupported fixture path or mode");
    if (type === "5" && size !== 0)
      throw new Error("Invalid fixture directory");
    if (type === "5" && path === "./") continue;
    const name = path.slice(2).replace(type === "5" ? /\/$/ : /$^/, "");
    validatePath(name);
    if (seen.has(name) || seen.size >= 128)
      throw new Error("Invalid or oversized fixture tree");
    seen.add(name);
    if (type === "5") continue;
    if (mode !== 0o644 && mode !== 0o755 && mode !== 0o600 && mode !== 0o700)
      throw new Error("Unsupported fixture file mode");
    total += size;
    if (files.size >= 64 || total > 1024 * 1024 || offset + size > data.length)
      throw new Error("Fixture snapshot exceeds its limits");
    files.set(name, {
      executable: Boolean(mode & 0o100),
      contents: data.subarray(offset, offset + size),
    });
    offset += Math.ceil(size / 512) * 512;
  }
  throw new Error("Truncated fixture archive");
}

/** Parses a bounded unsigned tar numeric field. */
function octal(field: Buffer) {
  const raw = field
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .trimStart();
  if (!/^[0-7]+$/.test(raw)) throw new Error("Invalid fixture archive field");
  return Number.parseInt(raw, 8);
}

/** Hashes a sorted tree manifest, including executable bits and file bytes. */
function treeId(files: Files) {
  const manifest = [...files.keys()].sort().map((path) => {
    const file = files.get(path)!;
    return [
      path,
      file.executable,
      createHash("sha256").update(file.contents).digest("hex"),
    ];
  });
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

type Change =
  | { path: string; executable: boolean; text: string }
  | { path: string; delete: true };
type Options = FixtureOptions;
export type SealedCandidate = Readonly<{
  base: string;
  tree: string;
  patch: string;
  digest: string;
}>;

/** Runs a trusted fixture writer and seals its independently captured changes. */
export async function sealCandidate(
  cwd: string,
  commit: string,
  command: string,
  options: Options = {},
): Promise<SealedCandidate> {
  const base = await snapshot(cwd, commit);
  return captureChanges(commit, base, base, command, options);
}

/** Captures a fresh sandbox revision, always diffing against the original pinned base. */
async function captureChanges(
  commit: string,
  base: Files,
  draft: Files,
  command: string,
  options: Options,
) {
  const result = await runArchive(archive(draft), command, {
    ...options,
    mode: "capture",
  });
  if (result.outcome !== "exited" || result.code !== 0 || !result.exported)
    throw new Error(`Candidate capture failed: ${result.outcome}`);
  const candidate = readArchive(result.exported);
  const patch = encodeChanges(base, candidate);
  return Object.freeze({
    base: commit,
    tree: treeId(candidate),
    patch,
    digest: createHash("sha256").update(patch).digest("hex"),
  });
}

/** Seals one exact text replacement in a fresh Docker copy, not the host checkout. */
export async function sealFixtureEdit({
  cwd,
  commit,
  path,
  before,
  after,
  signal,
  image,
  previous,
}: {
  previous?: SealedCandidate;
  cwd: string;
  commit: string;
  path: string;
  before: string;
  after: string;
  signal: AbortSignal;
  image?: string;
}): Promise<SealedCandidate> {
  signal.throwIfAborted();
  validatePath(path);
  validateChangePath(path);
  if (previous && previous.base !== commit)
    throw new Error("Draft base mismatch");
  const base = await snapshot(cwd, commit);
  const draft = previous ? await reconstruct(cwd, previous) : base;
  const file = draft.get(path);
  if (
    !file ||
    !isUtf8(file.contents) ||
    file.contents.includes(0) ||
    file.contents.length > 32 * 1024
  )
    throw new Error("Expected a bounded text file at the pinned base");
  const source = file.contents.toString("utf8");
  const offset = source.indexOf(before);
  if (
    !before ||
    before === after ||
    offset < 0 ||
    source.indexOf(before, offset + 1) !== -1
  )
    throw new Error(
      "Expected exactly one matching replacement in the pinned base or current draft",
    );
  const result = Buffer.from(
    source.slice(0, offset) + after + source.slice(offset + before.length),
  );
  if (result.includes(0) || result.length > 32 * 1024)
    throw new Error("Invalid fixture replacement text");
  const encoded = result.toString("base64");
  return captureChanges(
    commit,
    base,
    draft,
    `printf '%s' '${encoded}' | base64 -d > './${path}'`,
    { signal, image },
  );
}

/** Rejects changes outside source or inside protected paths. */
function validateChangePath(path: string) {
  if (
    !/^(?:src\/|web\/[^/]+\.ts$)/.test(path) ||
    path
      .split("/")
      .some((part) =>
        /^(?:\.|test(?:s)?$|fixtures$|deploy(?:ment)?$|workflows?$|secrets?$|policy$|verification$)|\.(?:test|spec)\.|(?:^|[-_])test(?:[._-]|$)/i.test(
          part,
        ),
      )
  ) {
    throw new Error("Protected fixture path");
  }
}

/** Applies the fixture path, text and size policy to the complete change set. */
function encodeChanges(base: Files, candidate: Files) {
  const changes: Change[] = [];
  for (const path of [
    ...new Set([...base.keys(), ...candidate.keys()]),
  ].sort()) {
    const before = base.get(path);
    const after = candidate.get(path);
    if (
      before &&
      after &&
      before.executable === after.executable &&
      before.contents.equals(after.contents)
    )
      continue;
    validateChangePath(path);
    for (const file of [before, after]) {
      if (file && (!isUtf8(file.contents) || file.contents.includes(0)))
        throw new Error("Binary fixture change");
    }
    changes.push(
      after
        ? {
            path,
            executable: after.executable,
            text: after.contents.toString("utf8"),
          }
        : { path, delete: true },
    );
  }
  const patch = JSON.stringify(changes);
  if (
    changes.length === 0 ||
    changes.length > 20 ||
    Buffer.byteLength(patch) > 1024 * 1024
  )
    throw new Error("Empty or oversized fixture patch");
  return patch;
}

/** Reconstructs a sealed candidate from the pinned base, checking its identity. */
async function reconstruct(cwd: string, candidate: SealedCandidate) {
  if (
    Buffer.byteLength(candidate.patch) > 1024 * 1024 ||
    createHash("sha256").update(candidate.patch).digest("hex") !==
      candidate.digest
  )
    throw new Error("Candidate patch digest mismatch");
  const base = await snapshot(cwd, candidate.base);
  const files = new Map(base);
  const changes = JSON.parse(candidate.patch) as Change[];
  if (!Array.isArray(changes) || changes.length > 20)
    throw new Error("Invalid fixture patch");
  for (const change of changes) {
    validatePath(change.path);
    if ("delete" in change) files.delete(change.path);
    else
      files.set(change.path, {
        executable: change.executable,
        contents: Buffer.from(change.text),
      });
  }
  if (encodeChanges(base, files) !== candidate.patch)
    throw new Error("Noncanonical fixture patch");
  if (treeId(files) !== candidate.tree)
    throw new Error("Candidate tree mismatch");
  return files;
}

/** Opens an independent, read-only source copy for the trusted reviewer fixture. */
export async function reviewCandidate(
  cwd: string,
  candidate: SealedCandidate,
  command: string,
  options: Options = {},
) {
  const files = await reconstruct(cwd, candidate);
  return {
    tree: treeId(files),
    ...(await runArchive(archive(files), command, {
      ...options,
      mode: "review",
    })),
  };
}

/** Runs the operator's recipe in clean copies and distinguishes baseline failures. */
export async function verifyCandidate(
  cwd: string,
  candidate: SealedCandidate,
  checks: readonly { name: string; command: string }[],
  options: Options & { redact?: readonly string[] } = {},
) {
  if (
    checks.length === 0 ||
    checks.length > 16 ||
    checks.some(
      ({ name, command }) =>
        !name.trim() ||
        name.length > 128 ||
        !command.trim() ||
        command.length > 4096,
    )
  )
    throw new Error("Expected bounded required checks");
  const files = await reconstruct(cwd, candidate);
  const results = [];
  for (const { name, command } of checks) {
    const start = performance.now();
    const result = await runArchive(archive(files), command, options);
    let status: string = result.outcome;
    if (result.outcome === "exited") {
      if (result.code === 0) status = "passed";
      else {
        const baseline = await runArchive(
          archive(await snapshot(cwd, candidate.base)),
          command,
          options,
        );
        status =
          baseline.outcome !== "exited"
            ? baseline.outcome
            : baseline.code === 0
              ? "candidate_failed"
              : "baseline_failed";
      }
    }
    let feedback = result.output;
    for (const secret of options.redact ?? [])
      if (secret) feedback = feedback.replaceAll(secret, "[redacted]");
    results.push({
      name,
      status,
      code: result.code,
      durationMs: Math.round(performance.now() - start),
      feedback:
        feedback.length <= 2048
          ? feedback
          : `${feedback.slice(0, 1024)}\n…\n${feedback.slice(-1024)}`,
    });
    if (status === "canceled") break;
  }
  const checksDigest = createHash("sha256")
    .update(
      JSON.stringify({
        checks,
        seconds: options.seconds ?? 5,
        image: options.image ?? fixtureImage,
      }),
    )
    .digest("hex");
  return {
    tree: treeId(files),
    checksDigest,
    passed:
      results.length === checks.length &&
      results.every(({ status }) => status === "passed"),
    results,
  };
}
