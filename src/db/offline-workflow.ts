/** Transactional transitions for the fixture-only workflow and its durable task queue. */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { hash, outputs, seal, type Task } from "../workflow/offline-fixture.js";
import { lockPending, type RunKey } from "./run-leases.js";
import { inTransaction } from "./run-queue.js";

type Inputs = {
  base_sha: string;
  verification: string[];
  offline_budget: number;
  expired: boolean;
};
type Context = {
  task: Task;
  token: string;
  base: string;
  checks: string;
  patch?: string;
  tree?: string;
  feedback?: string[];
};

/** Locks the work row before checking outcomes, serializing claims and both gate completions. */
async function active(client: PoolClient, key: RunKey) {
  const pending = await lockPending(client, key);
  if (!pending) return null;
  const {
    rows: [row],
  } = await client.query<Inputs>(
    `SELECT base_sha, verification, offline_budget, deadline <= statement_timestamp() AS expired
       FROM run_snapshots s WHERE run_id=$1 AND offline_budget IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM run_outcomes o WHERE o.run_id=s.run_id)`,
    [key.runId],
  );
  return row ?? null;
}

type Outcome =
  | "recorded"
  | "ignored"
  | "needs_information"
  | "needs_approval"
  | "deadline"
  | "lease_exhausted"
  | "candidate_exhausted"
  | "budget_exhausted"
  | "repeated_candidate";

/** Persists the first terminal outcome and leaves evidence available. */
async function stop(client: PoolClient, runId: string, reason: Outcome) {
  await client.query(
    "INSERT INTO run_outcomes VALUES ($1,$2) ON CONFLICT DO NOTHING",
    [runId, reason],
  );
}

/** Opts a fresh, separately frozen run into fixture execution only. */
export async function enableOffline(pool: Pool, key: RunKey, budget = 40) {
  return inTransaction(pool, async (client) => {
    if (!(await lockPending(client, key))) return false;
    const result = await client.query(
      `UPDATE run_snapshots s SET offline_budget=$2 WHERE run_id=$1
      AND offline_budget IS NULL AND EXISTS (SELECT 1 FROM run_tasks t WHERE t.run_id=s.run_id AND stage='triage' AND execution=0)`,
      [key.runId, budget],
    );
    return result.rowCount === 1;
  });
}

/** Loads a previously committed stage output for this run only. */
async function artifact(
  client: PoolClient,
  runId: string,
  stage: Task["stage"],
  attempt: number,
): Promise<unknown> {
  const {
    rows: [row],
  } = await client.query(
    "SELECT payload FROM run_artifacts WHERE run_id=$1 AND stage=$2 AND attempt=$3",
    [runId, stage, attempt],
  );
  return row?.payload;
}

