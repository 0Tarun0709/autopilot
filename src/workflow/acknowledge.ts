/** Reconciles a single bot-owned issue acknowledgment without blindly retrying creation. */
import type { Pool } from "pg";
import { cancelIssue, enabledScope, issueKey } from "../db/issue-work.js";
import type {
  GitHubIssues,
  IssueScope,
} from "../integrations/github/issues.js";

/** Recovers or creates a status comment, fencing concurrent and uncertain creates. */
export async function acknowledge(
  pool: Pool,
  github: GitHubIssues,
  scope: IssueScope,
) {
  const key = issueKey(scope);
  const marker = `<!-- autopilot:status:${scope.repositoryId}:${scope.issueNumber} -->`;
  const body = `${marker}\nAutopilot accepted this issue. Work is pending.`;
  if (!(await enabledScope(pool, scope))) return;
  const issue = await github.readIssue(scope);
  if (!issue?.open) {
    await cancelIssue(
      pool,
      scope,
      issue ? "issue_closed" : "issue_unavailable",
    );
    return;
  }
  const existing = await github.findStatus(scope, marker);
  if (!(await enabledScope(pool, scope))) return;
  const {
    rows: [intent],
  } = await pool.query<{ create_started: boolean; comment_id: string | null }>(
    "SELECT create_started, comment_id FROM github_issue_work WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3 AND status='pending'",
    key,
  );
  if (!intent) return;
  if (
    existing &&
    intent.comment_id !== null &&
    String(existing.id) !== intent.comment_id
  ) {
    throw new Error("Acknowledgment identity changed; reconcile manually");
  }
  let id = existing?.id;
  if (existing && existing.body !== body) {
    await github.updateStatus(scope, existing.id, body);
  }
  if (id === undefined) {
    if (intent.create_started || intent.comment_id !== null) {
      throw new Error(
        "Acknowledgment creation is uncertain; reconcile manually if it remains missing",
      );
    }
    const claimed = await pool.query(
      "UPDATE github_issue_work SET create_started=true WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3 AND status='pending' AND NOT create_started AND comment_id IS NULL",
      key,
    );
    if (claimed.rowCount !== 1) return;
    id = await github.createStatus(scope, body);
  }
  await pool.query(
    "UPDATE github_issue_work SET comment_id=$4 WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3 AND (comment_id IS NULL OR comment_id=$4)",
    [...key, id],
  );
}
