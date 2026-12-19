# Autopilot — implementation plan and project record

**Status: M3 complete locally; next is M4.** Trusted fixture isolation, candidate sealing, and cleanup across an isolated Linux reboot are verified. The offline coupon workflow and restart recovery are verified against PostgreSQL. The GitHub worker does not dispatch fixture tasks. Signed webhook intake, pending-run eligibility, revocation, and acknowledgment recovery are verified locally with PostgreSQL and a fake GitHub adapter. No coding execution or PR publishing is wired. Hosting is undecided. This document is the project’s implementation reference, not a description of shipped features.

## 1. Start here on every task

Build a standalone service that notices eligible issues, investigates them and opens **verified draft pull requests** for human review. It must also know when to stop and explain why. GitHub is the first interface, not the scheduler. Pi SDK is the default agent harness, not the workflow orchestrator. No runtime dependency on `pi-autofix`, GitHub Actions or this document’s original location.

**First working example:** A maintainer reports that refreshing a cart applies a coupon twice. The bot acknowledges once, demonstrates the incorrect total where practical, changes the smallest relevant code and adds a regression test. A fresh reviewer and a clean verifier evaluate exactly those changes. If either finds a problem, the bot repairs the candidate within budget. The result is one draft PR or one clear explanation of what prevented it. A restart at any point must not produce another PR.

### How to use this plan

1. Read the progress record, invariants, relevant milestone and its dependencies. Inspect the actual code, tests, local instructions and working tree. Do not assume planned modules or commands already exist.
2. Unless the user specifies otherwise, take **one unchecked item** in the earliest unfinished milestone. Deliver a complete, testable change. Do not build future abstractions as part of it.
3. Test the behavior and its failure path. Run the available project checks. Report skipped checks and what remains unproven. Never use real credentials, paid models or external writes merely to complete a checkbox without authorization.
4. Update the checkbox and progress record in the same change. A milestone closes only when its **exit test** passes. Record reproducible evidence, not just “done.” A mock test cannot satisfy a live gate.
5. If the implementation diverges, reconcile it here. Preserve milestone IDs. For changes to trust boundaries, persistent contracts or product scope, document the decision and migration impact; ask before weakening a safety requirement. Never treat a previous conversation as required context.

### Progress record — replace the current handoff, keep evidence

| Field | Current value |
|---|---|
| Current milestone | M4 — real investigation and coding, publication disabled (in progress) |
| Next change | Qualify the local end-to-end path on the synthetic locale fixture. Make its public recipe check both explicit and default inputs, and diagnose rejected edits before retrying. |
| Completed gates | M0 — local foundation; M1 — signed issue to durable acknowledgment (offline); M2 — complete offline workflow; M3 — real local execution boundary for trusted fixtures. |
| Blockers | Codex candidates passed independent checks for PockPi #8 and #10. The real local model reached implementation on the synthetic locale fixture but did not finish; no local candidate was independently verified. Live GitHub integration requires an authorized test installation later. |
| Last verified | 2026-12-19: disposable PostgreSQL rejected an engineering restart with either a different backend or a different image; the original backend reclaimed the run. |

Append one line per completed gate below: `M# · date · test command or run reference · outcome · residual risk`. Keep secrets, private issue content and raw logs out of this file.

- M0 item 1 · 2026-12-19 · `pnpm install --offline --frozen-lockfile` (warm store), `pnpm build && pnpm lint && pnpm format:check && pnpm test` · clean copy passed, and inverting the enablement predicate in that copy made the disabled-repository test fail · policy unit only; workflow wiring was not verified.
- M0 · 2026-12-19 · `pnpm install --offline --frozen-lockfile` (warm store), `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:integration` · fresh copy passed; PostgreSQL 18.7 applied, reversed and reapplied the SQL migration, and verified that a run and its pg-boss job commit or roll back together. Removing the transaction adapter made both integration tests fail; disposable volumes were removed · worker recovery and workflow wiring are later gates.

- M1 item 1 · 2026-12-19 · `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:integration` · verifies signature on exact bytes, input rejection, scope isolation, concurrent deduplication, retry after enqueue failure, and idempotent staging · current GitHub permissions, lifecycle decisions and acknowledgment remain unverified.

- M1 · 2026-12-19 · `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:integration` · signed synthetic replays against PostgreSQL and a fake GitHub adapter verified one pending run and one comment, lost-response recovery, no blind recreate, current eligibility, bot/PR exclusion, and closure or revocation fencing · live GitHub App interoperability and executing pending runs remain unverified.

- M2 snapshot and lease slice · 2026-12-19 · `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:integration` · a pending run cannot claim triage before snapshot sealing; concurrent claims, heartbeat expiry, token rotation, retry limits, duplicate completions, deadline, closure and revocation were exercised in PostgreSQL · no worker dispatch, artifact storage or terminal-state reconciliation yet.

- M2 · 2026-12-19 · `pnpm test:e2e` · only coupon candidate 3 reached the local recording publisher, once; killing and restarting the fixture worker preserved committed outputs. Concurrent gate completions, wrong-tree and duplicate results, expired leases, cancellation and budget exhaustion were exercised in PostgreSQL · the offline worker polls durable task rows committed with each transition; no real repository execution, model calls or remote publication were tested.

- M3 sandbox slice · 2026-12-19 · `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:sandbox` · five real Docker tests verified pinned snapshot content, lack of host checkout/credential access, resource limits, rejected symlinks, capped output, timeout and cleanup after cancellation or runner death · Docker host restart, patch sealing, and independent verification are unverified.

- M3 sealing and verification slice · 2026-12-19 · `pnpm build && pnpm lint && pnpm format:check && pnpm test && pnpm test:sandbox` · 5 unit tests and 8 Docker suite cases passed; sealed additions and edits reconstructed to the same tree, reviewer writes were denied, verifier writes were disposable, unsupported changes were rejected, and baseline failure, candidate failure, timeout and Docker unavailability were distinguished · isolated Docker host restart remains unverified; M3 is open.

- M3 reboot harness · `sh -n scripts/test-sandbox-reboot.sh` and `pnpm test:sandbox` passed; the reboot script refused to run on macOS as intended. A real reboot on an isolated Linux Docker Engine host is still required; no reboot gate passed.

- M3 · 2026-12-19 · `scripts/test-sandbox-reboot.sh prepare` and `verify` on a disposable Lima Ubuntu 24.04.5 Linux guest with Docker Engine 29.1.3 · the same engine returned after a new guest boot, 5 seconds after fixture start (30-second fixture deadline); the recorded container was absent and all 8 sandbox tests passed · trusted fixtures only; production isolation is not established.

