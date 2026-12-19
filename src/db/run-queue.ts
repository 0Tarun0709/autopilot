/** Persists a run and enqueues its first task in the same PostgreSQL transaction. */
import type { Db, PgBoss } from "pg-boss";
import type { Pool, PoolClient } from "pg";

export const startRunQueue = "start-run";

/** Runs work on a checked-out client and rolls back if the work or commit throws. */
export async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;

  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

/** Routes pg-boss SQL through the caller's checked-out transaction client. */
export function transactionDb(client: PoolClient): Db {
  return { executeSql: (sql, values) => client.query(sql, values) };
}

/** Inserts a run and returns the job ID using the caller's open transaction. */
export async function saveAndEnqueueRun(
  client: PoolClient,
  boss: PgBoss,
  runId: string,
): Promise<string> {
  await client.query("INSERT INTO runs (id) VALUES ($1)", [runId]);

  const jobId = await boss.send(
    startRunQueue,
    { runId },
    { db: transactionDb(client) },
  );
  if (!jobId) {
    throw new Error("Start-run job was not inserted");
  }
  return jobId;
}
