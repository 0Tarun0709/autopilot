/** Verifies signed delivery intake, scope, deduplication, and staging with PostgreSQL. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { buildApi } from "../../src/api.js";
import {
  acceptDelivery,
  deliveryQueue,
  stageDelivery,
} from "../../src/db/webhook-inbox.js";
import { startInboxWorker } from "../../src/worker.js";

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
const secret = "synthetic-integration-secret";
const workspace = randomUUID();
const api = buildApi(secret, (id, event) =>
  acceptDelivery(pool, boss, id, event),
);

before(async () => {
  await boss.start();
  await pool.query(
    "INSERT INTO github_installations (id, workspace_id, enabled) VALUES (101, $1, true), (102, $2, true), (103, $3, false)",
    [workspace, randomUUID(), randomUUID()],
  );
  await pool.query(
    "INSERT INTO github_repositories (installation_id, id, enabled) VALUES (101, 201, true), (101, 202, false), (102, 203, true), (103, 204, true)",
  );
});
after(async () => {
  try {
    await api.close();
    await boss.stop();
  } finally {
    await pool.end();
  }
});

/** Submits a synthetic signed issue webhook to the HTTP handler. */
function send(deliveryId: string, installationId = 101, repositoryId = 201) {
  const payload = JSON.stringify({
    installation: { id: installationId },
    repository: { id: repositoryId },
    sender: { id: 301, type: "User" },
    issue: { number: 401 },
    action: "opened",
  });
  return api.inject({
    method: "POST",
    url: "/webhooks/github",
    payload,
    headers: {
      "content-type": "application/json",
      "x-github-delivery": deliveryId,
      "x-github-event": "issues",
      "x-hub-signature-256":
        "sha256=" + createHmac("sha256", secret).update(payload).digest("hex"),
    },
  });
}

/** Reads the trusted workspace association and processing timestamp for a delivery. */
async function readDelivery(id: string) {
  const {
    rows: [row],
  } = await pool.query<{ workspace_id: string; staged_at: Date | null }>(
    "SELECT workspace_id, staged_at FROM github_deliveries WHERE id = $1",
    [id],
  );
  return row;
}

test(
  "rolls back intake if enqueue fails, then deduplicates a retry and stages it once",
  { timeout: 15_000 },
  async () => {
    const id = randomUUID();
    const failed = await send(id);
    assert.equal(failed.statusCode, 503);
    assert.equal(await readDelivery(id), undefined);
    await boss.createQueue(deliveryQueue);

    const responses = await Promise.all([send(id), send(id)]);
    assert.deepEqual(
      responses.map((res) => res.statusCode),
      [202, 202],
    );
    assert.deepEqual(responses.map((res) => res.json().status).sort(), [
      "accepted",
      "duplicate",
    ]);
    assert.deepEqual(await readDelivery(id), {
      workspace_id: workspace,
      staged_at: null,
    });
    assert.deepEqual(
      (await boss.findJobs(deliveryQueue)).map(({ data }) => data),
      [{ deliveryId: id }],
    );

    await startInboxWorker(boss, pool);
    let row = await readDelivery(id);
    for (let attempts = 0; !row?.staged_at && attempts < 100; attempts++) {
      await sleep(50);
      row = await readDelivery(id);
    }
    assert.ok(row?.staged_at);
    await stageDelivery(pool, id);
    assert.deepEqual(await readDelivery(id), row);
  },
);

test("does not persist or enqueue deliveries outside enabled local scope", async () => {
  for (const [installationId, repositoryId] of [
    [101, 202],
    [101, 203],
    [103, 204],
    [104, 201],
  ]) {
    const id = randomUUID();
    assert.equal(
      (await send(id, installationId, repositoryId)).json().status,
      "out_of_scope",
    );
    assert.equal(await readDelivery(id), undefined);
  }
  assert.equal((await boss.findJobs(deliveryQueue)).length, 1);
});
