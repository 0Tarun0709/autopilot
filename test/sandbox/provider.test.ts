/** Exercises sandbox selection and preflight before any work can be claimed. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareFixtureBackend } from "../../src/sandbox/provider.js";

test("rejects absent, unsupported, incomplete and failing backends without fallback", async () => {
  let checks = 0;
  const available = {
    image: "fixture-image",
    /** Selection must not write to a workspace. */
    async sealEdit(): Promise<never> {
      throw new Error("Unexpected edit");
    },
    /** A successful startup check for the synthetic backend. */
    async preflight() {
      checks++;
      return true;
    },
    /** A read-only runner that should not execute during selection. */
    async runReadOnly(): Promise<never> {
      throw new Error("Unexpected task dispatch");
    },
  };
  const installed = new Map([
    ["fixture", available],
    ["incomplete", { ...available, image: "" }],
    ["unavailable", { ...available, preflight: async () => false }],
  ]);
  await assert.rejects(prepareFixtureBackend(undefined, installed), /required/);
  await assert.rejects(
    prepareFixtureBackend("unikraft", installed),
    /not installed or approved/,
  );
  await assert.rejects(
    prepareFixtureBackend("incomplete", installed),
    /missing required capabilities/,
  );
  await assert.rejects(
    prepareFixtureBackend("unavailable", installed),
    /preflight failed/,
  );
  assert.equal(checks, 0);
  const selected = await prepareFixtureBackend("fixture", installed);
  assert.deepEqual(selected, {
    provider: "fixture",
    image: available.image,
    runReadOnly: available.runReadOnly,
    sealEdit: available.sealEdit,
  });
  assert.equal(checks, 1);
});
