/** Exercises two fresh general Pi sessions with fake inference and real Docker. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { engineerFixture } from "../../src/engines/pi/fixture-engineering.js";
import { roleGuidance } from "../../src/engines/pi/role-guidance.js";
import { verifyCandidate } from "../../src/sandbox/candidate.js";
import { prepareFixtureBackend } from "../../src/sandbox/provider.js";

/** Builds one synthetic streaming tool call. */
function call(name: string, args: object, id: string) {
  return {
    delta: {
      tool_calls: [
        {
          index: 0,
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    finish_reason: "tool_calls",
  };
}

/** Builds one synthetic final response. */
function answer(value: object) {
  return { delta: { content: JSON.stringify(value) }, finish_reason: "stop" };
}

test("validates task evidence before a fresh implementer seals the locale fix", async () => {
  const root = await mkdtemp(join(tmpdir(), "autopilot-engineering-"));
  const requests: string[] = [];
  const report = {
    expected: "fr",
    observed: "en",
    evidenceIds: ["e1"],
    hypotheses: [],
    unknowns: [],
  };
  const replies = [
    answer({ ...report, evidenceIds: ["e8"] }),
    call("run_reproduction", { recipe: "refresh" }, "call_repro"),
    answer(report),
    call("read", { path: "src/locale.sh" }, "call_read"),
    call(
      "edit",
      { path: "src/locale.sh", before: "echo en", after: 'echo "$1"' },
      "call_edit",
    ),
    answer({ changed: "Preserves the selected locale", limitations: [] }),
  ];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const choice = replies[requests.length];
    requests.push(Buffer.concat(chunks).toString());
    if (!choice) {
      res.writeHead(500).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, ...choice }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\ndata: [DONE]\n\n`,
    );
  });
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const cwd = join(root, "repo");
    const agentDir = join(root, "agent");
    await mkdir(join(cwd, "src"), { recursive: true });
    await mkdir(agentDir);
    /** Executes Git setup in the synthetic repository. */
    function git(...args: string[]) {
      return execFileSync(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { cwd, encoding: "utf8" },
      ).trim();
    }
    const path = join(cwd, "src/locale.sh");
    await writeFile(path, "echo en\n");
    git("init", "-q");
    git("add", "src");
    git("commit", "-qm", "locale fixture");
    const commit = git("rev-parse", "HEAD");
    await writeFile(path, "echo dirty\n");
    const modelsPath = join(agentDir, "models.json");
    await writeFile(
      modelsPath,
      JSON.stringify({
        providers: {
          fixture: {
            api: "openai-completions",
            apiKey: "synthetic",
            baseUrl: `http://127.0.0.1:${addr.port}/v1`,
            models: [{ id: "fixture" }],
          },
        },
      }),
    );
    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath,
    });
    const options = {
      fixture: {
        cwd,
        commit,
        issue: "Refreshing a session resets the selected locale.",
        allowedPaths: ["src/locale.sh"],
        recipes: { refresh: "sh src/locale.sh fr" },
      },
      session: {
        agentDir,
        modelRuntime,
        model: modelRuntime.getModel("fixture", "fixture"),
      },
      backend: await prepareFixtureBackend("docker"),
      guidance: {
        investigate: (await roleGuidance("investigate", "engineering")).digest,
        implement: (await roleGuidance("implement", "engineering")).digest,
      },
      signal: AbortSignal.timeout(30_000),
    };
    assert.ok(options.session.model);
    await assert.rejects(
      engineerFixture({
        ...options,
        session: {
          ...options.session,
          model: {
            ...options.session.model,
            baseUrl: "https://fixture.invalid/v1",
          },
        },
      }),
      /requires a loopback model endpoint/,
    );
    assert.equal(requests.length, 0);
    await assert.rejects(
      engineerFixture(options),
      /invalid or missing task evidence/,
    );
    assert.equal(requests.length, 1);
    const result = await engineerFixture(options);
    assert.equal(result.evidence[0]?.output, "en\n");
    assert.ok(
      result.usage.investigate.input > 0 && result.usage.implement.output > 0,
    );
    assert.equal(requests.length, replies.length);
    assert.doesNotMatch(requests[3], /call_repro/);
    assert.match(requests[3], /Validated investigation data/);
    const verified = await verifyCandidate(cwd, result.candidate, [
      {
        name: "keeps selected locale",
        command:
          'test "$(sh src/locale.sh fr)" = fr && test "$(sh src/locale.sh de)" = de',
      },
    ]);
    assert.equal(verified.tree, result.candidate.tree);
    assert.equal(verified.passed, true);
    assert.equal(await readFile(path, "utf8"), "echo dirty\n");
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
});
