/** Registers the inbox worker; eligibility and dispatch are intentionally not wired yet. */
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import { deliveryQueue, stageDelivery } from "./db/webhook-inbox.js";

/** Consumes identifier-only jobs and stages their durable delivery records. */
export async function startInboxWorker(
  boss: PgBoss,
  pool: Pool,
): Promise<void> {
  await boss.work<{ deliveryId: string }>(deliveryQueue, async (jobs) => {
    for (const { data } of jobs) await stageDelivery(pool, data.deliveryId);
  });
}
