/** Exercises snapshot sealing and lease fencing against disposable PostgreSQL. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { cancelIssue, ensurePending, revoke } from "../../src/db/issue-work.js";
import {
  claimTriage,
  completeTriage,
  freezeRun,
  heartbeatTriage,
} from "../../src/db/run-leases.js";
import { inTransaction } from "../../src/db/run-queue.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(
  connectionString,
  "Use pnpm test:integration for a disposable database",
);
const pool = new pg.Pool({ connectionString });
const workspaceId = randomUUID();
const scope = { installationId: 601, repositoryId: 602 };
const snapshot = {
  issueRevision: "fixture-revision",
  baseSha: "a".repeat(40),
  policy: { version: "offline-v1" },
  verification: ["fixture-test"],
  environment: "offline-fixture",
};

before(async () => {
  await pool.query(
    "INSERT INTO github_installations (id, workspace_id, enabled) VALUES ($1, $2, true)",
    [scope.installationId, workspaceId],
  );
  await pool.query(
    "INSERT INTO github_repositories (installation_id, id, enabled) VALUES ($1, $2, true)",
    [scope.installationId, scope.repositoryId],
  );
});
after(() => pool.end());

/** Creates a real M1 pending row rather than bypassing the acknowledgment model. */
async function pending(issueNumber: number) {
  const issue = { ...scope, issueNumber };
  assert.ok(
    await inTransaction(pool, (client) =>
      ensurePending(client, issue, snapshot.issueRevision),
    ),
  );
  const { rows } = await pool.query<{ run_id: string }>(
    "SELECT run_id FROM github_issue_work WHERE installation_id = $1 AND repository_id = $2 AND issue_number = $3",
    [scope.installationId, scope.repositoryId, issueNumber],
  );
  return { workspaceId, runId: rows[0].run_id };
}

test("only an enabled, correctly scoped pending run can freeze inputs once", async () => {
  const key = await pending(1);
  const outsider = { ...key, workspaceId: randomUUID() };
  assert.equal(await claimTriage(pool, key), null);
  assert.equal(await freezeRun(pool, outsider, snapshot), false);
  assert.equal(
    await freezeRun(pool, key, { ...snapshot, issueRevision: "stale" }),
    false,
  );
  await assert.rejects(freezeRun(pool, key, { ...snapshot, verification: [] }));
  assert.ok(await freezeRun(pool, key, snapshot));
  assert.equal(
    await freezeRun(pool, key, { ...snapshot, baseSha: "b".repeat(40) }),
    false,
  );
  assert.equal(await claimTriage(pool, outsider), null);
  const { rows } = await pool.query(
    "SELECT base_sha, verification FROM run_snapshots WHERE run_id = $1",
    [key.runId],
  );
  assert.deepEqual(rows, [
    { base_sha: snapshot.baseSha, verification: snapshot.verification },
  ]);
});

test("concurrent claims single-own a lease; expiration rotates the token and fences late results", async () => {
  const key = await pending(2);
  assert.ok(await freezeRun(pool, key, snapshot));
  const claims = (
    await Promise.all([claimTriage(pool, key), claimTriage(pool, key)])
  ).filter((claim) => claim !== null);
  assert.equal(claims.length, 1);
  const [first] = claims;
  assert.equal(first.execution, 1);
  assert.ok(await heartbeatTriage(pool, key, first.token));
  await pool.query(
    "UPDATE run_tasks SET lease_until = statement_timestamp() - interval '1 second' WHERE run_id = $1",
    [key.runId],
  );
  assert.equal(await heartbeatTriage(pool, key, first.token), false);
  assert.equal(
    await completeTriage(pool, key, first.token, "actionable"),
    false,
  );
  const second = await claimTriage(pool, key);
  assert.ok(second);
  assert.equal(second.execution, 2);
  assert.notEqual(second.token, first.token);
  assert.equal(
    await completeTriage(pool, key, first.token, "actionable"),
    false,
  );
  assert.ok(await completeTriage(pool, key, second.token, "needs_approval"));
  assert.equal(
    await completeTriage(pool, key, second.token, "actionable"),
    false,
  );
  assert.equal(await claimTriage(pool, key), null);
  const { rows } = await pool.query(
    "SELECT disposition FROM run_tasks WHERE run_id = $1",
    [key.runId],
  );
  assert.deepEqual(rows, [{ disposition: "needs_approval" }]);
});

test("expired leases cannot be reclaimed after three executions", async () => {
  const key = await pending(6);
  assert.ok(await freezeRun(pool, key, snapshot));
  for (let execution = 1; execution <= 3; execution++) {
    const claim = await claimTriage(pool, key);
    assert.equal(claim?.execution, execution);
    await pool.query(
      "UPDATE run_tasks SET lease_until = statement_timestamp() - interval '1 second' WHERE run_id = $1",
      [key.runId],
    );
  }
  assert.equal(await claimTriage(pool, key), null);
});

test("deadline, issue closure, and repository revocation fence active leases", async () => {
  for (const reason of ["deadline", "closure", "revocation"] as const) {
    const issueNumber = { deadline: 3, closure: 4, revocation: 5 }[reason];
    const key = await pending(issueNumber);
    assert.ok(await freezeRun(pool, key, snapshot));
    const claim = await claimTriage(pool, key);
    assert.ok(claim);
    if (reason === "deadline") {
      await pool.query(
        "UPDATE run_snapshots SET deadline = statement_timestamp() - interval '1 second' WHERE run_id = $1",
        [key.runId],
      );
    } else if (reason === "closure") {
      await cancelIssue(pool, { ...scope, issueNumber }, "issue_closed");
    } else {
      await inTransaction(pool, (client) =>
        revoke(client, scope.installationId, [scope.repositoryId]),
      );
    }
    assert.equal(await heartbeatTriage(pool, key, claim.token), false);
    assert.equal(
      await completeTriage(pool, key, claim.token, "actionable"),
      false,
    );
    assert.equal(await claimTriage(pool, key), null);
  }
});
