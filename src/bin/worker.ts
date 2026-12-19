/** Runs the PostgreSQL inbox worker as a separate process. */
import { createGitHubIssues } from "../integrations/github/app.js";
import { startInboxWorker } from "../worker.js";
import { openInboxDatabase } from "./database.js";

const { GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_BOT_USER_ID } =
  process.env;
const botId = Number(GITHUB_BOT_USER_ID);
if (
  !GITHUB_APP_ID ||
  !GITHUB_APP_PRIVATE_KEY ||
  !Number.isSafeInteger(botId) ||
  botId <= 0
) {
  throw new Error(
    "GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_BOT_USER_ID are required",
  );
}

const github = createGitHubIssues(GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, botId);
const { pool, boss, close } = await openInboxDatabase();

try {
  await startInboxWorker(boss, pool, github);
} catch (error) {
  await close();
  throw error;
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
