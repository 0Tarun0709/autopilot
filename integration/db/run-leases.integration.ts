/** Exercises snapshot sealing and lease fencing against disposable PostgreSQL. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import pg from "pg";
import {
  claimEngineering,
  isEngineeringLeaseLive,
  completeEngineering,
  enableEngineering,
  reserveEngineeringRequest,
} from "../../src/db/engineering-dispatch.js";
import { cancelIssue, ensurePending, revoke } from "../../src/db/issue-work.js";
import {
  claimTriage,
  completeTriage,
  freezeRun,
  heartbeatTriage,
} from "../../src/db/run-leases.js";
import { inTransaction } from "../../src/db/run-queue.js";
import { roleGuidance } from "../../src/engines/pi/role-guidance.js";
import { runEngineeringFixture } from "../../src/workflow/engineering-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(
  connectionString,
  "Use pnpm test:integration for a disposable database",
);
const pool = new pg.Pool({ connectionString });
const workspaceId = randomUUID();
const scope = { installationId: 601, repositoryId: 602 };
const snapshot = {
  issueRevision: "fixture-revision",
  baseSha: "a".repeat(40),
  policy: { version: "offline-v1" },
  verification: ["fixture-test"],
  environment: "offline-fixture",
};

before(async () => {
  await pool.query(
    "INSERT INTO github_installations (id, workspace_id, enabled) VALUES ($1, $2, true)",
    [scope.installationId, workspaceId],
  );
  await pool.query(
    "INSERT INTO github_repositories (installation_id, id, enabled) VALUES ($1, $2, true)",
    [scope.installationId, scope.repositoryId],
  );
});
after(() => pool.end());

/** Creates a real M1 pending row rather than bypassing the acknowledgment model. */
async function pending(issueNumber: number) {
  const issue = { ...scope, issueNumber };
  assert.ok(
    await inTransaction(pool, (client) =>
      ensurePending(client, issue, snapshot.issueRevision),
    ),
  );
  const { rows } = await pool.query<{ run_id: string }>(
    "SELECT run_id FROM github_issue_work WHERE installation_id = $1 AND repository_id = $2 AND issue_number = $3",
    [scope.installationId, scope.repositoryId, issueNumber],
  );
  return { workspaceId, runId: rows[0].run_id };
}

test("only an enabled, correctly scoped pending run can freeze inputs once", async () => {
  const key = await pending(1);
  const outsider = { ...key, workspaceId: randomUUID() };
  assert.equal(await claimTriage(pool, key), null);
  assert.equal(await freezeRun(pool, outsider, snapshot), false);
  assert.equal(
    await freezeRun(pool, key, { ...snapshot, issueRevision: "stale" }),
    false,
  );
  await assert.rejects(freezeRun(pool, key, { ...snapshot, verification: [] }));
  assert.ok(await freezeRun(pool, key, snapshot));
  assert.equal(
    await freezeRun(pool, key, { ...snapshot, baseSha: "b".repeat(40) }),
    false,
  );
  assert.equal(await claimTriage(pool, outsider), null);
  const { rows } = await pool.query(
    "SELECT base_sha, verification FROM run_snapshots WHERE run_id = $1",
    [key.runId],
  );
  assert.deepEqual(rows, [
    { base_sha: snapshot.baseSha, verification: snapshot.verification },
  ]);
});

test("concurrent claims single-own a lease; expiration rotates the token and fences late results", async () => {
  const key = await pending(2);
  assert.ok(await freezeRun(pool, key, snapshot));
  const claims = (
    await Promise.all([claimTriage(pool, key), claimTriage(pool, key)])
  ).filter((claim) => claim !== null);
  assert.equal(claims.length, 1);
  const [first] = claims;
  assert.equal(first.execution, 1);
  assert.ok(await heartbeatTriage(pool, key, first.token));
  await pool.query(
    "UPDATE run_tasks SET lease_until = statement_timestamp() - interval '1 second' WHERE run_id = $1",
    [key.runId],
  );
  assert.equal(await heartbeatTriage(pool, key, first.token), false);
  assert.equal(
    await completeTriage(pool, key, first.token, "actionable"),
    false,
  );
  const second = await claimTriage(pool, key);
  assert.ok(second);
  assert.equal(second.execution, 2);
  assert.notEqual(second.token, first.token);
  assert.equal(
    await completeTriage(pool, key, first.token, "actionable"),
    false,
  );
  assert.ok(await completeTriage(pool, key, second.token, "needs_approval"));
  assert.equal(
    await completeTriage(pool, key, second.token, "actionable"),
    false,
  );
  assert.equal(await claimTriage(pool, key), null);
  const { rows } = await pool.query(
    "SELECT disposition FROM run_tasks WHERE run_id = $1",
    [key.runId],
  );
  assert.deepEqual(rows, [{ disposition: "needs_approval" }]);
});