/** Claims one durable task, recovering expired leases within the run budget. */
export async function claimOffline(
  pool: Pool,
  key: RunKey,
): Promise<Context | null> {
  return inTransaction(pool, async (client) => {
    const run = await active(client, key);
    if (!run) {
      await client.query(
        `INSERT INTO run_outcomes (run_id,reason)
        SELECT s.run_id,'canceled' FROM run_snapshots s JOIN github_issue_work w USING(run_id)
        JOIN github_installations i ON i.id=w.installation_id
        WHERE s.run_id=$1 AND i.workspace_id=$2 AND s.offline_budget IS NOT NULL AND w.status='canceled' ON CONFLICT DO NOTHING`,
        [key.runId, key.workspaceId],
      );
      return null;
    }
    if (run.expired) {
      await stop(client, key.runId, "deadline");
      return null;
    }
    const {
      rows: [task],
    } = await client.query<Task & { execution: number }>(
      `SELECT stage, attempt, execution FROM run_tasks WHERE run_id=$1 AND disposition IS NULL
       AND NOT EXISTS (SELECT 1 FROM run_artifacts a WHERE (a.run_id,a.stage,a.attempt)=(run_tasks.run_id,run_tasks.stage,run_tasks.attempt))
       AND (lease_until IS NULL OR lease_until <= statement_timestamp()) ORDER BY stage, attempt LIMIT 1`,
      [key.runId],
    );
    if (!task) return null;
    // Serialize claims across runs in the same repository, while allowing both gates for one run.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('offline-repo:' || w.installation_id || ':' || w.repository_id, 0))
         FROM github_issue_work w WHERE w.run_id=$1`,
      [key.runId],
    );
    const competing = await client.query(
      `SELECT 1 FROM github_issue_work current_work
         JOIN github_issue_work w USING (installation_id,repository_id)
         JOIN run_snapshots s ON s.run_id=w.run_id
         JOIN run_tasks t ON t.run_id=w.run_id
        WHERE current_work.run_id=$1 AND w.run_id<>$1 AND w.status='pending'
          AND s.offline_budget IS NOT NULL AND s.deadline>statement_timestamp()
          AND t.lease_until>statement_timestamp()
          AND NOT EXISTS (SELECT 1 FROM run_outcomes o WHERE o.run_id=w.run_id) LIMIT 1`,
      [key.runId],
    );
    if (competing.rowCount) return null;
    if (task.execution >= 3 || run.offline_budget === 0) {
      await stop(
        client,
        key.runId,
        task.execution >= 3 ? "lease_exhausted" : "budget_exhausted",
      );
      return null;
    }
    const token = randomUUID();
    const claimed = await client.query(
      `UPDATE run_tasks t SET execution=execution+1,lease_token=$4,
      lease_until=least(s.deadline,statement_timestamp()+interval '30 seconds')
      FROM run_snapshots s WHERE t.run_id=$1 AND t.stage=$2 AND t.attempt=$3
        AND s.run_id=t.run_id AND s.deadline>statement_timestamp()`,
      [key.runId, task.stage, task.attempt, token],
    );
    if (!claimed.rowCount) {
      await stop(client, key.runId, "deadline");
      return null;
    }
    await client.query(
      "UPDATE run_snapshots SET offline_budget=offline_budget-1 WHERE run_id=$1",
      [key.runId],
    );
    const ctx: Context = {
      task: { stage: task.stage, attempt: task.attempt },
      token,
      base: run.base_sha,
      checks: hash(JSON.stringify(run.verification)),
    };
    if (task.stage === "validate")
      ctx.patch = outputs.implement.parse(
        await artifact(client, key.runId, "implement", task.attempt),
      ).patch;
    if (["review", "verify", "publish"].includes(task.stage))
      ctx.tree = outputs.validate.parse(
        await artifact(client, key.runId, "validate", task.attempt),
      ).tree;
    if (task.stage === "implement" && task.attempt > 1) {
      const review = outputs.review.parse(
        await artifact(client, key.runId, "review", task.attempt - 1),
      );
      const verify = outputs.verify.parse(
        await artifact(client, key.runId, "verify", task.attempt - 1),
      );
      ctx.feedback = [
        ...(review.blocker ? [review.blocker] : []),
        ...(!verify.passed ? ["Coupon regression failed"] : []),
      ];
    }
    return ctx;
  });
}

/** Renews only a current fixture lease without extending the run deadline. */
export async function heartbeatOffline(
  pool: Pool,
  key: RunKey,
  task: Task,
  token: string,
) {
  return inTransaction(pool, async (client) => {
    if (!(await active(client, key))) return false;
    const result = await client.query(
      `UPDATE run_tasks t SET lease_until=least(s.deadline,statement_timestamp()+interval '30 seconds')
      FROM run_snapshots s WHERE t.run_id=$1 AND t.stage=$2 AND t.attempt=$3 AND t.lease_token=$4
      AND s.run_id=t.run_id AND s.deadline>statement_timestamp() AND t.lease_until>statement_timestamp()`,
      [key.runId, task.stage, task.attempt, token],
    );
    return result.rowCount === 1;
  });
}

/** Inserts the next logical task in the same transaction as the accepted result. */
async function schedule(
  client: PoolClient,
  runId: string,
  stage: Task["stage"],
  attempt: number,
) {
  await client.query(
    "INSERT INTO run_tasks (run_id,stage,attempt) VALUES ($1,$2,$3)",
    [runId, stage, attempt],
  );
}

/** Fences completions, binds evidence to the sealed candidate, and advances once. */
export async function completeOffline(
  pool: Pool,
  key: RunKey,
  task: Task,
  token: string,
  input: unknown,
) {
  const parsed = outputs[task.stage].safeParse(input);
  if (!parsed.success) return false;
  return inTransaction(pool, async (client) => {
    const run = await active(client, key);
    if (!run || run.expired) return false;
    const { runId } = key;
    const { stage, attempt } = task;
    const data = parsed.data;
    if ("base" in data) {
      const candidate = outputs.validate.safeParse(
        await artifact(client, runId, "validate", attempt),
      );
      if (
        !candidate.success ||
        data.base !== run.base_sha ||
        data.checks !== hash(JSON.stringify(run.verification)) ||
        data.tree !== candidate.data.tree
      )
        return false;
    }
    if (stage === "validate") {
      const claimed = outputs.validate.parse(data);
      const { patch } = outputs.implement.parse(
        await artifact(client, runId, "implement", attempt),
      );
      const expected = seal(run.base_sha, patch);
      if (
        claimed.tree !== expected.tree ||
        claimed.patchDigest !== expected.patchDigest
      )
        return false;
    }
    const result = await client.query(
      `UPDATE run_tasks t SET lease_token=NULL,lease_until=NULL
      FROM run_snapshots s WHERE t.run_id=$1 AND t.stage=$2 AND t.attempt=$3 AND t.lease_token=$4
      AND s.run_id=t.run_id AND s.deadline>statement_timestamp() AND t.lease_until>statement_timestamp()`,
      [runId, stage, attempt, token],
    );
    if (result.rowCount !== 1) return false;
    const json = JSON.stringify(data);
    await client.query(
      "INSERT INTO run_artifacts (run_id,stage,attempt,payload,digest) VALUES ($1,$2,$3,$4,$5)",
      [runId, stage, attempt, json, hash(json)],
    );
    if (stage === "triage") {
      const { disposition } = outputs.triage.parse(data);
      if (disposition === "actionable")
        await schedule(client, runId, "investigate", 0);
      else await stop(client, runId, disposition);
    } else if (stage === "investigate")
      await schedule(client, runId, "implement", 1);
    else if (stage === "implement")
      await schedule(client, runId, "validate", attempt);
    else if (stage === "validate") {
      const candidate = outputs.validate.parse(data);
      const inserted = await client.query(
        "INSERT INTO run_candidates VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (run_id,patch_digest) DO NOTHING",
        [
          runId,
          attempt,
          attempt === 1 ? null : attempt - 1,
          run.base_sha,
          candidate.patchDigest,
          candidate.tree,
        ],
      );
      if (!inserted.rowCount) await stop(client, runId, "repeated_candidate");
      else {
        await schedule(client, runId, "review", attempt);
        await schedule(client, runId, "verify", attempt);
      }
    } else if (stage === "review" || stage === "verify") {
      const review = outputs.review.safeParse(
        await artifact(client, runId, "review", attempt),
      );
      const verify = outputs.verify.safeParse(
        await artifact(client, runId, "verify", attempt),
      );
      if (review.success && verify.success) {
        if (review.data.blocker === null && verify.data.passed)
          await schedule(client, runId, "publish", attempt);
        else if (attempt < 3)
          await schedule(client, runId, "implement", attempt + 1);
        else await stop(client, runId, "candidate_exhausted");
      }
    } else {
      await client.query("INSERT INTO recorded_drafts VALUES ($1,$2,$3)", [
        runId,
        attempt,
        outputs.publish.parse(data).tree,
      ]);
      await stop(client, runId, "recorded");
    }
    return true;
  });
}
