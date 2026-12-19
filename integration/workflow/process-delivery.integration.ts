/** Replays signed M1 deliveries against PostgreSQL and a synthetic GitHub App. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { buildApi } from "../../src/api.js";
import { acceptDelivery, deliveryQueue } from "../../src/db/webhook-inbox.js";
import type {
  GitHubIssues,
  IssueComment,
  IssueFacts,
} from "../../src/integrations/github/issues.js";
import { startInboxWorker } from "../../src/worker.js";
import { processDelivery } from "../../src/workflow/process-delivery.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString);
const pool = new pg.Pool({ connectionString });
const boss = new PgBoss({
  schema: "m1_workflow_queue",
  connectionString,
  supervise: false,
  schedule: false,
});
const secret = "synthetic-m1-secret";
const api = buildApi(secret, (id, event) =>
  acceptDelivery(pool, boss, id, event),
);
const issues = new Map<number, IssueFacts>();
const comments = new Map<number, IssueComment>();
let loseCreateResponse = false;
let failBeforeCreate = false;
let writes = 0;
const github: GitHubIssues = {
  readIssue: async ({ issueNumber }) => issues.get(issueNumber) ?? null,
  canMaintain: async (_scope, actor) => actor === 501,
  readComment: async (_scope, id) => ({
    id,
    authorId: 501,
    body: id === 711 ? "@autopilot fix" : "not a command",
  }),
  findStatus: async ({ issueNumber }, marker) => {
    const comment = comments.get(issueNumber);
    return comment?.authorId === 999 && comment.body.startsWith(marker + "\n")
      ? comment
      : null;
  },
  createStatus: async ({ issueNumber }, body) => {
    writes++;
    if (failBeforeCreate) throw new Error("synthetic ambiguous failure");
    const id = 800 + issueNumber;
    comments.set(issueNumber, { id, authorId: 999, body });
    if (loseCreateResponse) throw new Error("synthetic lost response");
    return id;
  },
  updateStatus: async ({ issueNumber }, id, body) => {
    assert.equal(comments.get(issueNumber)?.id, id);
    comments.set(issueNumber, { id, authorId: 999, body });
  },
};

before(async () => {
  await boss.start();
  await boss.createQueue(deliveryQueue);
  await pool.query(
    "INSERT INTO github_installations (id, workspace_id, enabled) VALUES (401, $1, true)",
    [randomUUID()],
  );
  await pool.query(
    "INSERT INTO github_repositories (installation_id, id, enabled) VALUES (401, 402, true), (401, 403, true), (401, 404, false)",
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

/** Creates an issue with explicit current facts independent of its delivery history. */
function seed(number: number, changes: Partial<IssueFacts> = {}) {
  issues.set(number, {
    open: true,
    pullRequest: false,
    authorId: 501,
    revision: "2026-12-19T00:00:00Z",
    labels: ["bug"],
    ...changes,
  });
}

/** Signs a synthetic event without persisting any private issue or comment body. */
async function send(
  type: string,
  action: string,
  number: number,
  options: {
    id?: string;
    actor?: number;
    actorType?: string;
    repo?: number;
    extra?: object;
    expected?: string;
  } = {},
) {
  const id = options.id ?? randomUUID();
  const body = JSON.stringify({
    installation: { id: 401 },
    repository: { id: options.repo ?? 402 },
    sender: { id: options.actor ?? 501, type: options.actorType ?? "User" },
    issue: { number },
    action,
    ...options.extra,
  });
  const response = await api.inject({
    method: "POST",
    url: "/webhooks/github",
    payload: body,
    headers: {
      "content-type": "application/json",
      "x-github-event": type,
      "x-github-delivery": id,
      "x-hub-signature-256":
        "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
    },
  });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().status, options.expected ?? "accepted");
  return id;
}

/** Reads durable run and acknowledgment state. */
async function work(number: number) {
  const {
    rows: [row],
  } = await pool.query<{
    run_id: string;
    status: string;
    comment_id: string | null;
    cancellation_reason: string | null;
  }>(
    "SELECT run_id, status, comment_id, cancellation_reason FROM github_issue_work WHERE installation_id=401 AND issue_number=$1",
    [number],
  );
  return row;
}

test("replays duplicates, recovers a lost comment response, and edits the same comment", async () => {
  seed(1);
  const first = await send("issues", "opened", 1);
  await send("issues", "opened", 1, { id: first, expected: "duplicate" });
  const duplicate = await send("issues", "opened", 1);
  loseCreateResponse = true;
  await assert.rejects(processDelivery(pool, github, first), /lost response/);
  loseCreateResponse = false;
  const intent = await work(1);
  assert.equal(intent?.comment_id, null);
  assert.equal(intent?.status, "pending");
  await Promise.all([
    processDelivery(pool, github, first),
    processDelivery(pool, github, duplicate),
  ]);
  const recovered = await work(1);
  assert.equal(recovered?.run_id, intent?.run_id);
  assert.equal(recovered?.comment_id, "801");
  assert.equal(writes, 1);
  const comment = comments.get(1)!;
  comments.set(1, {
    ...comment,
    body: comment.body.replace("Work is pending.", "Old status."),
  });
  await processDelivery(pool, github, await send("issues", "opened", 1));
  assert.match(comments.get(1)!.body, /Work is pending/);
  assert.equal(writes, 1);
});