test("expired leases cannot be reclaimed after three executions", async () => {
  const key = await pending(6);
  assert.ok(await freezeRun(pool, key, snapshot));
  for (let execution = 1; execution <= 3; execution++) {
    const claim = await claimTriage(pool, key);
    assert.equal(claim?.execution, execution);
    await pool.query(
      "UPDATE run_tasks SET lease_until = statement_timestamp() - interval '1 second' WHERE run_id = $1",
      [key.runId],
    );
  }
  assert.equal(await claimTriage(pool, key), null);
});

test("uncapped engineering counts past 32 and only renews live leases", async () => {
  const key = await pending(71);
  const backend = { provider: "docker", image: "fixture-image" };
  assert.ok(await freezeRun(pool, key, snapshot));
  const triage = await claimTriage(pool, key);
  assert.ok(
    triage && (await completeTriage(pool, key, triage.token, "actionable")),
  );
  assert.ok(
    await enableEngineering(pool, key, {
      backend,
      guidance: { investigate: "a".repeat(64), implement: "b".repeat(64) },
    }),
  );
  const claim = await claimEngineering(pool, key, backend);
  assert.ok(claim);
  for (let i = 0; i < 33; i++)
    assert.ok(await reserveEngineeringRequest(pool, key, claim.token));
  await pool.query(
    "UPDATE engineering_dispatch SET lease_until=now()+interval '10 seconds' WHERE run_id=$1",
    [key.runId],
  );
  assert.ok(await isEngineeringLeaseLive(pool, key, claim.token));
  const result = await pool.query(
    "SELECT requests_used,request_budget,lease_until>now()+interval '60 seconds' AS renewed FROM engineering_dispatch WHERE run_id=$1",
    [key.runId],
  );
  assert.deepEqual(result.rows[0], {
    requests_used: 33,
    request_budget: null,
    renewed: true,
  });
  await pool.query(
    "UPDATE engineering_dispatch SET lease_until=now() WHERE run_id=$1",
    [key.runId],
  );
  assert.equal(await isEngineeringLeaseLive(pool, key, claim.token), false);
  assert.equal(await reserveEngineeringRequest(pool, key, claim.token), false);
  assert.ok(await claimEngineering(pool, key, backend));
});

test("engineering survives a restart without moving backend or refunding reserved requests", async () => {
  const key = await pending(20);
  const backend = { provider: "docker", image: "fixture-image" };
  const pin = {
    backend,
    guidance: { investigate: "a".repeat(64), implement: "b".repeat(64) },
    requestBudget: 2,
  };
  assert.ok(await freezeRun(pool, key, snapshot));
  assert.equal(await enableEngineering(pool, key, pin), false);
  const triage = await claimTriage(pool, key);
  assert.ok(triage);
  assert.ok(await completeTriage(pool, key, triage.token, "actionable"));
  assert.ok(await enableEngineering(pool, key, pin));
  assert.equal(
    await enableEngineering(pool, key, { ...pin, requestBudget: 32 }),
    false,
  );
  const [first, competing] = await Promise.all([
    claimEngineering(pool, key, backend),
    claimEngineering(pool, key, backend),
  ]);
  const active = first ?? competing;
  assert.ok(active);
  assert.ok(!first || !competing);
  assert.equal(active.base, snapshot.baseSha);
  assert.deepEqual(active.guidance, pin.guidance);
  assert.ok(await reserveEngineeringRequest(pool, key, active.token));
  await pool.query(
    "UPDATE engineering_dispatch SET lease_until=statement_timestamp() WHERE run_id=$1",
    [key.runId],
  );
  assert.equal(
    await claimEngineering(pool, key, { ...backend, image: "changed" }),
    null,
  );
  assert.equal(
    await claimEngineering(pool, key, { ...backend, provider: "replacement" }),
    null,
  );
  assert.equal(
    await completeEngineering(pool, key, active.token, { invalid: true }),
    false,
  );
  const retry = await claimEngineering(pool, key, backend);
  assert.ok(retry);
  assert.equal(retry.execution, 2);
  assert.notEqual(retry.token, active.token);
  assert.ok(await reserveEngineeringRequest(pool, key, retry.token));
  assert.equal(await reserveEngineeringRequest(pool, key, retry.token), false);
  assert.ok(
    await completeEngineering(pool, key, retry.token, {
      outcome: "quota_exhausted",
    }),
  );
  assert.equal(await completeEngineering(pool, key, retry.token, {}), false);
  const { rows } = await pool.query(
    "SELECT requests_used,result FROM engineering_dispatch WHERE run_id=$1",
    [key.runId],
  );
  assert.deepEqual(rows, [
    { requests_used: 2, result: { outcome: "quota_exhausted" } },
  ]);
});

