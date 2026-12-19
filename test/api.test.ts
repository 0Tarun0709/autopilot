/** Exercises raw signature verification, normalization, and HTTP rejection offline. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { buildApi } from "../src/api.js";
import type { WebhookEvent } from "../src/integrations/github/webhook.js";

const secret = "synthetic-local-secret";
const accepted: WebhookEvent[] = [];
const api = buildApi(secret, async (_id, event) => {
  accepted.push(event);
  return "accepted";
});
after(() => api.close());

const scope = { installation: { id: 1 }, sender: { id: 2, type: "User" } };
const payload = {
  ...scope,
  action: "opened",
  repository: { id: 3 },
  issue: { number: 4, body: "not stored" },
};

/** Sends the supplied bytes with a signature over the selected bytes. */
function send(
  type: string,
  raw: string,
  signed = raw,
  deliveryId: string = randomUUID(),
) {
  return api.inject({
    method: "POST",
    url: "/webhooks/github",
    payload: raw,
    headers: {
      "content-type": "application/json",
      "x-github-event": type,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256":
        "sha256=" + createHmac("sha256", secret).update(signed).digest("hex"),
    },
  });
}

test("accepts a signature over the exact raw bytes and keeps only routing metadata", async () => {
  const raw = JSON.stringify(payload, null, 2);
  assert.equal((await send("issues", raw)).statusCode, 202);
  assert.deepEqual(accepted.at(-1), {
    type: "issues",
    action: "opened",
    installationId: 1,
    actorId: 2,
    actorType: "User",
    repositoryId: 3,
    issueNumber: 4,
    pullRequest: false,
  });
});

test("normalizes comments, installation state, and repository removal", async () => {
  const fixtures = [
    [
      "issue_comment",
      {
        ...payload,
        action: "created",
        issue: { number: 4, pull_request: {} },
        comment: { id: 8, body: "not stored" },
      },
      { commentId: 8, pullRequest: true },
    ],
    [
      "installation",
      { ...scope, action: "suspend" },
      { action: "suspend", repositoryId: null },
    ],
    [
      "installation_repositories",
      { ...scope, action: "removed", repositories_removed: [{ id: 3 }] },
      { repositoryIds: [3], repositoryId: null },
    ],
  ] as const;
  for (const [type, body, expected] of fixtures) {
    assert.equal((await send(type, JSON.stringify(body))).statusCode, 202);
    assert.partialDeepStrictEqual(accepted.at(-1), { type, ...expected });
    assert.doesNotMatch(JSON.stringify(accepted.at(-1)), /not stored/);
  }
});

test("rejects bad signatures, headers, malformed payloads, and oversize bodies", async () => {
  const count = accepted.length;
  const raw = JSON.stringify(payload);
  assert.equal((await send("issues", raw, raw + " ")).statusCode, 401);
  assert.equal((await send("issues", raw, raw, "invalid")).statusCode, 400);
  assert.equal((await send("issues", "{")).statusCode, 400);
  assert.equal(
    (
      await send(
        "issues",
        JSON.stringify({ ...payload, installation: { id: -1 } }),
      )
    ).statusCode,
    400,
  );
  assert.equal(
    (await send("issues", " ".repeat(1024 * 1024 + 1))).statusCode,
    413,
  );
  assert.equal(
    (await send("issues", JSON.stringify({ action: "edited" }))).json().status,
    "ignored",
  );
  assert.equal(accepted.length, count);
});
