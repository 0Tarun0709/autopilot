/** Persists immutable run inputs and fences triage results with PostgreSQL leases. */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { inTransaction } from "./run-queue.js";

export type RunKey = { workspaceId: string; runId: string };
const snapshot = z.strictObject({
  issueRevision: z.string().min(1).max(128),
  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
  policy: z.strictObject({ version: z.string().min(1).max(128) }),
  verification: z.array(z.string().min(1).max(128)).min(1).max(16),
  environment: z.string().min(1).max(128),
});
const dispositions = z.enum([
  "actionable",
  "ignored",
  "needs_information",
  "needs_approval",
]);

/** Locks enabled scope before the issue work row, in the same order as revocation. */
export async function lockPending(client: PoolClient, key: RunKey) {
  const scope = await client.query(
    `SELECT 1 FROM github_issue_work w
       JOIN github_installations i ON i.id = w.installation_id
       JOIN github_repositories r ON r.installation_id = i.id AND r.id = w.repository_id
      WHERE w.run_id = $1 AND i.workspace_id = $2 AND i.enabled AND r.enabled
      FOR SHARE OF i, r`,
    [key.runId, key.workspaceId],
  );
  if (scope.rowCount !== 1) return null;
  const { rows } = await client.query<{ revision: string }>(
    "SELECT revision FROM github_issue_work WHERE run_id = $1 AND status = 'pending' FOR UPDATE",
    [key.runId],
  );
  return rows[0] ?? null;
}

/** Seals validated inputs once and creates the first logical task, without dispatching it. */
export async function freezeRun(
  pool: Pool,
  key: RunKey,
  input: z.input<typeof snapshot>,
) {
  const frozen = snapshot.parse(input);
  return inTransaction(pool, async (client) => {
    const pending = await lockPending(client, key);
    if (pending?.revision !== frozen.issueRevision) return false;
    const result = await client.query(
      `INSERT INTO run_snapshots (run_id, issue_revision, base_sha, policy, verification, environment, deadline)
       VALUES ($1, $2, $3, $4, $5, $6, statement_timestamp() + interval '30 minutes')
       ON CONFLICT DO NOTHING`,
      [
        key.runId,
        frozen.issueRevision,
        frozen.baseSha,
        frozen.policy,
        JSON.stringify(frozen.verification),
        frozen.environment,
      ],
    );
    if (result.rowCount !== 1) return false;
    await client.query(
      "INSERT INTO run_tasks (run_id, stage) VALUES ($1, 'triage')",
      [key.runId],
    );
    return true;
  });
}

/** Claims an unstarted or expired triage task, up to three executions total. */
export async function claimTriage(pool: Pool, key: RunKey) {
  return inTransaction(pool, async (client) => {
    if (!(await lockPending(client, key))) return null;
    const token = randomUUID();
    const { rows } = await client.query<{ execution: number }>(
      `UPDATE run_tasks t SET execution = execution + 1, lease_token = $2,
         lease_until = least(s.deadline, statement_timestamp() + interval '30 seconds')
       FROM run_snapshots s WHERE t.run_id = $1 AND t.stage = 'triage' AND s.run_id = t.run_id
         AND s.offline_budget IS NULL AND s.deadline > statement_timestamp() AND t.disposition IS NULL AND t.execution < 3
         AND (t.lease_until IS NULL OR t.lease_until <= statement_timestamp())
       RETURNING t.execution`,
      [key.runId, token],
    );
    return rows[0] ? { token, execution: rows[0].execution } : null;
  });
}

/** Applies a heartbeat or result only to the current, unexpired lease on pending work. */
async function updateLease(
  pool: Pool,
  key: RunKey,
  token: string,
  disposition: z.infer<typeof dispositions> | null,
) {
  return inTransaction(pool, async (client) => {
    if (!(await lockPending(client, key))) return false;
    const result = await client.query(
      `UPDATE run_tasks t SET disposition = $3::text,
         lease_token = CASE WHEN $3::text IS NULL THEN t.lease_token END,
         lease_until = CASE WHEN $3::text IS NULL THEN least(s.deadline, statement_timestamp() + interval '30 seconds') END
       FROM run_snapshots s WHERE t.run_id = $1 AND t.stage = 'triage' AND s.run_id = t.run_id
         AND s.offline_budget IS NULL AND s.deadline > statement_timestamp() AND t.lease_token = $2 AND t.lease_until > statement_timestamp()`,
      [key.runId, token, disposition],
    );
    return result.rowCount === 1;
  });
}

/** Renews a live triage lease without extending the run deadline. */
export function heartbeatTriage(pool: Pool, key: RunKey, token: string) {
  return updateLease(pool, key, token, null);
}

/** Persists a typed triage result exactly once; no next stage is scheduled yet. */
export function completeTriage(
  pool: Pool,
  key: RunKey,
  token: string,
  disposition: z.infer<typeof dispositions>,
) {
  return updateLease(pool, key, token, dispositions.parse(disposition));
}
