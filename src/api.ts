/** Loopback HTTP ingress for bounded, authenticated GitHub deliveries. */
import Fastify from "fastify";
import { z } from "zod";
import {
  normalizeWebhook,
  verifySignature,
  type WebhookEvent,
} from "./integrations/github/webhook.js";

const headers = z.object({
  "x-github-delivery": z.uuid(),
  "x-github-event": z.string().regex(/^[a-z_]{1,64}$/),
});

/** Builds the webhook HTTP server without connecting to GitHub or PostgreSQL. */
export function buildApi(
  secret: string,
  accept: (
    deliveryId: string,
    event: WebhookEvent,
  ) => Promise<"accepted" | "duplicate" | "out_of_scope">,
) {
  const api = Fastify({ bodyLimit: 1024 * 1024 });
  api.removeAllContentTypeParsers();
  api.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_req, body, done) => done(null, body),
  );
  api.post("/webhooks/github", async (req, reply) => {
    if (
      !Buffer.isBuffer(req.body) ||
      !verifySignature(req.body, req.headers["x-hub-signature-256"], secret)
    ) {
      return reply.code(401).send({ status: "invalid_signature" });
    }
    const parsed = headers.safeParse(req.headers);
    if (!parsed.success)
      return reply.code(400).send({ status: "invalid_headers" });

    let event;
    try {
      event = normalizeWebhook(
        parsed.data["x-github-event"],
        JSON.parse(req.body.toString("utf8")),
      );
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError))
        throw error;
      return reply.code(400).send({ status: "invalid_payload" });
    }
    if (!event) return reply.code(202).send({ status: "ignored" });
    try {
      const status = await accept(parsed.data["x-github-delivery"], event);
      return reply.code(202).send({ status });
    } catch {
      return reply.code(503).send({ status: "inbox_unavailable" });
    }
  });
  return api;
}
