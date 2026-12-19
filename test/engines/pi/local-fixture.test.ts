/** Checks the local Pi boundary without credentials or real inference by default. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyCandidate } from "../../../src/sandbox/candidate.js";
import { probeLocalPi } from "../../../src/engines/pi/local-fixture.js";

const fakeModel = { providerId: "test", modelId: "fixture-model" };

test("zero quota and unavailable inference cannot execute the fixture tool", async () => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.writeHead(503).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const input = {
      ...fakeModel,
      cwd: "/does-not-exist",
      commit: "",
      port: address.port,
    };
    assert.equal(
      (await probeLocalPi({ ...input, maxRequests: 0 })).status,
      "quota_exhausted",
    );
    assert.equal(hits, 0);
    const unavailable = await probeLocalPi(input);
    assert.equal(unavailable.status, "local_unavailable");
    assert.equal(unavailable.observed, undefined);
    assert.equal(hits, 1);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("cancellation closes an in-flight request without invoking a tool", async () => {
  const controller = new AbortController();
  const server = createServer(() => controller.abort());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await assert.rejects(
      probeLocalPi({
        ...fakeModel,
        cwd: "/does-not-exist",
        commit: "",
        port: address.port,
        signal: controller.signal,
      }),
      { name: "AbortError" },
    );
    // Wait for the server to observe closure of the upstream request.
    for (
      let i = 0;
      i < 20 &&
      (await new Promise<number>((resolve) =>
        server.getConnections((_error, count) => resolve(count)),
      ));
      i++
    )
      await delay(10);
    assert.equal(
      await new Promise<number>((resolve) =>
        server.getConnections((_error, count) => resolve(count)),
      ),
      0,
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

const live = process.env.AUTOPILOT_TEST_LOCAL_PI === "1";
test(
  "the local model reads and reports pinned evidence through Pi and Docker",
  { skip: !live },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "autopilot-pi-fixture-"));
    /** Runs Git against the synthetic fixture repository. */
    const git = (...args: string[]) =>
      execFileSync(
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
    try {
      git("init", "-q");
      await mkdir(join(cwd, "src"));
      const path = join(cwd, "src/fixture");
      await writeFile(path, "coupon-pinned\n");
      git("add", "src/fixture");
      git("commit", "-qm", "fixture");
      await writeFile(path, "dirty-host-copy\n");
      const {
        AUTOPILOT_LOCAL_MODEL,
        AUTOPILOT_LOCAL_PROVIDER,
        AUTOPILOT_LOCAL_API_KEY,
        AUTOPILOT_LOCAL_PORT,
      } = process.env;
      assert.ok(
        AUTOPILOT_LOCAL_MODEL && AUTOPILOT_LOCAL_PROVIDER,
        "Set the local model and provider in .env",
      );
      const result = await probeLocalPi({
        cwd,
        commit: git("rev-parse", "HEAD"),
        port: Number(AUTOPILOT_LOCAL_PORT),
        modelId: AUTOPILOT_LOCAL_MODEL,
        providerId: AUTOPILOT_LOCAL_PROVIDER,
        upstreamApiKey: AUTOPILOT_LOCAL_API_KEY,
      });
      assert.equal(result.status, "observed", JSON.stringify(result));
      assert.equal(result.observed, "coupon-pinned");
      assert.ok(result.inputTokens > 0 && result.outputTokens > 0);
      const config = {
        cwd,
        port: Number(AUTOPILOT_LOCAL_PORT),
        modelId: AUTOPILOT_LOCAL_MODEL,
        providerId: AUTOPILOT_LOCAL_PROVIDER,
        upstreamApiKey: AUTOPILOT_LOCAL_API_KEY,
      };
      await writeFile(path, '{"expected":90,"actual":80}\n');
      const coupon = join(cwd, "src/coupon.sh");
      await writeFile(
        coupon,
        "# Usage: sh src/coupon.sh TOTAL COUPON_DISCOUNT\necho $(( $1 - $2 - $2 ))\n",
      );
      git("add", "src/fixture", "src/coupon.sh");
      git("commit", "-qm", "investigation fixture");
      const base = git("rev-parse", "HEAD");
      await writeFile(path, '{"expected":1,"actual":2}\n');
      const investigation = await probeLocalPi({
        cwd,
        commit: base,
        port: Number(AUTOPILOT_LOCAL_PORT),
        modelId: AUTOPILOT_LOCAL_MODEL,
        providerId: AUTOPILOT_LOCAL_PROVIDER,
        upstreamApiKey: AUTOPILOT_LOCAL_API_KEY,
        investigate: true,
        maxRequests: 4,
      });
      assert.equal(
        investigation.status,
        "observed",
        JSON.stringify(investigation),
      );
      assert.equal(investigation.base, base);
      assert.equal(investigation.investigation?.expected, 90);
      assert.equal(investigation.investigation?.actual, 80);
      assert.match(investigation.guidanceDigest ?? "", /^[0-9a-f]{64}$/);
      assert.ok(investigation.investigation);
      await assert.rejects(
        probeLocalPi({
          ...config,
          commit: base,
          implementation: {
            base: "0".repeat(40),
            investigation: investigation.investigation,
          },
        }),
        /pinned implementation base/,
      );
      const implemented = await probeLocalPi({
        ...config,
        commit: base,
        implementation: { base, investigation: investigation.investigation },
      });
      assert.equal(implemented.status, "observed", JSON.stringify(implemented));
      assert.ok(implemented.candidate);
      assert.equal(implemented.candidate.base, base);
      const verified = await verifyCandidate(cwd, implemented.candidate, [
        {
          name: "apply discount once",
          command:
            'test "$(sh src/coupon.sh 100 10)" = 90 && test "$(sh src/coupon.sh 70 3)" = 67',
        },
      ]);
      assert.equal(verified.tree, implemented.candidate.tree);
      assert.equal(verified.passed, true, JSON.stringify(verified));
      console.log(
        `Local Pi implementation: ${implemented.requests} requests, ${implemented.inputTokens} input tokens, ${implemented.outputTokens} output tokens`,
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
