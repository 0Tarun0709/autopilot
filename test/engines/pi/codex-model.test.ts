/** Tests Codex OAuth and request fencing without contacting OpenAI. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { Type } from "typebox";
import {
  codexFetch,
  configuredCodexModel,
  openCodexModel,
} from "../../../src/engines/pi/codex-model.js";
import { createIsolatedSession } from "../../../src/engines/pi/role-session.js";

const endpoint = "https://chatgpt.com/backend-api/codex/responses";

test("requires explicit included-usage opt-in", () => {
  assert.throws(() => configuredCodexModel({ AUTOPILOT_CODEX_MODEL: "test" }));
});

test("native Pi Codex transport reserves before forwarding and never retries a failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "autopilot-codex-test-"));
  try {
    const authPath = join(dir, "auth.json");
    const modelId = "gpt-6.2-sol";
    const signal = AbortSignal.timeout(5000);
    const config = { authPath, model: modelId, includedUsage: "1" } as const;
    await writeFile(authPath, "{}", { mode: 0o600 });
    await assert.rejects(openCodexModel(config, signal), /Sign in/);
    const claims = Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "test-account" },
      }),
    ).toString("base64url");
    const access = `header.${claims}.signature`;
    await writeFile(
      authPath,
      JSON.stringify({
        "openai-codex": {
          type: "oauth",
          access,
          refresh: "synthetic",
          expires: Date.now() + 86400000,
        },
      }),
    );
    const { runtime, model } = await openCodexModel(config, signal);
    let reservations = 0;
    const forwarded: (RequestInit | undefined)[] = [];
    const fetch = codexFetch(
      async () => ++reservations === 1,
      signal,
      async (_url, init) => {
        forwarded.push(init);
        return new Response("synthetic unavailable", { status: 503 });
      },
    );
    await assert.rejects(
      fetch("https://example.com", { method: "POST" }),
      /destination/,
    );
    assert.equal(reservations, 0);
    for (let i = 1; i <= 2; i++) {
      const session = await createIsolatedSession({
        cwd: dir,
        agentDir: dir,
        modelRuntime: runtime,
        model,
        codexFetch: fetch,
        guidance: "Test",
        tools: [
          {
            name: "read",
            label: "Read",
            description: "Test tool",
            parameters: Type.Object({}),
            async execute() {
              throw new Error("Not used");
            },
          },
        ],
      });
      try {
        await session.prompt("Offline transport test");
        assert.equal(reservations, i);
        assert.equal(forwarded.length, 1);
      } finally {
        session.dispose();
      }
    }
    const request = forwarded[0];
    assert.equal(request?.redirect, "error");
    const headers = new Headers(request?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${access}`);
    const bytes = Buffer.from(await new Response(request?.body).arrayBuffer());
    const body: unknown = JSON.parse(
      (headers.get("content-encoding") === "zstd"
        ? zstdDecompressSync(bytes)
        : bytes
      ).toString(),
    );
    assert.ok(body && typeof body === "object" && "model" in body);
    assert.equal(body.model, modelId);
    await assert.rejects(
      fetch(endpoint, { method: "POST", signal: AbortSignal.abort() }),
      { name: "AbortError" },
    );
    assert.equal(reservations, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
