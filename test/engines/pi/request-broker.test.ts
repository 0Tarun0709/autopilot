/** Verifies reservation fencing at the loopback model transport boundary. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { startRequestBroker } from "../../../src/engines/pi/request-broker.js";

test("only a reserved request reaches the configured upstream", async () => {
  const seen: unknown[] = [];
  let reservations = 0;
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({
      auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res
      .writeHead(200, { "content-type": "text/event-stream" })
      .end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const address = upstream.address();
  assert.ok(address && typeof address !== "string");
  const broker = await startRequestBroker(
    {
      provider: "test",
      model: "fixture",
      port: address.port,
      apiKey: "synthetic-upstream",
    },
    async () => ++reservations === 1,
    AbortSignal.timeout(5000),
  );
  /** Sends synthetic requests using the broker's expected protocol. */
  function request(key: string, body: object) {
    return fetch(`${broker.url}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
  }
  try {
    const payload = {
      model: "unapproved",
      messages: [{ role: "user", content: "fixture" }],
      max_tokens: 99999,
    };
    assert.equal((await request("wrong", payload)).status, 401);
    assert.equal(reservations, 0);
    const first = await request(broker.key, payload);
    assert.equal(first.status, 200);
    assert.equal(await first.text(), "data: [DONE]\n\n");
    assert.equal((await request(broker.key, payload)).status, 429);
    assert.equal(reservations, 2);
    assert.deepEqual(seen, [
      {
        auth: "Bearer synthetic-upstream",
        body: {
          model: "fixture",
          messages: payload.messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: 512,
          temperature: 0,
        },
      },
    ]);
  } finally {
    broker.close();
    upstream.close();
    upstream.closeAllConnections();
  }
});
