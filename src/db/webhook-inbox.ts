/** Records scoped GitHub deliveries and their processing jobs atomically. */
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import type { WebhookEvent } from "../integrations/github/webhook.js";
import { inTransaction, transactionDb } from "./run-queue.js";

export const deliveryQueue = "github-delivery";

/** Accepts lifecycle notices for known installations; issue events require enabled scope. */
export async function acceptDelivery(
  pool: Pool,
  boss: PgBoss,
  deliveryId: string,
  event: WebhookEvent,
) {
  const { installationId, repositoryId, ...metadata } = event;
  return inTransaction(pool, async (client) => {
    const {
      rows: [installation],
    } = await client.query<{ workspace_id: string; enabled: boolean }>(
      "SELECT workspace_id, enabled FROM github_installations WHERE id = $1 FOR SHARE",
      [installationId],
    );
    if (!installation) return "out_of_scope";
    if (repositoryId !== null) {
      if (!installation.enabled) return "out_of_scope";
      const { rowCount } = await client.query(
        "SELECT id FROM github_repositories WHERE installation_id = $1 AND id = $2 AND enabled FOR SHARE",
        [installationId, repositoryId],
      );
      if (rowCount !== 1) return "out_of_scope";
    }
    const { rowCount } = await client.query(
      `INSERT INTO github_deliveries (id, installation_id, workspace_id, repository_id, event)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
      [
        deliveryId,
        installationId,
        installation.workspace_id,
        repositoryId,
        metadata,
      ],
    );
    if (rowCount !== 1) return "duplicate";

    const jobId = await boss.send(
      deliveryQueue,
      { deliveryId },
      {
        db: transactionDb(client),
        retryLimit: 2,
      },
    );
    if (!jobId) throw new Error("Delivery job was not inserted");
    return "accepted";
  });
}

/** Stages a delivery exactly once; staging does not grant eligibility to start a run. */
export async function stageDelivery(
  pool: Pool,
  deliveryId: string,
): Promise<void> {
  await pool.query(
    "UPDATE github_deliveries SET staged_at = now() WHERE id = $1 AND staged_at IS NULL",
    [deliveryId],
  );
}
