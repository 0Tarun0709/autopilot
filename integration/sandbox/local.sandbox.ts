/** Exercises the actual Docker boundary with a synthetic Git repository. */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  reviewCandidate,
  sealCandidate,
  verifyCandidate,
} from "../../src/sandbox/candidate.js";
import { runFixture } from "../../src/sandbox/local.js";
import { prepareFixtureBackend } from "../../src/sandbox/provider.js";

const exec = promisify(execFile);
const cwd = await mkdtemp(join(tmpdir(), "autopilot-sandbox-"));
let commit: string;

/** Runs Git in the synthetic repository only. */
function git(...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
}

before(async () => {
  git("init", "-q");
  await mkdir(join(cwd, "src"));
  await writeFile(join(cwd, "src", "fixture"), "pinned\n");
  await mkdir(join(cwd, "web"));
  await writeFile(
    join(cwd, "web", "app.ts"),
    "// padding\n".repeat(900) + 'console.log("old");\n',
  );
  await writeFile(join(cwd, ".gitignore"), "ignored\n");
  git("add", ".");
  git("commit", "-qm", "trusted fixture");
  commit = git("rev-parse", "HEAD");
  await writeFile(join(cwd, "src", "fixture"), "dirty\n");
  await writeFile(join(cwd, ".env"), "HOST_SECRET=not-in-container\n");
});
after(() => rm(cwd, { recursive: true, force: true }));

/** Finds the live sandbox by a unique marker written inside its private tmpfs. */
async function findRunning(marker: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const { stdout } = await exec("docker", [
      "ps",
      "--filter",
      "name=autopilot-fixture-",
      "--format",
      "{{.Names}}",
    ]);
    for (const name of stdout.trim().split("\n").filter(Boolean)) {
      if (
        await exec("docker", [
          "exec",
          name,
          "test",
          "-f",
          `/work/${marker}`,
        ]).then(
          () => true,
          () => false,
        )
      )
        return name;
    }
    await delay(50);
  }
  throw new Error("Fixture container did not start");
}

/** Waits for Docker to remove the named container, including after runner death. */
async function assertRemoved(name: string) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const { stdout } = await exec("docker", [
      "ps",
      "-a",
      "--filter",
      `name=^/${name}$`,
      "--format",
      "{{.Names}}",
    ]);
    if (!stdout.trim()) return;
    await delay(100);
  }
  assert.fail(`Fixture container survived: ${name}`);
}

const nodeImage = process.env.SANDBOX_DOCKER_IMAGE;
test(
  "seals and independently checks a large web file in pinned offline Node",
  { skip: !nodeImage },
  async () => {
    const backend = await prepareFixtureBackend("docker", undefined, nodeImage);
    const publicCheck = await backend.runReadOnly({
      cwd,
      commit,
      signal: new AbortController().signal,
      command: `test ! -w web/app.ts && test ! -e .gitignore && test ! -e /sys/class/net/eth0 && test "$(id -G)" = 65534 && node web/app.ts`,
    });
    assert.equal(publicCheck.output, "old\n");
    assert.equal(publicCheck.code, 0);
    const candidate = await backend.sealEdit({
      cwd,
      commit,
      path: "web/app.ts",
      before: 'console.log("old");',
      after: 'console.log("new");',
      signal: new AbortController().signal,
    });
    const verification = await verifyCandidate(
      cwd,
      candidate,
      [{ name: "output", command: 'test "$(node web/app.ts)" = new' }],
      { image: backend.image },
    );
    assert.equal(verification.passed, true, JSON.stringify(verification));
    assert.equal(verification.tree, candidate.tree);
  },
);

test("uses only the pinned blobs and denies host access", async () => {
  process.env.AUTOPILOT_HOST_SENTINEL = "synthetic";
  try {
    const result = await runFixture({
      cwd,
      commit,
      command: `set -eu
      test "$(cat src/fixture)" = pinned
      test ! -e .git && test ! -e .env && test ! -S /var/run/docker.sock
      test -z "\${AUTOPILOT_HOST_SENTINEL:-}" && test "$(id -u)" = 65534
      test ! -e /sys/class/net/eth0
      ! touch /outside 2>/dev/null
      touch /work/disposable
      echo isolated`,
    });
    assert.deepEqual(result, {
      code: 0,
      outcome: "exited",
      output: "isolated\n",
    });
  } finally {
    delete process.env.AUTOPILOT_HOST_SENTINEL;
  }
});

test("rejects unsupported Git modes before Docker and caps combined output", async () => {
  await symlink("/outside", join(cwd, "link"));
  git("add", "link");
  git("commit", "-qm", "unsupported link");
  await assert.rejects(
    runFixture({ cwd, commit: git("rev-parse", "HEAD"), command: ":" }),
    /Unsupported fixture path or mode/,
  );
  const result = await runFixture({ cwd, commit, command: "yes fixture" });
  assert.equal(result.outcome, "output_limit");
  assert.equal(Buffer.byteLength(result.output), 16384);
});

