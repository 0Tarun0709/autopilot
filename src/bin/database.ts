/** Starts the PostgreSQL pool and pg-boss connection shared by the process entry points. */
import pg from "pg";
import { PgBoss } from "pg-boss";
import { deliveryQueue } from "../db/webhook-inbox.js";

/** Prepares the inbox queue and returns a shutdown function for both clients. */
export async function openInboxDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new pg.Pool({ connectionString });
  const boss = new PgBoss({ connectionString, schedule: false });
  pool.on("error", () => console.error("PostgreSQL connection error"));
  boss.on("error", () => console.error("pg-boss connection error"));

  /** Closes both clients, even if the queue shutdown fails. */
  async function close() {
    try {
      await boss.stop();
    } finally {
      await pool.end();
    }
  }

  try {
    await boss.start();
    await boss.createQueue(deliveryQueue);
    return { pool, boss, close };
  } catch (error) {
    await close();
    throw error;
  }
}
