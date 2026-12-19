/** Fences local engineering dispatch and request reservations in PostgreSQL. */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { lockPending, type RunKey } from "./run-leases.js";
import { inTransaction } from "./run-queue.js";

type Backend = { provider: string; image: string };
type Pin = {
  backend: Backend;
  guidance: { investigate: string; implement: string };
  requestBudget: number;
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
        pin.requestBudget,
        pending.revision,
      ],
    );
    return result.rowCount === 1;
  });
}

/** Claims a whole fixture attempt, retaining identity and reservations across restarts. */
export function claimEngineering(pool: Pool, key: RunKey, backend: Backend) {
  return inTransaction(pool, async (client) => {
    const pending = await lockPending(client, key);
    if (!pending) return null;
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
         AND d.result IS NULL AND d.execution<3 AND d.requests_used<d.request_budget
         AND (d.lease_until IS NULL OR d.lease_until<=statement_timestamp())
       RETURNING d.execution,s.base_sha,d.investigate_guidance,d.implement_guidance`,
      [key.runId, token, backend.provider, backend.image, pending.revision],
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

/** Charges a request before forwarding; a crash does not refund an uncertain call. */
export function reserveEngineeringRequest(
  pool: Pool,
  key: RunKey,
  token: string,
) {
  return update(pool, key, token, (client, params) =>
    client.query(
      `UPDATE engineering_dispatch d SET requests_used=requests_used+1 ${live} AND d.requests_used<d.request_budget`,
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
