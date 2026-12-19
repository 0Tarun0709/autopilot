/** Verifies GitHub's raw request signature and projects supported payloads into inbox records. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const id = z.number().int().positive();
const identity = z.object({ id });
const scope = z.object({
  installation: identity,
  sender: z.object({ id, type: z.string().min(1).max(32) }),
});
const issueScope = scope.extend({
  repository: identity,
  issue: z.object({
    number: id,
    pull_request: z.object({}).optional(),
  }),
});
const issue = issueScope
  .extend({
    action: z.enum(["opened", "labeled", "closed"]),
    label: z.object({ name: z.string().max(100) }).optional(),
  })
  .refine((event) => event.action !== "labeled" || event.label !== undefined);
const comment = issueScope.extend({
  action: z.literal("created"),
  comment: z.object({ id }),
});
const installation = scope.extend({
  action: z.enum(["created", "deleted", "suspend", "unsuspend"]),
});
const repositories = z.discriminatedUnion("action", [
  scope.extend({
    action: z.literal("added"),
    repositories_added: z.array(identity),
  }),
  scope.extend({
    action: z.literal("removed"),
    repositories_removed: z.array(identity),
  }),
]);
const envelope = z.object({ action: z.string().min(1) });

/** Checks a SHA-256 HMAC over the unchanged request bytes. */
export function verifySignature(
  body: Buffer,
  header: unknown,
  secret: string,
): boolean {
  if (typeof header !== "string" || !/^sha256=[a-f0-9]{64}$/.test(header)) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(header.slice(7), "hex"));
}

/** Keeps only identifiers and routing metadata; never retains issue or comment text. */
export function normalizeWebhook(type: string, payload: unknown) {
  if (
    ![
      "issues",
      "issue_comment",
      "installation",
      "installation_repositories",
    ].includes(type)
  ) {
    return null;
  }
  const { action } = envelope.parse(payload);
  if (type === "issues" || type === "issue_comment") {
    if (
      type === "issues"
        ? !["opened", "labeled", "closed"].includes(action)
        : action !== "created"
    ) {
      return null;
    }
    const event =
      type === "issues" ? issue.parse(payload) : comment.parse(payload);
    return {
      type,
      action: event.action,
      installationId: event.installation.id,
      repositoryId: event.repository.id,
      actorId: event.sender.id,
      actorType: event.sender.type,
      issueNumber: event.issue.number,
      pullRequest: event.issue.pull_request !== undefined,
      ...("comment" in event ? { commentId: event.comment.id } : {}),
      ...("label" in event && event.label ? { label: event.label.name } : {}),
    };
  }
  if (type === "installation") {
    if (!["created", "deleted", "suspend", "unsuspend"].includes(action))
      return null;
    const event = installation.parse(payload);
    return {
      type,
      action: event.action,
      installationId: event.installation.id,
      repositoryId: null,
      actorId: event.sender.id,
      actorType: event.sender.type,
    };
  }
  if (action !== "added" && action !== "removed") return null;
  const event = repositories.parse(payload);
  const changed =
    event.action === "added"
      ? event.repositories_added
      : event.repositories_removed;
  return {
    type,
    action: event.action,
    installationId: event.installation.id,
    repositoryId: null,
    actorId: event.sender.id,
    actorType: event.sender.type,
    repositoryIds: changed.map(({ id }) => id),
  };
}

export type WebhookEvent = NonNullable<ReturnType<typeof normalizeWebhook>>;
