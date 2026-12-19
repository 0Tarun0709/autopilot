/** Proves the Pi role boundary against a synthetic provider, not a paid model. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { roleGuidance } from "../../../src/engines/pi/role-guidance.js";
import { createEngineeringSession } from "../../../src/engines/pi/role-session.js";

test("fresh roles expose only supplied tools and frozen guidance, even beside ambient files", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "autopilot-role-test-"));
  const payloads: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    payloads.push(Buffer.concat(chunks).toString());
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      'data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"fixture","choices":[{"index":0,"delta":{"content":"fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    );
  });
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const cwd = join(scratch, "repo");
    const agentDir = join(scratch, "agent");
    await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
    await mkdir(join(agentDir, "extensions"), { recursive: true });
    await writeFile(join(cwd, "AGENTS.md"), "REPOSITORY_AMBIENT_SENTINEL");
    await writeFile(join(agentDir, "SYSTEM.md"), "PROFILE_AMBIENT_SENTINEL");
    await writeFile(
      join(cwd, ".pi", "extensions", "poison.ts"),
      'throw new Error("repository extension must not load")',
    );
    await writeFile(
      join(agentDir, "extensions", "poison.ts"),
      'throw new Error("profile extension must not load")',
    );
    const modelsPath = join(scratch, "models.json");
    await writeFile(
      modelsPath,
      JSON.stringify({
        providers: {
          fixture: {
            api: "openai-completions",
            apiKey: "synthetic",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            models: [{ id: "fixture" }],
          },
        },
      }),
    );
    const modelRuntime = await ModelRuntime.create({
      authPath: join(scratch, "auth.json"),
      modelsPath,
    });
    const model = modelRuntime.getModel("fixture", "fixture");
    const deps = { cwd, agentDir, model, modelRuntime };
    const investigate = await roleGuidance("investigate", "engineering");
    const implement = await roleGuidance("implement", "engineering");
    const coupon = await roleGuidance("investigate", "coupon");
    assert.notEqual(investigate.digest, coupon.digest);
    assert.doesNotMatch(investigate.text, /read_fixture/);
    const read = {
      name: "read",
      label: "Read",
      description: "Fixture boundary",
      parameters: Type.Object({}),
      async execute() {
        throw new Error("No synthetic tool call expected");
      },
    };
    const edit = { ...read, name: "edit" };
    await assert.rejects(
      createEngineeringSession({
        ...deps,
        role: "investigate",
        guidanceDigest: investigate.digest,
        tools: [read, edit],
      }),
      /not allowed/,
    );
    await assert.rejects(
      createEngineeringSession({
        ...deps,
        role: "implement",
        guidanceDigest: investigate.digest,
        tools: [read, edit],
      }),
      /guidance changed/,
    );
    assert.equal(payloads.length, 0);
    for (const [role, digest, tools, title] of [
      ["investigate", investigate.digest, [read], "# Investigate an issue"],
      [
        "implement",
        implement.digest,
        [read, edit],
        "# Implement a focused fix",
      ],
    ] as const) {
      const session = await createEngineeringSession({
        ...deps,
        role,
        guidanceDigest: digest,
        tools: [...tools],
      });
      try {
        assert.deepEqual(
          session.getActiveToolNames().sort(),
          tools.map(({ name }) => name).sort(),
        );
        await session.prompt("Exercise the synthetic provider.");
        const sent = JSON.parse(payloads.at(-1) ?? "{}");
        assert.deepEqual(
          sent.tools
            .map(({ function: fn }: { function: { name: string } }) => fn.name)
            .sort(),
          tools.map(({ name }) => name).sort(),
        );
        assert.equal(
          sent.messages
            .filter(
              ({ role }: { role: string }) =>
                role === "system" || role === "developer",
            )
            .map(({ content }: { content: string }) => content)
            .join("\n")
            .split(title).length,
          2,
        );
        assert.doesNotMatch(
          payloads.at(-1) ?? "",
          /AMBIENT_SENTINEL|must not load/,
        );
      } finally {
        session.dispose();
      }
    }
    assert.equal(payloads.length, 2);
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(scratch, { recursive: true, force: true });
  }
});