test("never retries an uncertain creation when no bot comment can be found", async () => {
  seed(14);
  const id = await send("issues", "opened", 14);
  const previousWrites = writes;
  failBeforeCreate = true;
  try {
    await assert.rejects(
      processDelivery(pool, github, id),
      /ambiguous failure/,
    );
  } finally {
    failBeforeCreate = false;
  }
  await assert.rejects(processDelivery(pool, github, id), /reconcile manually/);
  assert.equal(writes, previousWrites + 1);
  assert.equal(comments.has(14), false);
});

test("fails closed for outsider, bot, PR, non-command, stale label, and disabled scope", async () => {
  for (const n of [2, 3, 4, 5, 6, 7])
    seed(n, { authorId: n === 2 ? 502 : 501 });
  await processDelivery(
    pool,
    github,
    await send("issues", "opened", 2, { actor: 502 }),
  );
  await processDelivery(
    pool,
    github,
    await send("issues", "opened", 3, { actorType: "Bot" }),
  );
  await processDelivery(
    pool,
    github,
    await send("issue_comment", "created", 4, {
      extra: { comment: { id: 711 }, issue: { number: 4, pull_request: {} } },
    }),
  );
  await processDelivery(
    pool,
    github,
    await send("issue_comment", "created", 5, {
      extra: { comment: { id: 712 } },
    }),
  );
  await processDelivery(
    pool,
    github,
    await send("issues", "labeled", 6, {
      extra: { label: { name: "autopilot" } },
    }),
  );
  await send("issues", "opened", 7, { repo: 404, expected: "out_of_scope" });
  for (const n of [2, 3, 4, 5, 6, 7]) assert.equal(await work(n), undefined);
});

test("accepts maintainer labels and commands on outsider issues", async () => {
  seed(8, { authorId: 502, labels: ["autopilot"] });
  seed(9, { authorId: 502, labels: [] });
  await processDelivery(
    pool,
    github,
    await send("issues", "labeled", 8, {
      extra: { label: { name: "autopilot" } },
    }),
  );
  await processDelivery(
    pool,
    github,
    await send("issue_comment", "created", 9, {
      extra: { comment: { id: 711 } },
    }),
  );
  assert.equal((await work(8))?.comment_id, "808");
  assert.equal((await work(9))?.comment_id, "809");
});

test("close and revocation cancel pending work and fence reordered queued events", async () => {
  seed(10, { open: false });
  await processDelivery(pool, github, await send("issues", "closed", 10));
  await processDelivery(pool, github, await send("issues", "opened", 10));
  assert.equal(await work(10), undefined);

  seed(8, { open: false });
  await processDelivery(pool, github, await send("issues", "closed", 8));
  assert.equal((await work(8))?.cancellation_reason, "issue_closed");

  seed(11);
  const queued = await send("issues", "opened", 11);
  await processDelivery(
    pool,
    github,
    await send("installation_repositories", "removed", 0, {
      extra: { repositories_removed: [{ id: 402 }] },
    }),
  );
  await processDelivery(pool, github, queued);
  assert.equal(await work(11), undefined);
  assert.equal((await work(1))?.cancellation_reason, "scope_revoked");
  await processDelivery(
    pool,
    github,
    await send("installation_repositories", "added", 0, {
      extra: { repositories_added: [{ id: 402 }] },
    }),
  );
  const enabled = await pool.query(
    "SELECT enabled FROM github_repositories WHERE installation_id=401 AND id=402",
  );
  assert.equal(enabled.rows[0].enabled, false);

  seed(12);
  await processDelivery(
    pool,
    github,
    await send("issues", "opened", 12, { repo: 403 }),
  );
  await processDelivery(pool, github, await send("installation", "deleted", 0));
  assert.equal((await work(12))?.cancellation_reason, "scope_revoked");
});

test(
  "the pg-boss worker consumes a signed delivery end to end",
  { timeout: 15_000 },
  async () => {
    await pool.query(
      "UPDATE github_installations SET enabled=true WHERE id=401",
    );
    // Earlier cases exercise the handler directly; remove their queued copies.
    const processed = await boss.findJobs(deliveryQueue);
    await boss.deleteJob(
      deliveryQueue,
      processed.map(({ id }) => id),
    );
    seed(13);
    await send("issues", "opened", 13, { repo: 403 });
    await startInboxWorker(boss, pool, github);
    for (
      let attempts = 0;
      attempts < 100 && !(await work(13))?.comment_id;
      attempts++
    )
      await delay(50);
    assert.equal((await work(13))?.comment_id, "813");
  },
);
