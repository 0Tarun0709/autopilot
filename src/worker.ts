/** Registers the inbox worker with a scoped GitHub adapter. */
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import { deliveryQueue } from "./db/webhook-inbox.js";
import type { GitHubIssues } from "./integrations/github/issues.js";
import { processDelivery } from "./workflow/process-delivery.js";

/** Processes identifier-only jobs from the durable inbox. */
export async function startInboxWorker(
  boss: PgBoss,
  pool: Pool,
  github: GitHubIssues,
): Promise<void> {
  await boss.work<{ deliveryId: string }>(deliveryQueue, async (jobs) => {
    for (const { data } of jobs)
      await processDelivery(pool, github, data.deliveryId);
  });
}
