/** Applies live GitHub facts to a durable delivery without running repository code. */
import type { Pool } from "pg";
import {
  cancelIssue,
  enabledScope,
  ensurePending,
  revoke,
} from "../db/issue-work.js";
import { inTransaction } from "../db/run-queue.js";
import { stageDelivery } from "../db/webhook-inbox.js";
import type { GitHubIssues } from "../integrations/github/issues.js";
import type { WebhookEvent } from "../integrations/github/webhook.js";
import { acknowledge } from "./acknowledge.js";

/** Loads the trusted inbox record and marks it staged only after processing succeeds. */
export async function processDelivery(
  pool: Pool,
  github: GitHubIssues,
  deliveryId: string,
) {
  const {
    rows: [row],
  } = await pool.query<{ event: WebhookEvent }>(
    `SELECT event || jsonb_build_object('installationId', installation_id, 'repositoryId', repository_id) AS event
       FROM github_deliveries WHERE id=$1 AND staged_at IS NULL`,
    [deliveryId],
  );
  if (!row) return;
  await applyEvent(pool, github, row.event);
  await stageDelivery(pool, deliveryId);
}

/** Handles deny-only revocation and grants new work only with current maintainer authority. */
async function applyEvent(
  pool: Pool,
  github: GitHubIssues,
  event: WebhookEvent,
) {
  if (
    event.type === "installation" &&
    (event.action === "deleted" || event.action === "suspend")
  ) {
    await inTransaction(pool, (client) =>
      revoke(client, event.installationId, null),
    );
  }
  if (
    event.type === "installation_repositories" &&
    event.action === "removed"
  ) {
    await inTransaction(pool, (client) =>
      revoke(client, event.installationId, event.repositoryIds),
    );
  }
  if (
    event.repositoryId === null ||
    !("issueNumber" in event) ||
    event.pullRequest
  )
    return;
  if (!(await enabledScope(pool, event))) return;
  if (event.action !== "closed" && event.actorType !== "User") return;

  const issue = await github.readIssue(event);
  if (!issue || !issue.open) {
    await cancelIssue(
      pool,
      event,
      issue ? "issue_closed" : "issue_unavailable",
    );
    return;
  }
  if (issue.pullRequest || event.action === "closed") return;
  if (
    event.action === "opened" &&
    (issue.authorId !== event.actorId || !issue.labels.includes("bug"))
  )
    return;
  if (
    event.action === "labeled" &&
    (!("label" in event) ||
      event.label !== "autopilot" ||
      !issue.labels.includes("autopilot"))
  )
    return;
  if (event.type === "issue_comment") {
    const comment =
      "commentId" in event && event.commentId !== undefined
        ? await github.readComment(event, event.commentId)
        : null;
    if (
      !comment ||
      comment.authorId !== event.actorId ||
      comment.body.trim() !== "@autopilot fix"
    )
      return;
  }
  if (!(await github.canMaintain(event, event.actorId))) return;
  if (
    await inTransaction(pool, (client) =>
      ensurePending(client, event, issue.revision),
    )
  ) {
    await acknowledge(pool, github, event);
  }
}
