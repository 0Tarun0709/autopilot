/** Checks the Pi investigator's actual workspace operations on a non-coupon fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { investigatorTools } from "../../src/engines/pi/investigator-tools.js";
import { prepareFixtureBackend } from "../../src/sandbox/provider.js";

test("investigation reads the pinned locale fixture and records only bounded observations", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "autopilot-locale-"));
  /** Runs Git only in the synthetic locale fixture. */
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
  try {
    git("init", "-q");
    await mkdir(join(cwd, "src"));
    const locale = join(cwd, "src/locale");
    await writeFile(locale, "en\n");
    await writeFile(join(cwd, "src/large"), "x".repeat(5000));
    git("add", "src");
    git("commit", "-qm", "locale fixture");
    const commit = git("rev-parse", "HEAD");
    await writeFile(locale, "dirty\n");
    const controller = new AbortController();
    const {
      tools: [read, reproduce],
      observations,
    } = investigatorTools({
      runReadOnly: (await prepareFixtureBackend("docker")).runReadOnly,
      cwd,
      commit,
      signal: controller.signal,
      redact: ["synthetic-sentinel"],
      recipes: {
        refresh:
          "test \"$(cat src/locale)\" = en && printf 'after=en synthetic-sentinel\\n'",
        write_probe: "printf fr > src/locale",
      },
    });
    await assert.rejects(
      read.execute("1", { path: "../locale" }),
      /Unsupported fixture path/,
    );
    await assert.rejects(
      reproduce.execute("2", { recipe: "not-approved" }),
      /Unknown reproduction recipe/,
    );
    assert.equal(observations().length, 0);
    assert.deepEqual(
      (await read.execute("3", { path: "src/locale" })).details,
      {
        id: "e3",
        commit,
        operation: "read",
        target: "src/locale",
        outcome: "passed",
        output: "en\n",
      },
    );
    assert.equal(
      (await reproduce.execute("4", { recipe: "refresh" })).details.output,
      "after=en [redacted]\n",
    );
    assert.equal(
      (await reproduce.execute("5", { recipe: "write_probe" })).details.outcome,
      "failed",
    );
    const large = (await read.execute("6", { path: "src/large" })).details;
    assert.equal(large.outcome, "output_limit");
    assert.equal(large.output, "");
    for (let i = 0; i < 2; i++)
      await assert.rejects(
        reproduce.execute("unused", { recipe: "not-approved" }),
        /Unknown reproduction recipe/,
      );
    await assert.rejects(
      read.execute("9", { path: "src/locale" }),
      /quota exhausted/,
    );
    controller.abort();
    await assert.rejects(read.execute("10", { path: "src/locale" }), {
      name: "AbortError",
    });
    assert.equal(observations().length, 4);
    assert.equal(await readFile(locale, "utf8"), "dirty\n");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
