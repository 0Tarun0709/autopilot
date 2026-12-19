import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRepositoryEnabled } from "../src/policy/repository.js";

test("a disabled repository cannot pass the start-work gate", () => {
  assert.deepEqual(checkRepositoryEnabled(false), {
    allowed: false,
    reason: "repository_disabled",
  });
});

test("an enabled repository passes the enablement check only", () => {
  assert.deepEqual(checkRepositoryEnabled(true), { allowed: true });
});
