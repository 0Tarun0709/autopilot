/** Runs the local coupon fixture for one explicitly selected database run. */
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { claimOffline, completeOffline } from "../db/offline-workflow.js";
import { couponResult } from "../workflow/coupon-engine.js";

const [workspaceId, runId] = process.argv.slice(2);
const connectionString = process.env.DATABASE_URL;
if (!workspaceId || !runId || !connectionString)
  throw new Error("Expected workspace, run and DATABASE_URL");
const pool = new pg.Pool({ connectionString });
const key = { workspaceId, runId };
try {
  while (true) {
    const work = await claimOffline(pool, key);
    if (work) {
      await completeOffline(
        pool,
        key,
        work.task,
        work.token,
        couponResult(work),
      );
    } else {
      const { rowCount } = await pool.query(
        `SELECT 1 FROM run_outcomes o JOIN github_issue_work w USING (run_id)
          JOIN github_installations i ON i.id=w.installation_id
         WHERE o.run_id=$1 AND i.workspace_id=$2`,
        [runId, workspaceId],
      );
      if (rowCount) break;
      await delay(50);
    }
    if (process.send) {
      // The test supervisor can kill the process at a real committed stage boundary.
      await new Promise<void>((resolve) => {
        process.once("message", () => resolve());
        process.send?.(work?.task ?? null);
      });
    }
  }
} finally {
  await pool.end();
}
