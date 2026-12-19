/** Runs the GitHub webhook ingress on loopback. */
import { buildApi } from "../api.js";
import { acceptDelivery } from "../db/webhook-inbox.js";
import { openInboxDatabase } from "./database.js";

const secret = process.env.GITHUB_WEBHOOK_SECRET;
if (!secret) throw new Error("GITHUB_WEBHOOK_SECRET is required");

const { pool, boss, close } = await openInboxDatabase();
const api = buildApi(secret, (id, event) =>
  acceptDelivery(pool, boss, id, event),
);

/** Stops accepting HTTP requests before closing the inbox database. */
async function stop() {
  try {
    await api.close();
  } finally {
    await close();
  }
}

try {
  await api.listen({ host: "127.0.0.1", port: 3000 });
} catch (error) {
  await stop();
  throw error;
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