test("cancels a live fixture and verifies Docker resource settings", async () => {
  const controller = new AbortController();
  const running = runFixture({
    cwd,
    commit,
    command: "touch cancel-ready; sleep 30",
    seconds: 10,
    signal: controller.signal,
  });
  let name: string;
  try {
    name = await findRunning("cancel-ready");
    const { stdout } = await exec("docker", [
      "inspect",
      "--format",
      "{{json .HostConfig}}",
      name,
    ]);
    const config = JSON.parse(stdout);
    assert.equal(config.NetworkMode, "none");
    assert.equal(config.PidsLimit, 32);
    assert.equal(config.Memory, 128 * 1024 * 1024);
    assert.equal(config.MemorySwap, config.Memory);
    assert.equal(config.NanoCpus, 1e9);
    assert.deepEqual(config.CapDrop, ["ALL"]);
    assert.equal(config.ReadonlyRootfs, true);
    assert.equal(config.Binds, null);
  } finally {
    controller.abort();
    assert.equal((await running).outcome, "canceled");
  }
  await assertRemoved(name);
});

test("seals new and changed files and gives review and verification independent copies", async () => {
  const candidate = await sealCandidate(
    cwd,
    commit,
    "echo fixed > src/fixture; echo added > src/new",
  );
  const reviewed = await reviewCandidate(
    cwd,
    candidate,
    `set -eu
    test "$(cat src/fixture)" = fixed
    test "$(cat src/new)" = added
    if rm src/new || touch new; then exit 1; fi
    test "$(id -u)" = 65534`,
  );
  assert.equal(reviewed.code, 0, reviewed.output);
  assert.equal(reviewed.tree, candidate.tree);
  const verification = await verifyCandidate(
    cwd,
    candidate,
    [
      {
        name: "writable",
        command: 'test "$(cat src/new)" = added && rm src/new',
      },
      { name: "clean", command: "test -f src/new" },
      {
        name: "regression",
        command:
          'echo synthetic-secret >&2; test "$(cat src/fixture)" = pinned',
      },
      { name: "broken baseline", command: "false" },
    ],
    { redact: ["synthetic-secret"] },
  );
  assert.equal(verification.tree, candidate.tree);
  assert.deepEqual(
    verification.results.map(({ status }) => status),
    ["passed", "passed", "candidate_failed", "baseline_failed"],
  );
  assert.equal(verification.passed, false);
  assert.equal(verification.results[2].feedback, "[redacted]\n");
  await assert.rejects(
    reviewCandidate(cwd, { ...candidate, tree: "wrong" }, ":"),
    /tree mismatch/,
  );
});

test("rejects protected paths, binary changes, special files and oversized snapshots", async () => {
  for (const [command, expected] of [
    ["touch verification.sh", /Protected fixture path/],
    ["ln -s fixture src/link", /Unsupported fixture path or mode/],
    ["printf '\\000' > src/bin", /Binary fixture change/],
    ["dd if=/dev/zero of=src/large bs=1024 count=1025", /exceeds its limits/],
    ["chmod 777 src/fixture", /Unsupported fixture file mode/],
    [":", /Empty or oversized fixture patch/],
  ] as const)
    await assert.rejects(sealCandidate(cwd, commit, command), expected);
});

test("the in-container deadline stops a sleeping fixture", async () => {
  const result = await runFixture({
    cwd,
    commit,
    command: "sleep 30",
    seconds: 1,
  });
  assert.equal(result.outcome, "timeout");
});

test("an unavailable Docker endpoint is not reported as a check failure", async () => {
  const moduleUrl = new URL("../../src/sandbox/local.js", import.meta.url).href;
  const { stdout } = await exec(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runFixture } from ${JSON.stringify(moduleUrl)}; console.log((await runFixture(${JSON.stringify({ cwd, commit, command: "false" })})).outcome);`,
    ],
    {
      env: {
        ...process.env,
        DOCKER_CONTEXT: "",
        DOCKER_HOST: `unix://${join(cwd, "missing-docker.sock")}`,
      },
      timeout: 15_000,
    },
  );
  assert.equal(stdout.trim(), "infrastructure");
});

test("Docker removes the sandbox after the host runner is killed", async () => {
  const moduleUrl = new URL("../../src/sandbox/local.js", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runFixture } from ${JSON.stringify(moduleUrl)}; await runFixture(${JSON.stringify({ cwd, commit, command: "touch death-ready; sleep 30", seconds: 4 })});`,
    ],
    { stdio: "ignore" },
  );
  const exited = once(child, "exit");
  let name: string;
  try {
    name = await findRunning("death-ready");
  } finally {
    child.kill("SIGKILL");
    assert.deepEqual(await exited, [null, "SIGKILL"]);
  }
  await assertRemoved(name);
});
