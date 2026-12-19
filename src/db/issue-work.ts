/** PostgreSQL operations for scoped pending runs, cancellation, and comment intents. */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type {
  IssueScope,
  RepositoryScope,
} from "../integrations/github/issues.js";

/** Provides stable SQL parameter order for an issue key. */
export function issueKey(scope: IssueScope) {
  return [scope.installationId, scope.repositoryId, scope.issueNumber];
}

/** Reads enabled scope and optionally locks the scope rows until transaction end. */
export async function enabledScope(
  client: Pool | PoolClient,
  scope: RepositoryScope,
  lock = false,
) {
  const result = await client.query(
    `SELECT r.id FROM github_installations i JOIN github_repositories r
        ON r.installation_id = i.id
      WHERE i.id = $1 AND r.id = $2 AND i.enabled AND r.enabled${lock ? " FOR SHARE OF i, r" : ""}`,
    [scope.installationId, scope.repositoryId],
  );
  return result.rowCount === 1;
}

/** Creates at most one pending run per issue for M1; canceled work never revives. */
export async function ensurePending(
  client: PoolClient,
  scope: IssueScope,
  revision: string,
) {
  if (!(await enabledScope(client, scope, true))) return false;
  const key = issueKey(scope);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `github-issue:${key.join(":")}`,
  ]);
  const {
    rows: [existing],
  } = await client.query<{ status: string }>(
    "SELECT status FROM github_issue_work WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3",
    key,
  );
  if (existing) return existing.status === "pending";
  const runId = randomUUID();
  await client.query("INSERT INTO runs (id) VALUES ($1)", [runId]);
  await client.query(
    "INSERT INTO github_issue_work (installation_id,repository_id,issue_number,run_id,revision) VALUES ($1,$2,$3,$4,$5)",
    [...key, runId, revision],
  );
  return true;
}

/** Cancels work and stores a terminal reason without removing its acknowledgment history. */
export async function cancelIssue(
  pool: Pool,
  scope: IssueScope,
  reason: string,
) {
  await pool.query(
    "UPDATE github_issue_work SET status='canceled', cancellation_reason=$4 WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3 AND status='pending'",
    [...issueKey(scope), reason],
  );
}

/** Disables scope and cancels affected pending work in the same transaction. */
export async function revoke(
  client: PoolClient,
  installationId: number,
  repositories: number[] | null,
) {
  if (repositories === null) {
    await client.query(
      "UPDATE github_installations SET enabled=false WHERE id=$1",
      [installationId],
    );
  } else {
    await client.query(
      "UPDATE github_repositories SET enabled=false WHERE installation_id=$1 AND id=ANY($2::bigint[])",
      [installationId, repositories],
    );
  }
  await client.query(
    "UPDATE github_issue_work SET status='canceled', cancellation_reason='scope_revoked' WHERE installation_id=$1 AND ($2::bigint[] IS NULL OR repository_id=ANY($2::bigint[])) AND status='pending'",
    [installationId, repositories],
  );
}
