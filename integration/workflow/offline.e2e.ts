/** Runs the offline coupon lifecycle against PostgreSQL, including a killed worker. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import pg from "pg";
import { cancelIssue, ensurePending } from "../../src/db/issue-work.js";
import {
  claimOffline,
  completeOffline,
  enableOffline,
  heartbeatOffline,
} from "../../src/db/offline-workflow.js";
import { freezeRun, type RunKey } from "../../src/db/run-leases.js";
import { inTransaction } from "../../src/db/run-queue.js";
import { couponResult } from "../../src/workflow/coupon-engine.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString);
const pool = new pg.Pool({ connectionString });
const scope = { installationId: 701, repositoryId: 702 };
const workspaceId = randomUUID();
const workerPath = fileURLToPath(
  new URL("../../src/bin/offline-worker.js", import.meta.url),
);

before(async () => {
  await pool.query(
    "INSERT INTO github_installations (id,workspace_id,enabled) VALUES ($1,$2,true)",
    [scope.installationId, workspaceId],
  );
  await pool.query(
    "INSERT INTO github_repositories (installation_id,id,enabled) VALUES ($1,$2,true)",
    [scope.installationId, scope.repositoryId],
  );
});
after(() => pool.end());

/** Seeds an acknowledged issue and explicitly opts its sealed run into the fixture. */
async function seed(issueNumber: number, budget?: number): Promise<RunKey> {
  const input = {
    issueRevision: "coupon-v1",
    baseSha: "a".repeat(40),
    policy: { version: "fixture-v1" },
    verification: ["coupon"],
    environment: "local-fixture",
  };
  assert.ok(
    await inTransaction(pool, (client) =>
      ensurePending(client, { ...scope, issueNumber }, input.issueRevision),
    ),
  );
  const {
    rows: [row],
  } = await pool.query<{ run_id: string }>(
    "SELECT run_id FROM github_issue_work WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3",
    [scope.installationId, scope.repositoryId, issueNumber],
  );
  const key = { workspaceId, runId: row.run_id };
  assert.ok(await freezeRun(pool, key, input));
  assert.ok(await enableOffline(pool, key, budget));
  return key;
}

/** Runs a worker until it exits or commits its first stage, then kills it. */
async function runWorker(key: RunKey, killAfterFirst = false) {
  const child = fork(workerPath, [key.workspaceId, key.runId], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  let first: unknown;
  child.on("message", (task) => {
    if (killAfterFirst) {
      first = task;
      child.kill("SIGKILL");
    } else child.send("continue");
  });
  try {
    assert.deepEqual(
      await exited,
      killAfterFirst ? [null, "SIGKILL"] : [0, null],
    );
    if (killAfterFirst)
      assert.deepEqual(first, { stage: "triage", attempt: 0 });
  } finally {
    clearTimeout(timer);
  }
}

/** Reads the local publisher's output and typed terminal reason. */
async function outcome(key: RunKey) {
  const { rows } = await pool.query(
    "SELECT reason,attempt FROM run_outcomes LEFT JOIN recorded_drafts USING (run_id) WHERE run_id=$1",
    [key.runId],
  );
  return rows;
}

test("a killed worker resumes and records only candidate three once", async () => {
  const key = await seed(1);
  await runWorker(key, true);
  const completed = await pool.query(
    "SELECT stage,digest FROM run_artifacts WHERE run_id=$1",
    [key.runId],
  );
  assert.equal(completed.rows.length, 1);
  assert.equal(completed.rows[0].stage, "triage");
  await runWorker(key);
  await runWorker(key);
  assert.deepEqual(await outcome(key), [{ reason: "recorded", attempt: 3 }]);
  const gates = await pool.query(
    `SELECT attempt,stage,payload->>'blocker' AS blocker,payload->>'passed' AS passed
    FROM run_artifacts WHERE run_id=$1 AND stage IN ('review','verify') ORDER BY attempt,stage`,
    [key.runId],
  );
  assert.deepEqual(
    gates.rows.map(({ blocker, passed }) =>
      blocker ? "block" : (passed ?? "approve"),
    ),
    ["block", "true", "approve", "false", "approve", "true"],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT stage,digest FROM run_artifacts WHERE run_id=$1 AND stage='triage'",
        [key.runId],
      )
    ).rows,
    completed.rows,
  );
});

test("race both gates, reject wrong-tree and duplicate evidence, and stop at exhaustion", async () => {
  const key = await seed(2);
  for (let attempt = 1; attempt <= 3; attempt++) {
    let review;
    while (!review) {
      const work = await claimOffline(pool, key);
      assert.ok(work);
      if (work.task.stage === "review") review = work;
      else
        assert.ok(
          await completeOffline(
            pool,
            key,
            work.task,
            work.token,
            couponResult(work, true),
          ),
        );
    }
    const verify = await claimOffline(pool, key);
    assert.equal(verify?.task.stage, "verify");
    assert.ok(verify);
    assert.equal(
      await completeOffline(pool, key, verify.task, verify.token, {
        base: verify.base,
        checks: verify.checks,
        tree: "0".repeat(64),
        passed: true,
      }),
      false,
    );
    assert.deepEqual(
      await Promise.all(
        [review, verify].map((work) =>
          completeOffline(
            pool,
            key,
            work.task,
            work.token,
            couponResult(work, true),
          ),
        ),
      ),
      [true, true],
    );
    assert.equal(
      await completeOffline(
        pool,
        key,
        review.task,
        review.token,
        couponResult(review, true),
      ),
      false,
    );
  }
  assert.equal(await claimOffline(pool, key), null);
  assert.deepEqual(await outcome(key), [
    { reason: "candidate_exhausted", attempt: null },
  ]);
});

test("expired and canceled work is fenced; competing runs and budgets limit claims", async () => {
  const key = await seed(3);
  const competitor = await seed(4, 0);
  const stale = await claimOffline(pool, key);
  assert.ok(stale);
  assert.equal(await claimOffline(pool, competitor), null);
  assert.ok(await heartbeatOffline(pool, key, stale.task, stale.token));
  await pool.query(
    "UPDATE run_tasks SET lease_until=now()-interval '1 second' WHERE run_id=$1",
    [key.runId],
  );
  const current = await claimOffline(pool, key);
  assert.ok(current);
  assert.notEqual(current.token, stale.token);
  assert.equal(
    await completeOffline(
      pool,
      key,
      stale.task,
      stale.token,
      couponResult(stale),
    ),
    false,
  );
  await cancelIssue(pool, { ...scope, issueNumber: 3 }, "issue_closed");
  assert.equal(
    await completeOffline(
      pool,
      key,
      current.task,
      current.token,
      couponResult(current),
    ),
    false,
  );
  assert.equal(
    await heartbeatOffline(pool, key, current.task, current.token),
    false,
  );
  assert.equal(await claimOffline(pool, key), null);
  assert.deepEqual(await outcome(key), [{ reason: "canceled", attempt: null }]);
  assert.equal(await claimOffline(pool, competitor), null);
  assert.deepEqual(await outcome(competitor), [
    { reason: "budget_exhausted", attempt: null },
  ]);
});