- M4 local model preflight · 2026-12-19 · cached `llama3.2:3b` through Ollama 0.40.17 on a 32 GiB Intel Mac returned `report_fixture({ value: "coupon" })` via loopback `/api/chat` with cloud disabled (162 prompt tokens, 13 output tokens, 7.8 seconds total). Candidate model uses the [Llama 3.2 Community License](https://www.llama.com/llama3_2/license/); this is not a minimum hardware measurement. Pi SDK 1.10.0 declares Node >=22.19.0 and is a candidate for the pinned Node 26 toolchain. This probe did not run Pi, execute a tool, or verify fallback behavior; no M4 gate passed.

- M4 Pi fixture probe · 2026-12-19 · `pnpm test` plus the opt-in local Pi fixture test · Pi 1.10.0, Ollama 0.40.17 and cached Llama 3.2 3B on the 32 GiB Intel Mac read the exact pinned Docker file in two requests (281 input, 73 output tokens; 16.1 seconds). A zero quota reached no upstream; a 503 and cancellation stopped without a fixture result. This proves the no-fee fixture tool path, not live investigation or coding. OpenAI and Anthropic are intended hosted providers; their environment settings do not enable them and no paid fallback is allowed. Strict project checking remains enabled; third-party declaration checking is skipped for the pinned SDK's generated NodeNext declaration incompatibilities.

- M4 investigation slice · 2026-12-19 · `pnpm test` and the opt-in local Pi fixture test · a fresh read-only Pi session loaded only bundled `investigate-issue` guidance and produced a validated 90-versus-80 coupon report from the pinned Docker copy, not the modified working tree. Evidence includes the base commit and guidance digest. The cached model did not reliably emit a second tool call, so the session validates the final JSON against the first tool's observed totals; malformed or mismatched output is incomplete. Implementation, durable workflow integration and the historical-bug exit gate remain open.

- M4 implementation slice · 2026-12-19 · `pnpm test` and the opt-in Pi/Docker fixture test · detailed bundled skills define authority, workflow steps, failure behavior and example outputs. A fresh session used validated investigation evidence for the same base to propose a one-line fixture fix (2 model requests, 697 input and 26 output tokens). Trusted code applied and sealed it in Docker; a fresh verifier checked two input pairs against the sealed tree. This is a synthetic fixture only; durable integration, trusted guidance pinning and an authorized historical run remain open.

- M4 role boundary slice · `pnpm lint`, `pnpm test` and the opt-in Pi/Docker fixture test passed · general investigator and implementer guidance is separate from coupon instructions. A fake provider observed the exact supplied tool roster and one copy of pinned guidance without ambient repository or profile resources. The session rejects write tools for investigators and mismatched guidance before inference. The coupon investigation and sealed implementation regression still passed with local Ollama. The general role tools are not yet bound to a real workspace or durable task; the updated M4 gates remain open.

- M4 investigator tools slice · `pnpm lint`, `pnpm test`, `pnpm test:sandbox` and `pnpm format:check` passed. Real Docker tests read the pinned locale fixture rather than its dirty checkout, resolved only approved reproduction IDs, denied writes, redacted designated values, and enforced output, attempt and cancellation limits. The Pi role roster is tested separately with a fake provider. The investigator receives its read-only runner from the caller; an offline double verifies no fallback on backend failure, and the Docker adapter exercises the same contract. Worker startup selection, implementation tools, durable evidence persistence, and the historical run remain open.

- M4 sandbox startup slice · `pnpm sandbox:preflight` read `SANDBOX_PROVIDER` from `.env` and passed against the pinned Docker image; an unsupported provider failed without fallback. `pnpm test` and `pnpm test:sandbox` passed, including offline rejection of missing configuration, missing capabilities and failed preflight, and real investigator operations through the selected adapter. The durable worker, restart pinning and original-backend cleanup checks remain open.

- M4 scoped edit slice · `pnpm test` and `pnpm test:sandbox` passed. The implementer tool stages one exact edit on an operator-approved file. Trusted code applies and seals it via the selected Docker adapter; an independent check verified the locale candidate without touching the dirty checkout. The Docker test exercises tool operations directly and rejects unapproved paths, stale text, duplicate edits and cancellation. General Pi session orchestration and durable dispatch remain unverified.

- M4 general role handoff · `pnpm test:sandbox` exercises fresh investigator and implementer Pi sessions with synthetic inference and real Docker. A fabricated evidence ID stops before implementation. A valid reproduction observation from the pinned locale base reaches a separate implementer, which stages a scoped edit. Independent Docker checks exercise two inputs against the sealed tree; the dirty host checkout stays unchanged. Usage is measured from test responses, not a real provider. Durable dispatch, usage on failure, and an authorized historical-bug run remain open.

- M4 dispatch persistence slice · `pnpm test:integration` applied, reversed and reapplied the engineering SQL migration; all 16 PostgreSQL cases passed. Only explicitly opted-in actionable runs can claim engineering work. Concurrent claims, backend identity across retries, consumed request reservations, and stale or canceled completion fencing were tested. The Pi worker and broker do not consume these leases yet. Cancellation preserves reservation counts but not stage usage or observations. No historical run or M4 exit gate passed.

- M4 leased request broker · `pnpm test` and `pnpm test:integration` passed. The explicit fixture dispatcher checks the frozen base, uses the existing local model environment settings, and reserves each forwarded request in PostgreSQL. A Pi session against synthetic inference attempted a second request after exhausting its one-request cap; only one request reached the upstream and no candidate was accepted. Successful leased dispatch against Docker, cancellation evidence and usage, and the authorized historical run are still open.

- M4 leased engineering end-to-end · `pnpm test:integration` and `pnpm test:engineering` passed. The reversible stage-audit migration preserves bounded observations and available token usage for a canceled attempt without accepting a candidate. An expired, exhausted attempt reconciles to `quota_exhausted`. With synthetic inference, real PostgreSQL and Docker, five reserved requests produced one stored locale candidate; independent checks verified the sealed tree and the host checkout stayed unchanged. This is not a historical or live model run. Process-death telemetry beyond reservations and continuous revocation monitoring are not proven.

- M4 in-flight lease loss · `pnpm test:integration` passed all 17 cases. An issue closed while a synthetic sandbox tool was active; the lease monitor aborted it without an external cancellation signal or another model request. PostgreSQL retained redacted stage observations, available token usage and the reservation, but no candidate. The historical run and other unchecked M4 controls remain open.

- M4 historical trial · operator-authorized [PockPi #8](https://github.com/0Tarun0709/pockpi/issues/8), pre-fix commit `8e680b69f749a3ce73528b270edf5d29bfcaf0e3`. A separate offline Docker check reproduced lost focus after rename and reorder. Pi received only the pinned source and task data, not the merged fix, future history, or the independent check. The real loopback model completed the source investigation but timed out in implementation after six reserved requests. Completed responses reported 2,341 input and 309 output tokens; the interrupted response did not report usage. No candidate was accepted, so the historical gate remains open. No hosted inference or GitHub writes.

- M4 historical retry · added an opt-in digest-pinned Node 24 Alpine sandbox; BusyBox remains the default. The public reproduction and independent check both failed as expected on the pinned PockPi base. The longest retry used five reserved requests and reported 2,734 input and 819 output tokens from completed responses. Investigation returned a report; implementation timed out at the 170-second caller deadline with no candidate. The trial-only lease extension was reverted. The offline Node regression demonstrated read-only reproduction, scoped sealing and independent verification on a synthetic web file; it does not satisfy the historical gate.

- M4 Codex subscription option · Pi's native `openai-codex` OAuth transport reuses the configured Pi credential store without copying tokens or loading ambient Pi resources. The offline native SDK test verified that an exhausted reservation cannot forward and an upstream failure is not retried. Local remains the default. A live retry requires account confirmation that paid credits and auto-reload cannot be used; the Codex result would not satisfy the local-model gate.

- M4 PockPi #8 Codex trial · Authorized subscription run using Pi OAuth and `gpt-6.2-sol` against pinned pre-fix `8e680b69f749a3ce73528b270edf5d29bfcaf0e3`, disposable PostgreSQL and pinned Node Docker. Both base checks reproduced focus loss. The run used all 8 request reservations and reported 9,092 input and 1,129 output tokens across both roles. The implementer returned an invalid `limitations` field; validation rejected it before sealing. No candidate, candidate verification or publication. Disposable PostgreSQL and its volume were removed. M4 remains open.

- M4 implementation report fix · `pnpm test` and `pnpm test:engineering` passed. The implementer now returns advisory prose; the runner redacts known secrets, truncates it, saves it as `implementation.txt` in the private attempt directory, and persists the text with the candidate. The offline PostgreSQL/Docker test verified that oversized non-JSON prose does not block sealing or independent verification. Investigation evidence validation and the exact-edit boundary remain in place. No live retry yet.

- M4 PockPi #8 plain-text retry · Authorized Pi Codex `gpt-6.2-sol` run against the same pinned pre-fix commit, with disposable PostgreSQL and pinned Node Docker. Both base checks reproduced the bug. Seven reserved requests (7,730 input and 593 output tokens) produced sealed tree `1933e793eccd4adee5c8bae3aa9695a7cd7766336cb8c5821e34d490500831fd` with no report-format blocker. Independent verification ran on that exact tree and still found focus loss after rename and reorder (exit 42; `baseline_failed` because both trees fail). No publication; M4 remains open.

- M4 iterative drafts · The failed PockPi candidate captured the drawer URL but never restored focus because the previous editor accepted only one replacement. The implementer now has eight sequential edit attempts, draft reads, replacement inspection and public recipe checks. Rejected edits and failed checks block submission until corrected; editing invalidates prior checks. Investigation notes are advisory text with evidence attached from the task's tool journal. `pnpm test` passed 13 (one optional local model skip), `test:engineering` 1, `test:sandbox` 11 including pinned Node and `test:integration` 17. An offline replay reconstructed the exact failed PockPi tree and blocked it, then a manually supplied second edit passed public and independent checks. This does not count as a successful live model run. M5 independent review and repair remain separate.

- M4 PockPi #8 iterative Codex run · The same pinned base reproduced focus loss. Pi `gpt-6.2-sol` applied two edits, inspected the changes and ran the public check, which failed. All eight request reservations were consumed (9,087 input and 521 output tokens reported); implementation ended incomplete. No proposal, independent candidate verification or publication. The stored 80-character check excerpt contains only the recipe's leading source listing, not the failure diagnostic, so the precise cause is unconfirmed.

- M4 operator-directed quota change · New local and included-subscription engineering runs count requests without a default cap. Existing explicit caps remain enforced. Removed per-role timers and tool-count quotas, retained cancellation and the frozen 30-minute run deadline, and renew only live leases. Stage audits retain recent output tails and counts. The temporary PockPi harness no longer specifies an eight-call cap. `pnpm test:integration` passed 18 cases including 33 reservations, heartbeat, expiry fencing, explicit caps and migration reversal on an empty database. `test` passed 13 (one optional skip), `test:engineering` 1, `test:sandbox` 11 including pinned Node; lint and formatting passed. No new live trial.

- M4 historical pass · Pi Codex `gpt-6.2-sol` on PockPi #8 at `8e680b69f749a3ce73528b270edf5d29bfcaf0e3` reproduced lost focus, applied two edits to `web/app.ts`, inspected both and passed the public recipe. The independent Node Docker DOM fixture passed on sealed tree `ee9a0f39f8067a5da7558132bd3b54a55754dfbd91f0d662f6c5bf1de911c69f`: focus follows the renamed link across reordering with `preventScroll`, external focus is preserved and a vanished link does not redirect focus. Nine requests reported 8,885 input and 544 output tokens. Disposable PostgreSQL removed. Not a browser test, local-model qualification or publication.

- M4 PockPi #7 dry run · The leased Pi Codex/Docker path received the issue text and pinned PockPi revision `abb39f8c8694458a6015fcba41517f1e0b481593`. An approved repository-scope probe and two reads confirmed both referenced Pi files were absent. The probe was not a performance reproduction. The implementer reported it was blocked and staged no edits; the worker stopped without a candidate or publication. Four requests reported 3,504 input and 382 output tokens. Stage audits now preserve a bounded role note on incomplete runs.

- M4 PockPi #10 dry run · Pi Codex `gpt-6.2-sol` ran the leased workflow on `abb39f8c8694458a6015fcba41517f1e0b481593`. The independent DOM fixture failed on the baseline (missing hint), then passed on sealed tree `830f3328b7b46221aa07fe6bcab9102c45f98621ce4476b528e342c40891ad50`: the hint appeared with empty and populated lists, search kept its no-match message, and a newly discovered session appeared on refresh. Only `web/app.ts` changed, with no discovery or permission changes. Eleven requests reported 8,001 input and 788 output tokens. Disposable PostgreSQL removed. Not a real-browser test; no publication or milestone promotion.

- M4 backend restart and local qualification · `pnpm test:integration` passed all 18 tests. The expired engineering run rejects both a different backend name and a different image; the original identity can reclaim it and stale completion remains fenced. Docker cancellation/removal has separate coverage; cross-backend recovery cleanup was not exercised. On the 32 GiB Intel Mac, cached Llama 3.2 3B (Llama 3.2 Community License) ran through Pi, loopback-only Ollama with cloud disabled, PostgreSQL and Docker. Investigation reproduced the synthetic locale issue; the draft passed the explicit-input recipe but did not preserve the no-argument default. After repeated rejected edits the 240-second trial timed out, with 15 requests and 5,320 input / 1,008 output tokens from completed responses. No candidate or independent pass; disposable services were removed. The separate $0 gate remains open.

## 2. Architecture and design decisions

Read this section as the system map. Section 3 defines what must never happen, section 4 specifies the durable execution protocol, and section 5 determines when to build each piece. The diagrams describe intended behavior, not deployed infrastructure.

### 2.1 Overall architecture — who talks to whom

```text
Maintainer / reporter                         Human reviewer
        │ issue, command                            ▲ draft PR
        ▼                                           │
┌────────────────────── External systems ───────────────────────┐
│ GitHub App installation: issues, comments, repository, PRs   │
└─────────┬──────────────────────────────────────────▲─────────┘
          │ signed webhook                           │ scoped API calls
┌─────────▼─────────── Integration plane ─────────────┴─────────┐
│ Inbound: verify + normalize       Outbound: GitHub adapter    │
└─────────┬──────────────────────────────────────────▲─────────┘
          │ normalized event                         │ authorized intent
┌─────────▼───────────── Control plane ──────────────┴─────────┐
│ Inbox → eligibility → workflow → evaluation → publisher      │
│                           ↕                                 │
│ PostgreSQL: run state, tasks, queue, evidence, usage, audit  │
│                           ↕                                 │
│ Trusted worker: claim, dispatch, validate results, reconcile │
└─────────┬──────────────────────────────────────────▲─────────┘
          │ bounded task + snapshot                  │ artifacts only
┌─────────▼───────────── Execution plane ────────────┴─────────┐
│ Disposable environments: implement | review | verify         │
│ Coding and review only → scoped model broker → model API     │
└─────────────────────────────────────────────────────────────┘
```

The three planes are **responsibility and trust boundaries**, not three services. The integration plane translates external events and effects. The control plane owns durable decisions and authority. The execution plane performs bounded engineering tasks without control-plane credentials. GitHub never invokes a model directly; a sandbox never publishes a PR. A future tracker such as Linear supplies a work item, while an independently authorized Git host supplies the source and publication target.

### 2.2 Core architecture — how code makes decisions

Use a functional core with a thin application layer for I/O. The diagram below shows **source dependencies**, not network traffic. Arrows point to the code a module may import.

```text
entrypoints ───► workflow handlers ───► domain + policy
     │                  │                       ▲
     │                  ▼                       │
     └──► adapters ──► application contracts ────┘
```

- **Domain:** plain values for run, task, candidate and evidence. Keep state transitions and identity checks deterministic. Pass current time and remaining budget in as values so tests can reproduce a decision.
- **Policy:** evaluates authorization, allowed changes, budget and publication rules. Return a typed decision with a reason. Never fetch permissions or execute a command inside a rule.
- **Workflow:** loads facts, invokes rules, persists accepted transitions and schedules work. Separate the decision to publish from the network operation that creates a PR.
- **Contracts:** define the smallest capability needed by a caller, near that caller. Examples: read a pinned snapshot, review a sealed candidate, record a result, reconcile a draft. Use domain values at the boundary. Do not build one universal agent or provider interface.
- **Adapters:** implement those capabilities using GitHub, PostgreSQL, pg-boss, Docker or a model SDK. Translate external errors into typed outcomes. Entry points assemble concrete dependencies; the domain imports none of them.

**Example: a reviewer finishes after verification.** The review adapter validates the report shape. The worker submits a completion keyed by task, lease and candidate. In one transaction the workflow locks the run, rejects stale results, loads the matching verification and asks the core for a decision. The core returns `wait`, `repair`, `publish` or `stop` with a reason. The workflow saves the result and enqueues at most one next task. No network call happens while holding the lock. The publisher later rechecks external facts before writing. Test the decision with plain values, the race with real PostgreSQL and the write with a GitHub double.

### 2.3 Architecture decisions

| Decision | What it means for code |
|---|---|
| Modular monolith | One TypeScript codebase. API and worker entry points can run separately. Begin with one general worker pool, not a service per role. |
| Durable, predefined workflow | Application code chooses transitions. PostgreSQL stores truth; pg-boss delivers work at least once. No agent decides its own permissions, budget, retries or publication. |
| Replaceable execution | Start with deterministic fixtures, then embed the Pi TypeScript SDK (`@earendil-works/pi-coding-agent`) directly. Do not shell out to the Pi CLI or rebuild its agent loop. Independent review means a fresh session with read-only access, not necessarily a different vendor. |
| Immutable candidates | Review, verification, repair history and publication refer to a specific base and exact proposed tree. Never transfer approval to edited or rebased code. |
| Human control | Draft only. No merge, approval, deployment, automatic ready-for-review or silent fallback to a normal PR. |
| Local first | Keep the existing Fastify API (Node.js/TypeScript, not Python FastAPI), Octokit, Zod, PostgreSQL and pg-boss. Use pnpm, ESLint, Prettier, Node test runner and Docker Compose. No second API stack or queue. |
| Free by default | $0 mandatory software and service fees. The full core workflow must run on operator-owned hardware without paid accounts, metered cloud infrastructure or trial credits. See §3. |
| Hosting deferred | Local development first. A persistent API, worker and durable store are required for unattended use. Keep Docker for local fixtures and prefer Unikraft Cloud for managed execution. Production hosting and model vendor remain open; sandbox selection is deployment configuration. |

**Not in the first product:** arbitrary public workloads, dashboards, embeddings, autonomous task graphs, distributed editing, long-lived agent memory, microservices, Kubernetes or a custom workflow framework. Revisit only with a concrete failure or measured need. Never make auto-merge a side effect of scaling up.

### GitHub as the primary interface

Keep Autopilot’s workflow, Pi sessions and independent gates. Present one GitHub App identity across issues, PRs and checks. Run it outside GitHub Actions. Keep Fastify and Octokit; consult [Probot](https://github.com/probot/probot) for event handling rather than adding a second ingress. An optional Action may submit requests through the same authorization and deduplication path, never run a separate repair loop.

- **Issues:** follow [Dependabot](https://github.com/dependabot/dependabot-core)’s explicit command style. Route eligible openings, approved labels and `@autopilot fix` to the same run. Update one comment with progress, missing information, evidence and the draft link. No standalone dashboard for the MVP.
- **Pull requests:** keep the draft summary short. Borrow CodeRabbit’s inline feedback pattern for actionable findings on the current diff. Only explicit, authorized requests can start repairs. A review comment or failed CI check alone is not permission to edit.
- **Writes:** follow [GitHub Agentic Workflows’ safe outputs](https://github.com/github/gh-aw) pattern. Agents propose structured results; trusted application code validates the target, current permissions and allowed operation before writing comments, labels, checks or drafts. Keep GitHub tokens out of model sessions. Ignore bot-generated triggers and reconcile uncertain writes before retrying.
- **Later:** if maintainers struggle to track concurrent work, evaluate a [Renovate-style dashboard issue](https://docs.renovatebot.com/key-concepts/dashboard/) before building a web UI. Start read-only. Repository configuration may narrow operator policy, never expand permissions or budgets.

### 2.4 Runtime architecture — what runs where

```text
Persistent API process ──► PostgreSQL ◄──► Worker process(es)
                            + pg-boss          │
                                               ├─ trusted integration operations
                                               ├─ scheduled reconciliation
                                               └─ disposable task environments
```

| Runtime | Lifetime | Authority and recovery |
|---|---|---|
| API | Long-running, stateless between requests | Verify ingress, persist deliveries and schedule processing. No repository execution or publishing. Restart behind the same webhook endpoint. |
| Worker pool | Long-running, horizontally replicable | Claim leased tasks. Invoke trusted adapters or provision isolated environments. Recover from durable records, never from a process-local session. |
| PostgreSQL | Persistent | Authoritative domain state and job delivery. Back up and restore together; reconcile remote side effects after restore before resuming publication. |
| Publisher | Trusted task handler initially | Only this path can request branch/PR write authority. Module boundaries alone do not isolate secrets. Use a separate credential-bearing process or broker before sharing infrastructure with untrusted tenants. |
| Sandbox | Per task or permitted investigation/implementation session | Receives scoped files, limits and cancellation. Discard after bounded outputs are collected. Never rely on its disk for recovery. |

Locally, run the API and worker from one checkout with a disposable development database and Docker for trusted fixtures. For unattended operation, keep API, workers and storage available independently of the developer laptop. Scale by adding workers against the same queue before introducing specialist pools. The runtime design does not select a cloud vendor.

### 2.5 Data architecture — what survives a restart

```text
Workspace → installation → repository → issue → run → candidate(s)
                                      delivery ↗  ├─ tasks → execution attempts
                                                  ├─ artifacts → evidence
                                                  ├─ usage + audit events
                                                  └─ publication intent → remote PR
```

A delivery is an observation, not a run. Multiple deliveries can describe the same issue. A run freezes one authorized snapshot; each repair adds a candidate. A worker retry adds an execution attempt, not a candidate. Tasks before implementation are run-scoped; review and verification also carry a candidate identity. The queue tells a worker **what to load**, never which candidate is approved. GitHub remains authoritative for current access, issue state and remote refs; the database records what was observed and decided. See section 4 for constraints.

### 2.6 Engineering architecture — one writer, two independent gates

```text
Pinned base + issue + policy
          │
  investigate → implement/repair ◄──────── bounded feedback
                       │                          ▲
                seal candidate                    │
                 ┌─────┴─────┐                    │
                 ▼           ▼                    │
           fresh review   clean verification      │
                 └─────┬─────┘                    │
                       ▼                          │
                 deterministic join ── repair ────┘
                       ├─ stop / request input
                       └─ revalidate → publish draft
```

The implementer is the only writer of a proposed change. The reviewer inspects a read-only materialization; the verifier can write build outputs only in its own disposable copy. Neither gate edits the sealed artifact. The publisher materializes the approved tree, never a worker’s dirty checkout. Parallelism starts with independent checks, not competing edits.

#### Reuse before building — implementation order

First check the existing application and pinned SDK for the capability. Prefer configuration or a small adapter over a new framework. Before adding a package or custom subsystem, record the missing behavior, the smallest alternative tried and the test that demonstrates the gap. Do not introduce a second scheduler, prompt registry or agent runtime.

| Need | Use first | What Autopilot still owns |
|---|---|---|
| Task delivery, recovery and evidence | Existing `src/db/` queue, leases and transaction patterns; M2 coupon fixture as an executable contract | Candidate identity, durable transitions, budgets and gates. Keep synthetic results and fixture-only sealing out of production. |
| Repository snapshots and verification | Git and the repository’s existing build, lint and test commands inside M3 isolation | Pin the trusted recipe, validate the actual diff, capture bounded evidence. Inspect the prototype’s patch isolation and Docker tests before writing equivalents. |
| Model calls, context and tool loop | Pi SDK sessions, provider support, context management and compaction | Session inputs, role boundaries, deadlines and validated outputs. No separate LLM client for Pi-backed runs. |
| File operations and search | Pi built-in tools where their operations can be confined to the task sandbox | Supply sandbox-backed operations or scoped replacements when necessary. Never fall back to host paths or host shell. |
| Engineering procedures | Trusted `SKILL.md` files plus short stage instructions; use Pi templates only for repeated prompt text | Select required guidance explicitly, version it with the run and validate outcomes independently. |
| Progress and usage | SDK event subscriptions and final session usage | Redact, deduplicate and persist summaries. Model turn completion is not task approval. |
| Structured output | Existing task schemas and validated SDK responses | If malformed responses are a measured problem, add narrow typed submission tools such as `submit_review`. Tool calls propose evidence; they never change workflow state directly. |
| Additional runtime behavior | SDK configuration and custom tools first, then a small trusted extension only for missing hooks | Review and pin executable code. No interactive prompts, repository discovery or hidden child processes in unattended runs. |

#### Pi SDK integration — `src/engines/pi/` (M4–M5)

```text
Autopilot worker → role-specific Pi adapter → createAgentSession() → session.prompt()
                       ↑                           ↓
              validated result              scoped model and tools
```

Autopilot decides **when** to start an agent, selects the role, model, tool permissions and budget, and provides a frozen task snapshot. Pi handles model calls, conversation context, tool dispatch and the agent loop. Keep Pi imports, session lifecycle and event conversion inside the adapter. Return domain evidence and usage, never a live session. Persist completed outputs independently of Pi conversation history.

- Investigation and implementation may share a session within the same authorized task. Only implementation may change the candidate. Start a new session when permissions change unless the boundary can be enforced safely.
- Review always uses a fresh session with no implementation history and a read-only snapshot. Verification never uses Pi or model credentials.
- Explicitly configure trusted resources and tools. Disable automatic loading of untrusted project extensions, settings, skills and instructions. Route file and command tools to the task sandbox, never the worker host. Keep provider credentials out of repository commands.
- Forward cancellation and deadlines, collect bounded usage and status events, and dispose of sessions on every exit. The workflow owns durable retries, gate decisions and publication. Switching model providers supported by Pi does not require a new engine adapter.

**Harness and model are separate choices.** Ship Pi first. Select a compatible model at configuration time before the first live run; do not hard-code a vendor in workflow logic. In the ultimate version, support three native harnesses: Pi SDK, Anthropic Claude Agent SDK and OpenAI Codex SDK. Claude or OpenAI models used through Pi alone do not count as native SDK support. Keep each SDK behind its own adapter and select the harness and compatible model per role. Reject unsupported combinations before starting paid work; never silently switch providers.

#### How the engineering worker assembles a Pi session

For each leased task, the worker resolves the role from trusted workflow state, not from the prompt. `src/engines/pi/` creates a fresh session with frozen guidance, an isolated resource loader and an explicit tool allowlist. Bind tools to the task’s workspace, revision, deadline and cancellation signal. Disable default built-ins (`noTools: "builtin"`), supply only approved `customTools` and check the effective tool set before prompting. Fail closed on unexpected capabilities or changed guidance. Dispose the session and release resources on every exit.

| Role | Workspace and allowed operations | Proposed result |
|---|---|---|
| Investigator | Read/search the pinned base; run approved reproductions in disposable copies. | Observations, evidence IDs, hypotheses and unknowns. |
| Implementer | Read/search, narrowly scoped edit/write, inspect diff and run approved checks in a private workspace. | Focused change and regression coverage for the application to seal. |
| Reviewer | Read/search the sealed candidate and inspect its diff and authorized evidence. No edits or implementation transcript. | Findings with severity, location and supporting evidence. |
| Repairer | Start a new writable copy of the previous candidate with bounded feedback. Use implementer tools. | Revised change, addressed findings and unresolved blockers. |

- **Tools:** reuse Pi’s `read`, `grep`, `find`, `ls`, `edit` and `write` only when all operations are sandbox-backed. Add narrow tools such as `inspect_diff`, `run_reproduction`, `run_check` and `read_evidence` as needed. Resolve check IDs through operator policy, not model-supplied shell commands. No host fallback, GitHub writes, approval or publishing tools. Agent checks do not replace independent verification.
- **Evidence and limits:** trusted adapters enforce call counts, output limits, deadlines and cancellation even without extensions. Persist bounded, redacted observations with a task-scoped ID, revision or workspace snapshot, operation and outcome. Reject invented, stale or cross-task references. Never treat an observation from a mutable workspace as proof for a sealed candidate.
- **Submissions:** compare typed tools such as `submit_investigation` and `submit_review` with validated final JSON on the local model before replacing the current path. Accept at most one valid terminal result per task. Validate meaning and evidence in application code; a tool call never approves a candidate or advances workflow state by itself.
- **Extensions:** use `session.subscribe()` for tool outcomes, timing and usage first. Only register reviewed, pinned application-owned extension factories for missing behavior, such as a pre-execution `tool_call` veto. Extensions run with worker privileges. Never discover executable resources from the target repository or user profile, install packages at runtime or rely on a hook as the only control. Record enabled tool names and extension versions with the run.

#### Pi package reuse and admission

Start with the pinned SDK’s [extension examples](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions): `tool-override.ts`, `truncated-tool.ts`, `protected-paths.ts` and `structured-output.ts`. Adapt interactive permission prompts to deterministic denials or human approval. Compare Docker extension patterns before rebuilding lifecycle logic. Examples are references, not trusted production defaults.

Before loading a [Pi package](https://docs.pi.dev/latest/packages), pin the exact source and dependencies, review license and code (including install scripts), and test headless startup, cancellation, credential access and failure behavior offline. Reject process-wide exits, ambient configuration discovery and unauthorized network or file access. No runtime installation or automatic updates. Keep resources internal until a second consumer justifies a distributable package.

#### Trusted skills and session roles

Start with four application-owned procedures in `skills/<name>/SKILL.md`. Keep them plain instructions usable by future harnesses, not scripts or a parallel policy language. Use the Pi resource loader with an explicit allowlist and isolated configuration. Mandatory instructions must reach the session even if the model never invokes a skill. Keep optional reference material on demand. Record skill content digests with the effective run configuration.

| Skill | Session and expected evidence |
|---|---|
| `investigate-issue` | Read-only source inspection and controlled reproduction. Report expected vs actual behavior, relevant callers, evidence and uncertainties. |
| `implement-fix` | Single writer in the candidate workspace. Make a focused correction and regression test; report limitations. |
| `review-candidate` | Fresh read-only session. Inspect correctness, callers, test quality, weakened checks, separation of concerns, leaky abstractions and unnecessary complexity. Require concrete evidence for blockers. |
| `repair-candidate` | Writer starts from the prior candidate and bounded feedback. Address demonstrated failures, avoid unrelated rewrites and explain unresolved blockers. |

Keep coupon-specific examples and the `read_fixture` contract in the fixture path. General skills must specify inputs, available tools, evidence requirements, stop conditions, failure responses and examples that distinguish measured facts from hypotheses. Require investigation to trace callers and record reproduction attempts, implementation to preserve existing contracts and tests, review to substantiate blockers and repair to identify repeated failures. Evaluate optional navigation, reproduction, regression-testing or architecture guidance only against observed gaps. Do not load the entire library into every session.

Use separate sessions when moving from read-only investigation to writable implementation. Keep the verifier outside Pi. Do not add a skill for deterministic checks, eligibility or publication.

#### Reuse Ponytail inside the existing roles (M4–M5)

Use [Ponytail](https://github.com/DietrichGebert/ponytail) as engineering guidance, not another agent or review pass. Keep the four stage procedures thin: they supply issue context, task boundaries and required evidence. Reuse the relevant upstream guidance instead of writing a second general coding or review checklist.

- **M4 — implementation and repair:** use `ponytail` to trace callers, reuse existing code, choose the smallest complete fix and add a focused regression check. Never trade away required behavior, validation or safety to reduce line count.
- **M5 — independent review:** use `ponytail-review` to inspect connected code and tests, not just the diff. Map evidenced correctness, safety or expected-load failures to blockers. Treat simplification and speculative refactors as advisory. Autopilot’s structured result schema overrides conversational output instructions.
- **Maintenance only:** reserve `ponytail-audit` for explicitly requested repository-wide audits. Never expand a single issue into unrelated cleanup.

Before shipping, review and pin an upstream revision, bundle only the approved Markdown with its MIT copyright and license notice, and record its digest alongside the stage skill. Never depend on a developer’s global Pi installation or fetch skills at runtime. Test that the intended role receives its guidance exactly once and still produces valid evidence with an empty user configuration.

#### Subagents and review depth

M5 defaults to **one independent reviewer plus one deterministic verifier per sealed candidate**. Do not run review after every agent turn. Suggestions and style preferences are advisory. Identify duplicate findings by location and underlying problem, preserve supporting evidence, and escalate contradictory blockers rather than voting them away. A repair invalidates both gates.

At M8, compare the default against parallel read-only reviewers for correctness, tests and architecture, and separately evaluate parallel investigation. Use the same frozen inputs and total budget. The workflow authorizes each child, limits fan-out, tracks usage and cancellation, and accepts only matching evidence. No recursive delegation, detached jobs or shared writable checkout. If a required child fails, the result is incomplete. Prefer fresh SDK sessions under the existing scheduler unless an evaluated package meets those constraints with less code.

### 2.7 Evolution — what changes at scale

- **M0–M6:** one codebase, fixed stages, one general worker pool, one Git host. A second worker must be able to finish work started by the first.
- **M7–M9:** add isolation, quotas and alternate adapters without changing candidate semantics. Separate privileged processes when trust boundaries demand it. Split queues only when measurements show contention.
- **M10:** a parent coordinator tracks dependencies between child runs. Each child still owns one repository, authorization snapshot, candidate history and publication decision. The parent can block or schedule work, never bypass a child’s gates. See M10 for activation criteria.

### 2.8 Component ownership

Create modules only when they have real callers. The following are ownership boundaries, not a skeleton to generate:

| Location | Owns | Must not own |
|---|---|---|
| `src/bin/`, `src/api.ts`, `src/worker.ts` | API/worker startup, dependency wiring, graceful shutdown | Business decisions |
| `src/domain/`, `src/policy/` | Plain types, eligibility, limits, candidate and publication rules | SDK objects, SQL, network calls |
| `src/workflow/` | Stage handlers, transitions, joins, retry decisions, bounded feedback | GitHub payloads, provider sessions, sandbox internals |
| `src/integrations/github/` | Authentication, webhook translation, current permissions, remote API calls | Coding logic or approval decisions |
| `src/engines/` | Investigation, implementation and review adapters; prompts and schema conversion | Publishing, credentials for repository writes, queue scheduling |
| `src/sandbox/` | Snapshot materialization, isolation, limits, environment cleanup | Deciding whether an issue deserves work |
| `src/publishing/` | Revalidation, publication intent and remote reconciliation | Running repository code |
| `src/db/`, `migrations/` | Transactions, queue, artifact storage, logging and versioned schema | Engineering policy |
| `test/` | Fixtures, unit, integration, end-to-end and opt-in evaluation suites | Requiring live credentials for normal checks |

Normalize data at boundaries. Keep contracts narrow: a coding operation returns a proposed change and evidence, a reviewer returns findings, and a sandbox exposes bounded operations. Pass cancellation and deadlines explicitly. Do not return provider sessions or raw database rows to the workflow. Prefer functions over generic service classes. Borrow ideas from the earlier prototype only after testing them against these boundaries.

## 3. Non-negotiable invariants

### Free-first deployment and spending policy

The **default spending cap is $0**. Keep the local path functional through every milestone. Hardware, electricity, storage and connectivity still cost resources. A live GitHub pilot needs an authorized repository with draft support and webhook connectivity; local tests use a recording publisher, not a real PR. Never count a simulated publication as the M6 live gate.

| Capability | Required no-fee path | Optional alternatives |
|---|---|---|
| API, worker, queue and evidence | Local Fastify and worker processes, PostgreSQL, pg-boss and local storage | Managed hosting, database or object storage only with a documented self-hosted fallback. |
| Agent execution | Pi SDK, reviewed Ponytail guidance and a compatible locally served model with suitable license and tool support. Evaluate Ollama first. | Hosted models and additional native harnesses are opt-in. A free SDK does not guarantee free inference. |
| Isolation | Docker Engine on Linux for trusted fixtures. Do not require a paid Docker Desktop license. | Use Unikraft Cloud as the first opt-in managed sandbox pilot. Keep Modal and self-hosted OpenSandbox as alternatives. Untrusted workloads remain disabled until isolation is proven. |
| Integration and verification | GitHub App on an eligible free repository, Octokit and repository-native checks. No required paid CI runner. | Managed review, observability or evaluation products must not become publication prerequisites. |

- No automatic paid upgrades, overages or fallback to a billable provider. Credentials alone are not consent. Require explicit operator authorization and a finite cap before any paid operation. If the allowance is exhausted or charges cannot be bounded, stop with a clear reason.
- Free tiers are optional, not infrastructure guarantees. Recheck [Unikraft Hobby](https://unikraft.com/pricing), [Modal credits](https://modal.com/pricing) and [Vercel Sandbox limits](https://vercel.com/docs/vercel-sandbox/pricing) before a pilot. Confirm plan eligibility, egress controls, quota enforcement and cleanup. Do not depend on E2B or Daytona trial credits for continuing operation.
- Before adopting a dependency, check the license for the intended use, including model weights and redistribution terms. Record the no-fee alternative and test it without cloud credentials. If the alternative cannot meet safety requirements, disable the feature rather than weakening isolation.

### Configurable sandbox provider (target, not yet wired)

Keep Docker as the default for offline trusted fixtures. Unikraft Cloud is the preferred provider when the operator explicitly opts into managed execution. [Gondolin](https://github.com/earendil-works/gondolin) is an optional self-hosted alternative on Mac or Linux, not a prerequisite. The provider is independent of the Pi harness, model and API host.

| Worker configuration | Intended use | Availability gate |
|---|---|---|
| `SANDBOX_PROVIDER=docker` | Default offline fixture profile | Trusted fixtures only. Never a fallback for untrusted repositories. |
| `SANDBOX_PROVIDER=unikraft` | Default managed profile after explicit opt-in | M7 adapter, repository approval, isolation and spending gates required. |
| `SANDBOX_PROVIDER=gondolin` | Optional self-hosted profile | Pin SDK and guest image; verify virtualization, network policy and cleanup on the target host. |

Read configuration once at worker startup. Only accept installed, approved adapters. Reject missing configuration for engineering workers, unknown names and failed preflight checks before leasing work. Never accept provider names, credentials or module paths from the repository, issue or model. Pass the selected adapter into the tool and verifier factories; do not switch on provider names inside Pi tools or workflow logic.

**To switch:** drain the worker, change `SANDBOX_PROVIDER`, restart and run the new backend’s smoke check. New tasks use the new configuration. Persist the selected backend and image with each attempt so retries, recovery and cleanup cannot silently migrate existing work. For an intentional migration, start a new attempt with the same pinned inputs and fresh evidence. No automatic failover.

**Self-hosting:** run the worker on the virtualization host, not in a privileged API container. Keep PostgreSQL and model endpoints private. For an initial always-on pilot, expose only the signed Fastify webhook route via HTTPS (an optional Cloudflare Tunnel or reverse proxy). A hosted API can later use a private connection to a separate worker; do not expose the VM control interface publicly.

### Managed sandbox alternatives

**Unikraft Cloud is the first managed provider to integrate, not the default runtime.** Keep Docker for offline development. Hosting the API, worker and database is a separate decision. Start with an authorized, non-sensitive fixture on Hobby; do not send private code to a provider without repository-specific approval.

- Use the same small sandbox contract across providers: provision a pinned workspace, read/write scoped files, run bounded commands, cancel and destroy. Keep the [Unikraft JavaScript SDK](https://unikraft.com/docs/sdks/js/sandboxes) and credentials in the trusted adapter, outside the guest. Pi, workflow policy and the publisher stay provider-independent.
- Select an approved backend before starting a task and record its identity, image and isolation settings with the evidence. On quota exhaustion, outage or missing controls, stop and report why. Never silently move code, weaken isolation or incur charges. An operator can retry on another approved backend in a fresh workspace from the same pinned inputs. Rerun affected checks; never reuse partial results.
- If Unikraft cannot meet isolation, compatibility or quota requirements, evaluate Modal first for managed compute, then Vercel Sandbox if its limits fit. E2B and Daytona are optional experiments only, not recurring free capacity. If code must stay local, use the self-hosted roadmap below. Implement alternatives only when needed and run the same acceptance suite before switching.
- If repeated setup becomes costly, benchmark Unikraft snapshots and branching against clean provisioning. Snapshot only approved, credential-free base environments, never a live agent session. Reconstruct each sealed candidate independently for review and verification.

### Self-hosted sandbox roadmap

Keep the simplest backend that passes the workload’s safety checks. These are evaluation candidates, not required installations or automatic upgrades.

| Stage | What to evaluate | Decision criterion |
|---|---|---|
| Development (M3) | Keep Docker Engine for trusted fixtures. Consider rootless Podman if the host cannot use Docker or needs rootless operation. | Run the same fixture, resource-limit and cleanup tests on either runtime. Rootless mode alone does not qualify a backend for untrusted code. |
| Optional self-hosted execution (only if requested) | Adapt the [Pi Gondolin example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/gondolin) using the SDK. | Provision disposable copies, allowlist environment variables, deny outbound access by default and remove every local tool fallback. No writable host checkout or inherited worker secrets. |
| Alternative Linux deployment (before untrusted runs) | Evaluate Docker with gVisor (`runsc`). | Confirm the selected runtime is actually active and repository builds and tests work. Refuse to run if isolation is unavailable; never fall back silently to ordinary Docker. |
| Stronger isolation | Compare Firecracker microVMs with Kata Containers when hardware-backed separation is required. | Verify host virtualization support, isolation, startup time, memory overhead and cleanup under failure. |
| Multi-worker operation (M9) | Evaluate OpenSandbox if provisioning and managing concurrent sandboxes becomes a bottleneck. | Verify compatibility with the chosen runtime. OpenSandbox manages lifecycle; the execution backend still provides isolation. |

Before enabling untrusted repositories, demonstrate that jobs cannot access host credentials, the container runtime socket or other jobs’ files. Test outbound network restrictions, resource limits, cancellation and cleanup after worker or host failure. Record the tested host, runtime and results. If a check fails, keep untrusted execution disabled. No managed provider is required at any stage.

### Workflow and security invariants

- **Authorization precedes cost and writes.** Match installation, workspace, repository and actor using stable IDs and current permissions. Start with explicitly enabled repositories and trusted reporters. An outsider’s issue can be considered only after authorized maintainer action. Ignore self-generated events. An issue, comment, model response or repository instruction cannot grant authority.
- **Freeze the inputs.** Capture the issue revision, base commit, effective policy, verification recipe and environment identity. Read `.autopilot.yml` only from the trusted base. Validate strictly; service and workspace restrictions override repository preferences. Missing required checks, invalid configuration or unknown permissions fail closed.
- **Isolation is enforced, not prompted.** Treat issue text, source, dependencies, model output and logs as untrusted. Never execute repository code in the API, worker host or publisher. No host socket, host credentials, database access, production secrets or GitHub tokens inside repository execution. Broker model access outside untrusted commands. Deny network by default; allow only necessary scoped services. Destroy environments on every outcome; reap orphans.
- **The platform determines the diff.** Extract it from the disposable workspace, including permitted new files. Reject traversal, unsupported modes, symlinks, submodules, binaries and protected paths by default. Enforce file/byte caps. Block workflow, deployment, secret, policy and verification-harness changes; require explicit policy for sensitive areas. Never trust a model's file list or claim that tests passed.
- **Evidence is candidate-specific.** Require matching run, candidate, base, resulting tree and effective check configuration. A reviewer cannot edit. A verifier cannot call models. Neither sees the implementer’s conversation. Passing tests cannot override review blockers or vice versa. Missing, invalid, stale or incomplete results never authorize publication.
- **Bound all work.** Count cost and elapsed time even on errors. Reserve shared budget atomically before paid work, reconcile actual usage and stop when limits cannot be enforced. Cancel outstanding work on closure, stop, revocation or expiry. Late results cannot revive a run.
- **Remote writes are recoverable, not exactly once.** Persist intent, use stable remote identifiers and reconcile uncertain responses before retrying. Never force-push over human changes. Audit target CI before enabling bot pushes: even a draft or branch push can run privileged workflows.
- **Data stays scoped.** Enforce workspace/repository isolation on reads, writes, artifacts and worker claims. Minimize retention, redact and bound output, sanitize public summaries and avoid raw transcripts. Store technical evidence, not private model reasoning.

### Pilot defaults to validate, not service guarantees

Automatic work off until onboarding. Once enabled: eligible bug reports on open, authorized label or `@autopilot fix`; one active run per issue and one executing run per repository. Three candidates **total**, two transient retries per task, 30 minutes per run, 20 files and 1 MiB per patch. Start sandbox testing at 2 CPUs, 4 GiB memory and 10 GiB disk. Require explicit monetary caps before enabling paid operations. Tighten by default; make exceptions deliberate and auditable.

## 4. Execution contract

### Identity and persistence

| Record | Required meaning and constraints |
|---|---|
| Workspace → installation → repository | Ownership, provider IDs, enabled state and approved policy. Revocation disables new work immediately. |
| Delivery → issue | Unique provider/delivery ID; unique source/repository/external issue ID. Re-read current state on stale or reordered events. Store a minimal durable inbox. |
| Run | One resolution of a frozen issue revision. Partial unique constraint for active work per issue. Distinguish duplicate events from an explicit authorized new run. |
| Task | Unique logical key per run, stage and candidate where relevant. Record execution number, lease/fencing token, deadline, status and output reference. Queue only identifiers. |
| Candidate | Unique run/attempt number; parent candidate, base SHA, immutable patch digest and resulting tree ID. A repair produces a new record. |
| Artifact | Versioned schema, scope, digest, size and retention. Start with bounded JSON and small patches in PostgreSQL; add private object storage when measured sizes justify it. |
| Publication | Unique intent per run and target, deterministic branch, expected tree/commit, remote PR ID and reconciliation state. A later feedback run links to the existing PR. |
| Usage and audit | Budget reservations and actual spend, actor, decision, reason and timestamps. Avoid secrets or raw prompts. |

Commit each accepted result, transition and follow-up enqueue in one database transaction using pg-boss transaction support. If incompatible with chosen versions, use a transactional outbox and document why. Do not hold a transaction open during remote work. Accept completion only for the current lease on an active run. Heartbeat long tasks, recover expired leases and reconcile stranded work. Serialize the review/verification join so concurrent completions schedule at most one next step.

### Run lifecycle

```text
receive → eligibility → triage → investigate → implement → validate candidate
                                                         ↓
                                               review || verify
                                                         ↓
                                                     evaluate
                                          ┌──────────────┼──────────────┐
                                        repair         publish         stop
                                          ↓              ↓
                                    new candidate     draft opened
```

| Stage | Required output and decision |
|---|---|
| Receive | Verify signature on raw bytes, bound size, validate event and installation. Persist and enqueue before acknowledging; no agent work in HTTP. Aim below one second; GitHub allows ten and does not automatically retry failures. Reconcile missed events. |
| Eligibility and triage | Rules first. Classify as actionable, ignored, needs information or needs approval. An optional model can advise, never authorize. Keep one editable status comment. Release execution resources while waiting. |
| Investigate | Record expected vs actual behavior, relevant files/callers, existing tests, reproduction evidence or reason unavailable, uncertainty and risks. Prefer a focused failing repro when practical; no artificial mandatory red/green test. |
| Implement | Use frozen issue, evidence, repository guidance and prior candidate feedback. Make the smallest complete change and meaningful tests. Investigation may share a session, but persist its evidence so a restart does not require that session. |
| Validate | Independently extract, inspect and reconstruct the candidate against the clean pinned base. Reject empty, repeated or unsafe proposals. Seal artifacts before fan-out. |
| Review | Fresh read-only session checks behavior, regressions, scope, test adequacy and bypasses. Validate findings with severity, location where applicable, problem and suggested correction, plus inspected and unchecked areas. Blockers prevent publication; suggestions and nits are advisory. |
| Verify | Reconstruct the exact tree in a separate clean environment. Run trusted configured install, type, lint, test and build steps as applicable. Capture exit status, timeout, duration and bounded redacted excerpts. Compare ambiguous failures with the unchanged base. No check silently skipped. |
| Evaluate | Wait for both valid results. On repairable failures send specific blockers and first/last failure excerpts, not raw logs. Repair from the previous candidate; validate and rerun **both** gates. Stop on exhausted budget, repeated proposals or no progress. |
| Publish | Perform the protocol below. Record the actual branch, commit and draft URL. Update the status comment with evidence, limits and next action. A failed notification must not repeat publication. |

**Failure semantics:** transient provider errors, provisioning failures and worker loss retry only the affected task with bounded backoff and jitter. Invalid model output gets bounded schema retries, never implicit approval. Candidate-caused failures consume engineering attempts. Baseline failures, unsupported environments and unavailable dependencies are not proof of a bad fix. Stop or request human action when unresolved. Store a typed reason, not just `failed`.

**Lifecycle changes:** closure, cancellation and revocation fence pending work. On material issue, policy or base changes, mark the run stale and require fresh validated work. Waiting for information or approval does not hold a worker; an authorized response rechecks eligibility and starts a fresh snapshot when inputs changed. A retry keeps prior evidence and creates a linked run. Never loop automatically on the bot’s own messages.

### Publication protocol

1. Confirm enabled installation, current permissions, issue state/revision, policy, base SHA, time limits, target CI safety and draft support. Check the exact candidate’s review and verification again. Never silently rebase.
2. Store intent and deterministic branch `autopilot/issue-<number>-run-<id>`. Reconcile any existing branch and PR, including closed PRs, before mutation. If identity or ownership differs, stop for a maintainer.
3. Using only trusted Git operations or GitHub APIs, create the expected commit from the sealed tree. Confirm remote tree equality and recheck eligibility before opening the draft. Do not run hooks or repository scripts. Stop and record partial state if access or base changes mid-operation.
4. Create or recover one draft linked to the issue. Include root cause, changed behavior, exact checks, advisory findings, limitations, attempts and base. Persist remote identity before notifications. On ambiguous API responses reconcile first; never blindly recreate or delete remote work.

## 5. Build sequence and release gates

Proceed in order unless a dependency is explicitly stated otherwise. The offline path must stay runnable without real GitHub or model access. Each exit test adds a lasting regression case.

### M0 — Local foundation

- [x] Initialize a standalone Git repository if absent, pin Node/pnpm, configure strict TypeScript, lint, formatting and offline tests. Add README setup and scripts `build`, `lint`, `test`, `format:check`. Start with a real policy test: disabled repositories cannot start work.
- [x] Add local PostgreSQL via Compose, versioned migrations and isolated integration test setup. Document environment variables with safe examples; ignore secrets and generated output.
- [x] Prove that a domain write and a queued task commit or roll back together. Document the selected dependency versions and transaction approach.

**Exit:** clean checkout passes the four offline commands. `pnpm test:integration` against disposable PostgreSQL proves migration from empty and atomic rollback. No paid or remote service required.

### M1 — Signed issue to durable acknowledgment

- [x] Add API and worker entry points. Normalize GitHub installation, issue and comment events. Verify signatures, reject invalid input, deduplicate deliveries and persist authorized scope.
- [x] Implement trusted defaults, current permission checks, `issues.opened`, authorized labels, `@autopilot fix`, closure and installation/repository removal. Ignore bot loops and PR comments masquerading as issue commands.
- [x] Maintain one recoverable status comment. Test using synthetic payload fixtures and a fake GitHub adapter. Document development App permissions: metadata read, issues read/write, contents read initially; defer publishing rights.

**Exit:** replay duplicate and reordered signed fixtures. One eligible issue yields one pending run and acknowledgment. Invalid, disabled or unauthorized input starts nothing. Closure or removal prevents dispatch. No model calls.

### M2 — Complete offline workflow before real agents

- [x] Persist frozen runs, task leases, structured artifacts, immutable candidates and typed terminal reasons. Add deadlines, cancellation, heartbeat recovery and stale-completion fencing.
- [x] Implement the transition table with a deterministic fixture engine, fake review/verification and a recording publisher that cannot write remotely. Add budget and concurrency controls.
- [x] Build the coupon fixture: candidate 1 passes tests but fails review; candidate 2 passes review but fails tests; candidate 3 passes both. Add exhaustion and duplicate-completion variants.

**Exit:** `pnpm test:e2e` proves only candidate 3 reaches the recording publisher, once. Kill and restart the worker between stages; completed outputs survive. Race both gates, expire a lease and cancel mid-task. No late or mismatched result advances the run.

### M3 — Real local execution boundary

- [x] Materialize a pinned, credential-free source snapshot into a disposable local Docker environment for trusted fixtures only. Enforce resource, path, network, process and output limits. Test cleanup on cancellation and runner death.
- [x] Verify orphan cleanup across a Docker host restart on an isolated test host.
- [x] Extract and seal changes independently, including new files. Prove path/mode policy, protected-file rejection and byte limits. Build separate read-only review and writable disposable verification copies.
- [x] Implement real operator-defined checks, baseline comparison, bounded failure feedback and distinct timeout/infrastructure outcomes. Keep secret-bearing services out of the sandbox.

**Exit:** `pnpm test:sandbox` uses real Docker and fixture code. Verify matching tree IDs, denied reviewer writes, no host credentials, rejected unsupported files, failed-check classification and eventual cleanup. Mocks do not pass this gate.

### M4 — Real investigation and coding, publication disabled

- [ ] Introduce worker-level provider selection and inject the existing Docker adapter instead of importing `runFixture` in role tools. Test invalid configuration, missing capabilities, restart with a changed provider and cleanup on the original backend using an offline test double. Unikraft is the first planned additional adapter (M7). Do not require Gondolin for any milestone. Run identical fixture checks and record isolation, cancellation and resource usage before enabling each new backend.
- [ ] Prototype Pi’s `structured-output.ts` pattern with `terminate: true`. Test mixed tool batches, duplicate submissions and attempts to edit after submission. Freeze accepted outputs independently of Pi termination. Compare against validated JSON before switching.
- [ ] Evaluate [`@aantenore/pi-budget`](https://github.com/aantenore/pi-budget) for session accounting only. Verify compatibility with the pinned SDK, in-flight usage and reset behavior. Keep durable reservations and the $0 limit in Autopilot.

- [ ] Wire investigator and implementer profiles into the durable engineering worker per §2.6. Preserve the coupon probe as a fixture; exercise general skills on a different repository shape. Freeze guidance before dispatch and persist usage and tool evidence even on cancellation.
- [ ] With a fake provider, assert exact role tools, mandatory guidance loaded once, no ambient resources, no host fallback and no writes by investigators. Test quota exhaustion, oversized output, cancellation and stale evidence with extensions disabled. Add a trusted extension only for a demonstrated gap and test its failure behavior.

- [ ] Prove the $0 path with a real local tool-capable model through Pi. Record model license, hardware needs and usage. Start from Pi’s [remote tool operations example](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/extensions/ssh.ts) rather than rebuilding the tools. Test that unavailable local inference and exhausted quotas cannot trigger a paid fallback.

- [ ] Pin a compatible `@earendil-works/pi-coding-agent` release and implement the Pi SDK adapter described in §2.6 behind the same application contract as the fixture engine. Test resource isolation, tool scope, cancellation, session cleanup and usage reporting before enabling paid calls.
- [ ] Reuse Pi sessions, built-in tools where isolated, event subscriptions and resource loading. Supply `investigate-issue` and `implement-fix`. With a fake provider, prove that repository and user-global extensions, skills and settings cannot leak into a run, and tools cannot access the worker host. Check redaction and cancellation without a paid call.
- [ ] Complete scoped model access and usage reconciliation, investigation evidence, focused tests, patch extraction and cancellation. Default local and included-subscription runs count requests without a quota; explicit caps remain enforced. No external publication credentials.
- [x] Run an authorized historical bug against its pre-fix snapshot. Exclude the human patch, future history and hidden acceptance checks from model context.

**Exit:** an opt-in live run produces a reconstructable candidate, an evidence report and measured usage. Independently exercise expected behavior. Demonstrate that a depleted budget prevents another paid invocation. Keep live writes off.

### M5 — Independent review and bounded repair

- [ ] Exercise reviewer and repairer profiles against the same candidate. Prove the reviewer cannot mutate it and the repairer produces a distinct candidate. Compare typed submissions with final JSON for malformed, duplicate and unsupported findings; reject invalid evidence on both paths.

- [ ] Before adding orchestration, review a pinned revision of [ProPR](https://github.com/integry/propr). Trace issue dispatch, review and repair limits, PR updates, credential isolation and retry recovery in source and tests. Compare against local Pi support, the $0 path and candidate-specific gates. Record file references, license obligations and an adopt/reuse/learn decision. Do not migrate on README claims alone.

- [ ] Supply `review-candidate` and `repair-candidate` through the same trusted loader as M4. Test that advisory-only findings do not trigger repairs, while evidenced blockers do. Reuse the M2 failure scenarios rather than creating another review loop.

- [ ] Add a fresh read-only Pi reviewer session, prove it cannot access implementation history or edit the candidate, validate its structured report, derive blockers in code and run alongside the real verifier. Do not hand the reviewer the proposed rationale as ground truth.
- [ ] Connect repair to the previous candidate and bounded feedback. Test malformed output, missing evidence, repeated patches, baseline failures, mixed candidates and three-attempt exhaustion.
- [ ] Generate a safe human summary for success, waiting and failure. Show what was not checked. Retain detailed evidence privately.

**Exit:** real-model dry run on a controlled issue passes both gates for one exact tree. Deterministic regression tests demonstrate rejection and repair, including a passing-test candidate with a genuine review blocker. No remote write path enabled.

### M6 — v0.1: controlled issue-to-draft pilot

- [ ] Exercise the local model, sandbox and verifier through draft creation on an eligible free GitHub repository without paid services. Prefer Octokit’s [Git Database API](https://docs.github.com/en/rest/git/trees) to a publisher checkout. Evaluate Zizmor and actionlint as onboarding aids, not substitutes for human CI review.

- [ ] Onboard one disposable repository with explicit authorization. Check draft support, branch protection, CI triggers, permissions and secrets. Enable scoped contents and pull-request write access only in the trusted publisher.
- [ ] Implement publication intent, branch/tree verification, duplicate reconciliation, safe summaries and issue linking. Add failure injection after branch creation and after remote PR creation but before local persistence.
- [ ] Run a live signed webhook through the entire path. Test revocation, issue closure and stale base just before publication. Document how to disable automation and clean up pilot resources.

**Exit:** opening an eligible issue without manual dispatch produces one matching draft PR in the authorized test repository. Replaying delivery and recovering from ambiguous writes never duplicates it. A human inspects the diff and evidence. No auto-merge.

### M7 — v0.2: reliable teammate

- [ ] Add opt-in [GitHub Checks](https://docs.github.com/en/rest/checks/runs) for published commits. Report review and verification against the exact SHA; annotate only current findings. Before publication use the issue comment. Test stale heads, duplicate events and missing check permissions. Reporting failure must not trigger another fix or change a gate result.
- [ ] Enable only the webhook subscriptions each feature needs. Test issue versus PR command routing, unauthorized senders and bot loops. Treat Actions results as advisory evidence, never a replacement for the independent verifier.

- [ ] Repeat the self-hosted setup without cloud keys. Add the optional Unikraft adapter with offline contract tests for cancellation, quota rejection, unavailable isolation and cleanup after interruption. Verify that none triggers automatic provider switching.
- [ ] With explicit authorization, run the Unikraft Hobby pilot. Confirm a hard $0 ceiling, image compatibility, outbound denial and whether Network Shield is available and fits the instance and memory quotas. Test sequential execution if concurrency is constrained. Compare cleanup, time and cost per verified fix with the local baseline. Record results before enabling any repository; keep the adapter disabled if required controls cannot be proven.

- [ ] Add authorized `stop`, `status`, `retry`, clarification and approval handling. Support material issue edits and reopen events without churn. Reconcile missed deliveries, stranded tasks, abandoned sandboxes and uncertain publications.
- [ ] Handle explicit maintainer requests to address PR feedback. Link a new run to the existing draft, pin its head, rerun all gates and update only an unchanged bot-owned branch. Stop on human edits or closed PRs.
- [ ] Enforce workspace budgets, fair concurrency, scoped artifact access, deletion and retention. Exercise permission rotation, cross-workspace denial, backup restore, graceful shutdown and emergency disablement.
- [ ] Add structured events, operational alerts and runbooks. Decide hosting only when ready for unattended operation. Require stronger production isolation before accepting untrusted code.

**Exit:** unattended controlled pilot survives service restarts, webhook downtime, competing workspaces, revoked access and provider outages. Commands and feedback cannot spawn duplicate work. Demonstrate recovery and deletion using test data.

### M8 — Evidence and rollout decision

- [ ] Benchmark [Pi LSP](https://github.com/samfoy/pi-lsp-extension) against plain search for investigation and review. Run language servers and plugins inside the guest only. Start with definitions, references, symbols, hover and diagnostics. Compare correctness, latency, memory and tokens before enabling. Defer alternative context rollover until measured failures justify it.

- [ ] Compare baseline role skills with one guidance change at a time on the same pinned tasks and model. Track hidden-test success, missed regressions, false blockers, invalid submissions, tool calls and cost. Keep optional skills only when measured results justify the added context.

- [ ] Evaluate [Harbor](https://github.com/laude-institute/harbor) with local fixtures before building a benchmark runner. Keep evaluation tooling separate from production and compare the local model baseline with any explicitly authorized paid runs.

- [ ] Grow the historical fixture set toward 20–30 representative bugs. Keep hidden tests and human fixes separate. Record base, model/version, settings, policy, checks, cost, latency and outcome for each run.
- [ ] Compare coding alone, verification, investigation, independent review and bounded repair offline under comparable budgets. Never bypass production gates for an experiment. Inspect false successes manually.
- [ ] Benchmark the §2.6 subagent variants against one reviewer. Track additional true defects caught, false blockers, accepted fixes, latency and total spend. Assess existing packages for headless SDK compatibility, sandbox enforcement, cancellation, recovery and maintenance cost. Record adopt/adapt/skip decisions; keep the simpler default without demonstrated benefit.
- [ ] Before expanding access, agree on quality, spend and reliability thresholds with maintainers. Record actual results, rejected PR reasons, regressions and a go/no-go decision. Small samples guide investigation, not broad claims.

**Exit:** reproducible report shows correctness, cost and failure modes against a baseline. No unresolved isolation, wrong-tree publication or duplicate-write failures. A failed rollout gate narrows scope; it does not justify weakening verification.

### M9 — v1.0: multi-repository platform

- [ ] Onboard multiple repositories and workspaces independently with quotas, access isolation, per-repository policies, versioned configuration and audit trails. Prove no head-of-line blocking from a single noisy repository.
- [ ] Qualify the first native alternative to Pi (Claude Agent SDK or OpenAI Codex SDK) using shared contract tests and the M8 benchmark. Keep Pi as the default. Add a second external issue source when needed; map its issue to an explicitly authorized code repository. Do not assume the issue tracker owns the Git host.
- [ ] Package documented local, self-hosted and managed deployment profiles as demand warrants. For customer runners, use outbound authenticated claims, scoped identities, revocation, capability checks and an explicit data-export policy. Never trust a runner from another workspace to verify a candidate.

**Exit:** demonstrate concurrent isolated repositories, an engine swap without workflow changes, and recovery during an upgrade. Each advertised deployment or integration passes the same end-to-end safety suite. Record unsupported profiles explicitly.

### M10 — Ultimate state: coordinated engineering across repositories

- [ ] Complete native support for Pi SDK, Claude Agent SDK and OpenAI Codex SDK. Prove each can implement and independently review the same fixture under identical sandbox, cancellation, budget and evidence rules. Run an authorized live check per harness and a mixed-harness implementation/review run. Record compatible model configurations and measured limitations. No workflow changes should be required to switch harnesses.

The remaining items are conditional delivery tracks, not prerequisites for v1.0. Require an observed need and a comparison against the simpler workflow before enabling each.

| Trigger | Capability to build | Proof required |
|---|---|---|
| Review starvation or distinct compute needs | Independently scaled research, coding, review and verification pools | Queue latency improves without lost work or broken fairness. |
| Complex bugs routinely miss callers or reproduction | Parallel read-only investigation tasks with structured evidence, conflict reporting and one implementation owner | Better hidden-test outcomes at acceptable cost; no shared mutable checkout. |
| Fixed stages cannot express recurring dependencies | Bounded planner-proposed task graphs; deterministic validation of task types, dependencies, cycles, fan-out, authority and spend | Invalid graphs rejected; restart, cancellation and budget propagation verified. Evaluate managed durable execution before building a general scheduler. |
| One issue genuinely spans services | Parent issue plan, per-repository child runs, pinned dependency versions, compatibility checks, coordinated draft PRs and explicit release order | Each repository independently authorized and verified; partial failure visible and recoverable. Never claim atomic cross-repository publication. |
| Operators need visibility beyond issue comments | Scoped run history, evidence, usage and controls; use outcome data to improve versioned policies through reviewed experiments | No cross-tenant access; changes measurable, reversible and human-approved. |

**Ultimate acceptance scenario:** a permitted external issue maps to backend, SDK and frontend repositories. Independent investigations produce evidence. The system schedules bounded child runs, verifies each candidate and their combined compatibility, then opens linked drafts with a review order. If one repository loses authorization, work there stops, affected dependencies are blocked, existing remote state is reconciled and maintainers see exactly what remains. Humans own every merge and release.

## 6. Operating and testing reference

**Planned commands** — add them as the corresponding gates arrive. Default checks never depend on live credentials. Live modes require explicit opt-in, a named authorized target, spending limits and a separate publication switch.

| Command | Scope |
|---|---|
| `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm test` | Offline compile, static checks and unit tests |
| `pnpm test:integration` | Disposable PostgreSQL, transactions, isolation and queue recovery |
| `pnpm test:e2e` | Deterministic workflow, synthetic delivery and remote API doubles |
| `pnpm test:sandbox` | Real local isolation and verification boundaries |
| `pnpm test:live` | Explicitly authorized provider pilot; dry-run publication by default |
| `pnpm dev:api`, `pnpm dev:worker` | Local processes with validated environment and graceful shutdown |

**Operational evidence:** correlate workspace, repository, issue, run, candidate and task IDs. Monitor webhook response time, queue age, lease expiry, sandbox cleanup, provider failures, gate outcomes, ambiguous writes, total run time and spend. Alert on repeated reconciliation failures and budget anomalies. Never log credentials, raw private source or complete prompts.

**Product evidence:** report correct fixes / attempted issues, incorrect passing candidates / passing candidates, accepted drafts / submitted drafts, total cost / accepted fixes, time to draft, human intervention and post-merge regressions. Report counts and unresolved drafts separately; zero denominators are unknown, not success.

**Open decisions and deadlines:** select the first model and cost ceiling before M4; pilot App, repository and CI policy before M6; hosting, production isolation, data region, retention and incident owner before unattended use in M7; rollout thresholds before M8 measurements. Avoid buying infrastructure to settle an architectural question that a local fixture can answer.

## 7. Reference notes

### Pi reuse checklist

Read the pinned release’s docs before implementation. The links below are discovery references, not authorization to install packages or execute third-party extensions.

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md), [skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md) and [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md): first choice for M4–M5. Inspect the earlier `pi-autofix/src/cli.ts` session setup if available; do not import sibling code at runtime.
- [Official subagent example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/subagent) and [pi-subagents](https://github.com/nicobailon/pi-subagents): study isolated roles, scoped tools and parallel coordination. Evaluate in isolation before adopting; do not replace durable scheduling with session-local delegation.
- [pi-auto-review](https://github.com/jayjnu/pi-auto-review): reuse the specialist review perspectives, not its automatic turn trigger. [pi-review-loop](https://github.com/nicobailon/pi-review-loop): self-review reference only, not independent evidence. [Earendil’s review UI](https://github.com/earendil-works/pi-review-loop): optional human review reference, not a headless dependency.

### Background

This plan distills the original `pi-autofix/plan.md` discussion. That transcript is background only. The prototype’s useful precedents are independent review, bounded failure excerpts, isolated patch validation and a real Docker smoke check. Its shell orchestration, Actions artifacts and environment-only job state are not requirements.

- [GitHub webhook failures](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries) and [pull request API](https://docs.github.com/en/rest/pulls/pulls): confirm current delivery, permissions and draft support during onboarding.
- [pg-boss transaction adapters](https://github.com/timgit/pg-boss/blob/master/docs/api/adapters.md): verify the pinned release with a rollback test.
- [Agentless](https://arxiv.org/abs/2407.01489), [SpecRover](https://haifengruan.com/assets/pdf/specrover_icse25.pdf), [patch correctness](https://arxiv.org/abs/2503.15223) and [agent-generated tests](https://arxiv.org/abs/2602.07900): motivation for focused investigation and complementary checks, not proof that more agents improve this product. Use M8 to test that assumption.
