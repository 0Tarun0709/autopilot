/** Runs the PostgreSQL inbox worker as a separate process. */
import { startInboxWorker } from "../worker.js";
import { openInboxDatabase } from "./database.js";

const { pool, boss, close } = await openInboxDatabase();

try {
  await startInboxWorker(boss, pool);
} catch (error) {
  await close();
  throw error;
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
