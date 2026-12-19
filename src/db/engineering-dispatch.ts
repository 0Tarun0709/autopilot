/** Fences local engineering dispatch and request reservations in PostgreSQL. */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { lockPending, type RunKey } from "./run-leases.js";
import { inTransaction } from "./run-queue.js";

type Backend = { provider: string; image: string };
type Pin = {
  backend: Backend;
  guidance: { investigate: string; implement: string };
  requestBudget?: number;
};

/** Opts an actionable, frozen run into engineering without enabling publication. */
export function enableEngineering(pool: Pool, key: RunKey, pin: Pin) {
  return inTransaction(pool, async (client) => {
    const pending = await lockPending(client, key);
    if (!pending) return false;
    const result = await client.query(
      `INSERT INTO engineering_dispatch (run_id, backend, image, investigate_guidance, implement_guidance, request_budget)
       SELECT s.run_id,$2,$3,$4,$5,$6 FROM run_snapshots s JOIN run_tasks t USING(run_id)
       WHERE s.run_id=$1 AND s.issue_revision=$7 AND s.deadline>statement_timestamp()
         AND s.offline_budget IS NULL AND t.stage='triage' AND t.attempt=0 AND t.disposition='actionable'
       ON CONFLICT DO NOTHING`,
      [
        key.runId,
        pin.backend.provider,
        pin.backend.image,
        pin.guidance.investigate,
        pin.guidance.implement,
        pin.requestBudget ?? null,
        pending.revision,
      ],
    );
    return result.rowCount === 1;
  });
}

/** Claims a whole fixture attempt, retaining identity and reservations across restarts. */
export function claimEngineering(
  pool: Pool,
  key: RunKey,
  backend: Backend,
  expectedBase?: string,
) {
  return inTransaction(pool, async (client) => {
    const pending = await lockPending(client, key);
    if (!pending) return null;
    await client.query(
      `UPDATE engineering_dispatch d SET lease_token=NULL, lease_until=NULL,
       result=jsonb_build_object('outcome', CASE WHEN s.deadline<=statement_timestamp() THEN 'deadline'
         WHEN d.requests_used>=d.request_budget THEN 'quota_exhausted' ELSE 'lease_exhausted' END)
       FROM run_snapshots s WHERE d.run_id=$1 AND s.run_id=d.run_id AND s.issue_revision=$2
         AND d.result IS NULL AND (d.lease_until IS NULL OR d.lease_until<=statement_timestamp())
         AND (s.deadline<=statement_timestamp() OR d.requests_used>=d.request_budget OR d.execution>=3)`,
      [key.runId, pending.revision],
    );
    const token = randomUUID();
    const {
      rows: [row],
    } = await client.query<{
      execution: number;
      base_sha: string;
      investigate_guidance: string;
      implement_guidance: string;
    }>(
      `UPDATE engineering_dispatch d SET execution=execution+1, lease_token=$2,
         lease_until=least(s.deadline, statement_timestamp()+interval '90 seconds')
       FROM run_snapshots s WHERE d.run_id=$1 AND s.run_id=d.run_id AND s.issue_revision=$5
         AND s.deadline>statement_timestamp() AND d.backend=$3 AND d.image=$4
         AND ($6::text IS NULL OR s.base_sha=$6)
         AND d.result IS NULL AND d.execution<3 AND (d.request_budget IS NULL OR d.requests_used<d.request_budget)
         AND (d.lease_until IS NULL OR d.lease_until<=statement_timestamp())
       RETURNING d.execution,s.base_sha,d.investigate_guidance,d.implement_guidance`,
      [
        key.runId,
        token,
        backend.provider,
        backend.image,
        pending.revision,
        expectedBase ?? null,
      ],
    );
    if (row)
      await client.query(
        `INSERT INTO engineering_attempts (token,run_id,execution) VALUES ($1,$2,$3)`,
        [token, key.runId, row.execution],
      );
    return row
      ? {
          token,
          execution: row.execution,
          base: row.base_sha,
          guidance: {
            investigate: row.investigate_guidance,
            implement: row.implement_guidance,
          },
        }
      : null;
  });
}

/** Records bounded telemetry for a real attempt even after cancellation or lease rotation. */
export async function recordEngineeringStage(
  pool: Pool,
  key: RunKey,
  token: string,
  role: "investigate" | "implement",
  audit: Record<string, unknown>,
) {
  const payload = JSON.stringify(audit);
  if (Buffer.byteLength(payload) > 15000)
    throw new Error("Oversized engineering audit");
  await pool.query(
    `INSERT INTO engineering_stage_audit (token,role,payload)
    SELECT a.token,$4,$5::jsonb FROM engineering_attempts a JOIN github_issue_work w USING (run_id)
    JOIN github_installations i ON i.id=w.installation_id
    WHERE a.token=$1 AND a.run_id=$2 AND i.workspace_id=$3 ON CONFLICT DO NOTHING`,
    [token, key.runId, key.workspaceId, role, payload],
  );
}

/** Applies a mutation only under a live lease for the same pending issue revision. */
async function update(
  pool: Pool,
  key: RunKey,
  token: string,
  mutate: (
    client: PoolClient,
    params: [string, string, string],
  ) => Promise<{ rowCount: number | null }>,
) {
  return inTransaction(pool, async (client) => {
    const pending = await lockPending(client, key);
    if (!pending) return false;
    return (
      (await mutate(client, [key.runId, token, pending.revision])).rowCount ===
      1
    );
  });
}

const live = `FROM run_snapshots s WHERE d.run_id=$1 AND s.run_id=d.run_id
  AND s.issue_revision=$3 AND s.deadline>statement_timestamp()
  AND d.lease_token=$2 AND d.lease_until>statement_timestamp() AND d.result IS NULL`;

/** Heartbeats a still-authorized worker without reviving expired leases or extending the run. */
export function isEngineeringLeaseLive(pool: Pool, key: RunKey, token: string) {
  return update(pool, key, token, (client, params) =>
    client.query(
      `UPDATE engineering_dispatch d SET lease_until=least(s.deadline, statement_timestamp()+interval '90 seconds') ${live}`,
      params,
    ),
  );
}

/** Charges a request before forwarding; a crash does not refund an uncertain call. */
export function reserveEngineeringRequest(
  pool: Pool,
  key: RunKey,
  token: string,
) {
  return update(pool, key, token, (client, params) =>
    client.query(
      `UPDATE engineering_dispatch d SET requests_used=requests_used+1 ${live} AND (d.request_budget IS NULL OR d.requests_used<d.request_budget)`,
      params,
    ),
  );
}

/** Commits bounded application evidence; cannot unlock publication or accept stale results. */
export function completeEngineering(
  pool: Pool,
  key: RunKey,
  token: string,
  result: Record<string, unknown>,
) {
  return update(pool, key, token, (client, params) =>
    client.query(
      `UPDATE engineering_dispatch d SET result=$4::jsonb, lease_token=NULL, lease_until=NULL ${live}`,
      [...params, JSON.stringify(result)],
    ),
  );
}
