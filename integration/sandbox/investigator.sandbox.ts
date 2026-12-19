/** Checks the Pi investigator's actual workspace operations on a non-coupon fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { investigatorTools } from "../../src/engines/pi/investigator-tools.js";
import { implementerEdit } from "../../src/engines/pi/implementer-tools.js";
import { verifyCandidate } from "../../src/sandbox/candidate.js";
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
    const backend = await prepareFixtureBackend("docker");
    const {
      tools: [read, reproduce],
      observations,
    } = investigatorTools({
      runReadOnly: backend.runReadOnly,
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
    assert.equal(
      (await read.execute("9", { path: "src/locale" })).details.id,
      "e9",
    );
    controller.abort();
    await assert.rejects(read.execute("10", { path: "src/locale" }), {
      name: "AbortError",
    });
    assert.equal(observations().length, 5);
    const implementation = {
      cwd,
      commit,
      sealEdit: backend.sealEdit,
      runReadOnly: backend.runReadOnly,
      recipes: { refresh: 'test "$(cat src/locale)" = fr' },
      allowedPaths: ["src/locale"],
    };
    const canceled = implementerEdit({
      ...implementation,
      signal: controller.signal,
    });
    await assert.rejects(
      canceled.tool.execute("canceled", {
        path: "src/locale",
        before: "en",
        after: "fr",
      }),
      { name: "AbortError" },
    );
    const edit = implementerEdit({
      ...implementation,
      signal: new AbortController().signal,
    });
    await assert.rejects(
      edit.tool.execute("protected", {
        path: "src/large",
        before: "x",
        after: "y",
      }),
      /not approved/,
    );
    await assert.rejects(
      backend.sealEdit({
        ...implementation,
        signal: new AbortController().signal,
        path: "src/locale",
        before: "dirty",
        after: "fr",
      }),
      /pinned base/,
    );
    await edit.tool.execute("valid", {
      path: "src/locale",
      before: "en\n",
      after: "intermediate\n",
    });
    const [readDraft, , diff, check] = edit.tools;
    assert.equal(
      (await readDraft.execute("read", { path: "src/locale" })).details.output,
      "intermediate\n",
    );
    assert.match(
      (await diff.execute("diff", {})).details.output,
      /intermediate/,
    );
    await assert.rejects(
      check.execute("deny", { recipe: "arbitrary" }),
      /approved check/,
    );
    assert.equal(
      (await check.execute("check", { recipe: "refresh" })).details.outcome,
      "failed",
    );
    await assert.rejects(edit.seal(), /failed an approved check/);
    assert.equal(await readFile(locale, "utf8"), "dirty\n");
    await assert.rejects(
      edit.tool.execute("duplicate", {
        path: "src/locale",
        before: "en",
        after: "de",
      }),
      /matching replacement/,
    );
    await assert.rejects(edit.seal(), /unresolved rejection/);
    assert.equal(edit.observations().at(-1)?.outcome, "rejected");
    await edit.tool.execute("complete", {
      path: "src/locale",
      before: "intermediate",
      after: "fr",
    });
    assert.equal(
      (await check.execute("verify", { recipe: "refresh" })).details.outcome,
      "passed",
    );
    const candidate = await edit.seal();
    await assert.rejects(edit.seal(), /No unsealed fixture edit/);
    const result = await verifyCandidate(cwd, candidate, [
      {
        name: "retains selected locale",
        command: 'test "$(cat src/locale)" = fr',
      },
    ]);
    assert.equal(result.passed, true);
    assert.equal(result.tree, candidate.tree);
    assert.equal(await readFile(locale, "utf8"), "dirty\n");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
