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
import { runFixture } from "../../src/sandbox/local.js";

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

test("the in-container deadline stops a sleeping fixture", async () => {
  const result = await runFixture({
    cwd,
    commit,
    command: "sleep 30",
    seconds: 1,
  });
  assert.equal(result.outcome, "timeout");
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
