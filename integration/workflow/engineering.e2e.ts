/** Exercises two fresh general Pi sessions with fake inference and real Docker. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { enableEngineering } from "../../src/db/engineering-dispatch.js";
import { ensurePending } from "../../src/db/issue-work.js";
import {
  claimTriage,
  completeTriage,
  freezeRun,
} from "../../src/db/run-leases.js";
import { inTransaction } from "../../src/db/run-queue.js";
import { runEngineeringFixture } from "../../src/workflow/engineering-fixture.js";
import type { SealedCandidate } from "../../src/sandbox/candidate.js";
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
function answer(value: object | string) {
  return {
    delta: {
      content: typeof value === "string" ? value : JSON.stringify(value),
    },
    finish_reason: "stop",
  };
}

test("validates task evidence before a fresh implementer seals the locale fix", async () => {
  const root = await mkdtemp(join(tmpdir(), "autopilot-engineering-"));
  assert.ok(process.env.DATABASE_URL, "Run pnpm test:engineering");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const requests: string[] = [];
  const report = {
    expected: "fr",
    observed: "en",
    evidenceIds: ["e1"],
    hypotheses: [],
    unknowns: [],
  };
  const note =
    "Preserved the selected locale. Independent checks still pending.";
  const replies = [
    answer({ ...report, evidenceIds: ["e8"] }),
    call("run_reproduction", { recipe: "refresh" }, "call_repro"),
    answer("The selected locale fr was reset to en on refresh."),
    call("read", { path: "src/locale.sh" }, "call_read"),
    call(
      "edit",
      {
        path: "src/locale.sh",
        before: "echo en",
        after: 'locale="$1"\necho en',
      },
      "call_edit",
    ),
    call("inspect_diff", {}, "call_diff"),
    call("run_check", { recipe: "refresh" }, "call_check"),
    call(
      "edit",
      { path: "src/locale.sh", before: "echo en", after: 'echo "$locale"' },
      "call_finish",
    ),
    call("run_check", { recipe: "refresh" }, "call_recheck"),
    answer(`${note}\n${"x".repeat(4500)}`),
    call("run_reproduction", { recipe: "refresh" }, "call_again"),
    answer("Locale still resets."),
    call(
      "edit",
      {
        path: "src/locale.sh",
        before: "echo en",
        after: 'locale="$1"\necho en',
      },
      "call_incomplete",
    ),
    answer("Done."),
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
    await mkdir(join(cwd, "src"), { recursive: true });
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
    const backend = await prepareFixtureBackend("docker");
    const guidance = {
      investigate: (await roleGuidance("investigate", "engineering")).digest,
      implement: (await roleGuidance("implement", "engineering")).digest,
    };
    const workspaceId = randomUUID();
    const scope = { installationId: 8021, repositoryId: 8022 };
    await pool.query(
      "INSERT INTO github_installations (id,workspace_id,enabled) VALUES ($1,$2,true)",
      [scope.installationId, workspaceId],
    );
    await pool.query(
      "INSERT INTO github_repositories (installation_id,id,enabled) VALUES ($1,$2,true)",
      [scope.installationId, scope.repositoryId],
    );
    /** Creates and authorizes one frozen fixture run. */
    async function setup(issueNumber: number) {
      assert.ok(
        await inTransaction(pool, (client) =>
          ensurePending(client, { ...scope, issueNumber }, "fixture"),
        ),
      );
      const { rows } = await pool.query<{ run_id: string }>(
        "SELECT run_id FROM github_issue_work WHERE installation_id=$1 AND repository_id=$2 AND issue_number=$3",
        [scope.installationId, scope.repositoryId, issueNumber],
      );
      const key = { workspaceId, runId: rows[0].run_id };
      assert.ok(
        await freezeRun(pool, key, {
          issueRevision: "fixture",
          baseSha: commit,
          policy: { version: "fixture" },
          verification: ["locale"],
          environment: "fixture",
        }),
      );
      const triage = await claimTriage(pool, key);
      assert.ok(
        triage && (await completeTriage(pool, key, triage.token, "actionable")),
      );
      assert.ok(
        await enableEngineering(pool, key, {
          backend,
          guidance,
        }),
      );
      return key;
    }
    const options = {
      fixture: {
        cwd,
        commit,
        issue: "Refreshing a session resets the selected locale.",
        allowedPaths: ["src/locale.sh"],
        recipes: {
          refresh:
            'actual=$(sh src/locale.sh fr); echo "$actual"; test "$actual" = fr',
        },
      },
      backend,
      model: { provider: "fixture", model: "fixture", port: addr.port },
      signal: AbortSignal.timeout(30_000),
    };
    const invalid = await setup(1);
    await assert.rejects(
      runEngineeringFixture(pool, invalid, options),
      /invalid or missing task evidence/,
    );
    assert.equal(requests.length, 1);
    const key = await setup(2);
    assert.equal(
      await runEngineeringFixture(pool, key, options),
      "candidate_proposed",
    );
    assert.equal(
      await runEngineeringFixture(pool, key, options),
      "not_claimed",
    );
    const {
      rows: [row],
    } = await pool.query<{
      requests_used: number;
      result: {
        candidate: SealedCandidate;
        summary: string;
        evidence: { output: string }[];
        usage: {
          investigate: { input: number };
          implement: { output: number };
        };
      };
    }>(
      "SELECT requests_used,result FROM engineering_dispatch WHERE run_id=$1",
      [key.runId],
    );
    const { result } = row;
    assert.equal(row.requests_used, 9);
    assert.equal(result.evidence[0]?.output, "en\n");
    assert.equal(
      result.summary,
      `${note}\n${"x".repeat(1024 - note.length - 1)}`,
    );
    assert.ok(
      result.usage.investigate.input > 0 && result.usage.implement.output > 0,
    );
    const audit = await pool.query(
      "SELECT role FROM engineering_stage_audit JOIN engineering_attempts USING (token) WHERE run_id=$1 ORDER BY role",
      [key.runId],
    );
    assert.deepEqual(audit.rows, [
      { role: "implement" },
      { role: "investigate" },
    ]);
    const incomplete = await setup(3);
    await assert.rejects(
      runEngineeringFixture(pool, incomplete, options),
      /failed an approved check/,
    );
    const rejected = await pool.query(
      "SELECT result FROM engineering_dispatch WHERE run_id=$1",
      [incomplete.runId],
    );
    assert.equal(rejected.rows[0].result, null);
    assert.equal(requests.length, replies.length);
    assert.doesNotMatch(requests[3], /call_repro/);
    assert.match(requests[3], /Validated investigation data/);
    assert.match(requests[3], /implementation\.txt/);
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
    await pool.end();
    await rm(root, { recursive: true, force: true });
  }
});
