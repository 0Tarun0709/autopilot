/** Verifies that investigator tools use only their injected sandbox runner. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { investigatorTools } from "../../../src/engines/pi/investigator-tools.js";

test("routes approved operations to the selected runner without falling back", async () => {
  const cwd = "/unused-fixture";
  const commit = "a".repeat(40);
  const commands: string[] = [];
  const {
    tools: [read, reproduce],
  } = investigatorTools({
    cwd,
    commit,
    recipes: { refresh: "approved-command" },
    signal: new AbortController().signal,
    /** Records requests without touching Docker or the filesystem. */
    async runReadOnly(input) {
      assert.equal(input.cwd, cwd);
      assert.equal(input.commit, commit);
      assert.equal(input.signal.aborted, false);
      commands.push(input.command);
      return {
        outcome: "infrastructure",
        code: null,
        output: "untrusted error text",
      };
    },
  });
  await assert.rejects(
    read.execute("1", { path: "../locale" }),
    /Unsupported fixture path/,
  );
  await assert.rejects(
    reproduce.execute("2", { recipe: "unknown" }),
    /Unknown reproduction recipe/,
  );
  assert.deepEqual(commands, []);
  const result = await read.execute("3", { path: "src/locale" });
  assert.equal(result.details.outcome, "infrastructure");
  assert.equal(result.details.output, "");
  await reproduce.execute("4", { recipe: "refresh" });
  await assert.rejects(
    read.execute("5", { path: "src/locale", first: 1, last: 81 }),
    /Invalid fixture line range/,
  );
  const range = await read.execute("6", {
    path: "src/locale",
    first: 2,
    last: 4,
  });
  assert.equal(range.details.target, "src/locale:2-4");
  assert.deepEqual(commands, [
    "test -f './src/locale' && cat './src/locale'",
    "approved-command",
    "test -f './src/locale' && sed -n '2,4p' './src/locale'",
  ]);
});
