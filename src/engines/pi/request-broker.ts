/** Gates each local Pi model request on an application-owned reservation. */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";

/** Operator-supplied loopback endpoint and model settings. */
export const localModelSettings = z.strictObject({
  provider: z.string().regex(/^[a-z0-9-]{1,48}$/),
  model: z
    .string()
    .regex(/^[\w.:/-]{1,128}$/)
    .refine((id) => !id.endsWith(":cloud")),
  port: z.number().int().min(1).max(65535),
  apiKey: z.string().optional(),
});

/** Exposes a private per-attempt endpoint, never redirecting or forwarding the broker key. */
export async function startRequestBroker(
  config: z.input<typeof localModelSettings>,
  reserve: () => Promise<boolean>,
  signal: AbortSignal,
) {
  const { model, port, apiKey } = localModelSettings.parse(config);
  signal.throwIfAborted();
  const key = randomUUID();
  const stopped = new AbortController();
  const stop = AbortSignal.any([signal, stopped.signal]);
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions")
      return void response.writeHead(404).end();
    if (request.headers.authorization !== `Bearer ${key}`)
      return void response.writeHead(401).end();
    try {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 131072) throw new Error("Model request too large");
        chunks.push(chunk);
      }
      const payload = z
        .looseObject({ messages: z.array(z.unknown()).min(1) })
        .parse(JSON.parse(Buffer.concat(chunks).toString()));
      stop.throwIfAborted();
      if (!(await reserve())) return void response.writeHead(429).end();
      stop.throwIfAborted();
      const upstream = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            model,
            messages: payload.messages,
            tools: payload.tools,
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: 512,
            temperature: 0,
          }),
          redirect: "error",
          signal: stop,
        },
      );
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        return void response.writeHead(503).end();
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      let received = 0;
      await pipeline(
        Readable.fromWeb(upstream.body),
        async function* (chunks) {
          for await (const chunk of chunks) {
            received += Buffer.byteLength(chunk);
            if (received > 262144) throw new Error("Model response too large");
            yield chunk;
          }
        },
        response,
        { signal: stop },
      );
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(503).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Broker failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    key,
    /** Stops active upstream requests and closes broker sockets. */
    close() {
      stopped.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}