test("issue cancellation fences engineering dispatch and further model reservations", async () => {
  const key = await pending(21);
  assert.ok(await freezeRun(pool, key, snapshot));
  const triage = await claimTriage(pool, key);
  assert.ok(triage);
  assert.ok(await completeTriage(pool, key, triage.token, "actionable"));
  const backend = { provider: "docker", image: "fixture-image" };
  assert.ok(
    await enableEngineering(pool, key, {
      backend,
      guidance: { investigate: "a".repeat(64), implement: "b".repeat(64) },
      requestBudget: 2,
    }),
  );
  const claim = await claimEngineering(pool, key, backend);
  assert.ok(claim);
  assert.ok(await reserveEngineeringRequest(pool, key, claim.token));
  await cancelIssue(pool, { ...scope, issueNumber: 21 }, "issue_closed");
  assert.equal(await reserveEngineeringRequest(pool, key, claim.token), false);
  assert.equal(
    await completeEngineering(pool, key, claim.token, { outcome: "verified" }),
    false,
  );
  assert.equal(await claimEngineering(pool, key, backend), null);
});

test("engineering Pi dispatch stops at the persisted request cap", async () => {
  const key = await pending(22);
  const backend = {
    provider: "fixture",
    image: "fixture-image",
    /** Supplies a synthetic read result without invoking Docker. */
    async runReadOnly() {
      return { outcome: "exited" as const, code: 0, output: "en\n" };
    },
    /** The exhausted investigator must never reach implementation. */
    async sealEdit(): Promise<never> {
      throw new Error("Unexpected edit");
    },
  };
  assert.ok(await freezeRun(pool, key, snapshot));
  const triage = await claimTriage(pool, key);
  assert.ok(
    triage && (await completeTriage(pool, key, triage.token, "actionable")),
  );
  assert.ok(
    await enableEngineering(pool, key, {
      backend,
      requestBudget: 1,
      guidance: {
        investigate: (await roleGuidance("investigate", "engineering")).digest,
        implement: (await roleGuidance("implement", "engineering")).digest,
      },
    }),
  );
  let hits = 0;
  const upstream = createServer((req, res) => {
    req.resume();
    hits++;
    const choice = {
      index: 0,
      delta: {
        tool_calls: [
          {
            index: 0,
            id: "call_probe",
            type: "function",
            function: {
              name: "run_reproduction",
              arguments: '{"recipe":"refresh"}',
            },
          },
        ],
      },
      finish_reason: "tool_calls",
    };
    res
      .writeHead(200, { "content-type": "text/event-stream" })
      .end(
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [choice], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } })}\n\ndata: [DONE]\n\n`,
      );
  });
  try {
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    const address = upstream.address();
    assert.ok(address && typeof address !== "string");
    const options = {
      backend,
      fixture: {
        cwd: "/unused",
        commit: snapshot.baseSha,
        issue: "Refresh loses locale",
        recipes: { refresh: "approved-recipe" },
        allowedPaths: [],
      },
      model: { provider: "fixture", model: "fixture", port: address.port },
      signal: AbortSignal.timeout(20_000),
    };
    assert.equal(
      await runEngineeringFixture(pool, key, {
        ...options,
        fixture: { ...options.fixture, commit: "b".repeat(40) },
      }),
      "not_claimed",
    );
    assert.equal(hits, 0);
    await assert.rejects(
      runEngineeringFixture(pool, key, options),
      /Incomplete fixture role output/,
    );
    const { rows } = await pool.query(
      "SELECT requests_used,result FROM engineering_dispatch WHERE run_id=$1",
      [key.runId],
    );
    assert.deepEqual(rows, [{ requests_used: 1, result: null }]);
    assert.equal(hits, 1);
    await pool.query(
      "UPDATE engineering_dispatch SET lease_until=statement_timestamp() WHERE run_id=$1",
      [key.runId],
    );
    assert.equal(
      await runEngineeringFixture(pool, key, options),
      "not_claimed",
    );
    assert.deepEqual(
      (
        await pool.query(
          "SELECT result FROM engineering_dispatch WHERE run_id=$1",
          [key.runId],
        )
      ).rows,
      [{ result: { outcome: "quota_exhausted" } }],
    );

    const cancelKey = await pending(23);
    assert.ok(await freezeRun(pool, cancelKey, snapshot));
    const cancelTriage = await claimTriage(pool, cancelKey);
    assert.ok(
      cancelTriage &&
        (await completeTriage(
          pool,
          cancelKey,
          cancelTriage.token,
          "actionable",
        )),
    );
    assert.ok(
      await enableEngineering(pool, cancelKey, {
        backend,
        requestBudget: 3,
        guidance: {
          investigate: (await roleGuidance("investigate", "engineering"))
            .digest,
          implement: (await roleGuidance("implement", "engineering")).digest,
        },
      }),
    );
    await assert.rejects(
      runEngineeringFixture(pool, cancelKey, {
        ...options,
        backend: {
          ...backend,
          async runReadOnly({ signal }) {
            await cancelIssue(
              pool,
              { ...scope, issueNumber: 23 },
              "issue_closed",
            );
            await assert.rejects(delay(5000, undefined, { signal }), {
              name: "AbortError",
            });
            return {
              outcome: "canceled",
              code: null,
              output: "must not persist partial output",
            };
          },
        },
      }),
      { name: "AbortError" },
    );
    const audit = await pool.query(
      `SELECT role,payload FROM engineering_stage_audit JOIN engineering_attempts USING (token) WHERE run_id=$1`,
      [cancelKey.runId],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].role, "investigate");
    assert.equal(audit.rows[0].payload.outcome, "canceled");
    assert.deepEqual(audit.rows[0].payload.usage, { input: 40, output: 10 });
    assert.equal(audit.rows[0].payload.observations[0].outcome, "canceled");
    assert.equal(audit.rows[0].payload.observations[0].output, "");
    assert.deepEqual(
      (
        await pool.query(
          "SELECT requests_used,result FROM engineering_dispatch WHERE run_id=$1",
          [cancelKey.runId],
        )
      ).rows,
      [{ requests_used: 1, result: null }],
    );
    assert.equal(hits, 2);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

test("deadline, issue closure, and repository revocation fence active leases", async () => {
  for (const reason of ["deadline", "closure", "revocation"] as const) {
    const issueNumber = { deadline: 3, closure: 4, revocation: 5 }[reason];
    const key = await pending(issueNumber);
    assert.ok(await freezeRun(pool, key, snapshot));
    const claim = await claimTriage(pool, key);
    assert.ok(claim);
    if (reason === "deadline") {
      await pool.query(
        "UPDATE run_snapshots SET deadline = statement_timestamp() - interval '1 second' WHERE run_id = $1",
        [key.runId],
      );
    } else if (reason === "closure") {
      await cancelIssue(pool, { ...scope, issueNumber }, "issue_closed");
    } else {
      await inTransaction(pool, (client) =>
        revoke(client, scope.installationId, [scope.repositoryId]),
      );
    }
    assert.equal(await heartbeatTriage(pool, key, claim.token), false);
    assert.equal(
      await completeTriage(pool, key, claim.token, "actionable"),
      false,
    );
    assert.equal(await claimTriage(pool, key), null);
  }
});
