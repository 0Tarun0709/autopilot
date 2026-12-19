/** Checks transaction visibility and rollback using real PostgreSQL and pg-boss. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { PgBoss } from "pg-boss";
import {
  inTransaction,
  saveAndEnqueueRun,
  startRunQueue,
} from "../src/db/run-queue.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(
  connectionString,
  "Use pnpm test:integration for a disposable database",
);

const pool = new pg.Pool({ connectionString });
const boss = new PgBoss({
  connectionString,
  supervise: false,
  schedule: false,
});

before(async () => {
  await boss.start();
  await boss.createQueue(startRunQueue);
});

after(async () => {
  try {
    await boss.stop();
  } finally {
    await pool.end();
  }
});

/** Reads through the pool, outside the transaction under test. */
async function readRun(runId: string) {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM runs WHERE id = $1",
    [runId],
  );
  return rows;
}

test("a migrated database commits both the run and its task", async () => {
  const runId = randomUUID();
  const jobId = await inTransaction(pool, async (client) => {
    const id = await saveAndEnqueueRun(client, boss, runId);
    assert.deepEqual(await readRun(runId), []);
    assert.deepEqual(await boss.findJobs(startRunQueue, { id }), []);
    return id;
  });

  assert.deepEqual(await readRun(runId), [{ id: runId }]);
  const jobs = await boss.findJobs(startRunQueue, { id: jobId });
  assert.deepEqual(
    jobs.map(({ data }) => data),
    [{ runId }],
  );
});

test("a failure after enqueue rolls back both the run and its task", async () => {
  const runId = randomUUID();
  const rollback = new Error("intentional failure after enqueue");
  let jobId: string | undefined;

  await assert.rejects(
    inTransaction(pool, async (client) => {
      jobId = await saveAndEnqueueRun(client, boss, runId);
      throw rollback;
    }),
    (error) => error === rollback,
  );

  assert.ok(jobId);
  assert.deepEqual(await readRun(runId), []);
  assert.deepEqual(await boss.findJobs(startRunQueue, { id: jobId }), []);
});
