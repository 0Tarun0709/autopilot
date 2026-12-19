# Autopilot

Autopilot will turn eligible issues into verified draft pull requests for human
review. M0 provides the local development setup, first policy check, and
database and queue foundation. M1 takes signed GitHub deliveries through
eligibility to a pending run and one issue acknowledgment. It does not
execute repository code or publish PRs. M2 adds a separate offline coupon
workflow. See [plan.md](plan.md) for progress.

## Local setup

Use Node.js 26.13.0 (see `.nvmrc`; with nvm, run `nvm install`).
With that Node version active, install and use pnpm 11.9.0:

```sh
npm install --global pnpm@11.9.0
pnpm install --frozen-lockfile
```

After installing dependencies, these checks run offline without credentials,
Docker, or a database:

```sh
pnpm build
pnpm lint
pnpm format:check
pnpm test
```

## Local PostgreSQL

With Docker and Compose running, cache the pinned PostgreSQL image once:

```sh
docker compose pull postgres
```

Then run `pnpm test:integration`. Each invocation starts an isolated database
on an ephemeral loopback port, applies the SQL migration, rolls it back,
reapplies it, and tests commit and rollback against real PostgreSQL. It
supplies its own `DATABASE_URL` and removes the test container and volume on
exit. It does not pull images or use credentials for external services.

To migrate a persistent local development database instead:

```sh
test -f .env || cp .env.example .env
docker compose up -d --wait postgres
printf 'DATABASE_URL=postgresql://autopilot:local-dev-only@%s/autopilot\n' "$(docker compose port postgres 5432)"
```

Copy the printed line into `.env`, replacing the blank `DATABASE_URL`, then
run `pnpm db:migrate`. Refresh the URL if Compose assigns a new port. Keep
`.env` local and ignored; update the tracked `.env.example` when adding settings. Use
`pnpm db:rollback` to undo the latest migration (the initial down migration
drops the `runs` table and its data). Use `docker compose down` to stop the
local database without deleting its volume.

### Database and queue

PostgreSQL 18.7 (image pinned by digest), `pg` 8.23.1, `pg-boss` 12.43.0,
and `node-pg-migrate` 9.0.1 are pinned. Domain migrations are versioned
`.sql` files with explicit `-- Up Migration` and `-- Down Migration` sections.
pg-boss manages its own schema.

A single `pg` client inserts the run and passes that same client to pg-boss
via its `db.executeSql` adapter. The transaction commits both writes, or
rolls both back if enqueueing fails or later work throws. The queue payload
contains only the run ID.

## GitHub webhook intake

`pnpm test:integration` exercises this workflow locally with signed synthetic
fixtures and a fake GitHub adapter. No GitHub credentials or writes are needed.

For an explicitly authorized development installation, configure a GitHub App
with **Metadata: read**, **Issues: read/write**, and **Contents: read** only.
Subscribe to installation, installation repositories, issues, and issue comment
events. Do not grant Contents or Pull Requests write access. The M1 worker
requests repository-scoped tokens for metadata and issues only.

After `pnpm build` and `pnpm db:migrate`, fill in `.env` and run the two entry
points. Both load `.env` automatically; exported variables take precedence.
For the private key, put the PEM inside quotes with its line breaks intact:

| Command             | Environment variables                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm start:api`    | `DATABASE_URL`, `GITHUB_WEBHOOK_SECRET`                                                         |
| `pnpm start:worker` | `DATABASE_URL`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PEM), `GITHUB_BOT_USER_ID` (numeric) |

The API listens on loopback at `POST http://127.0.0.1:3000/webhooks/github`.
Use an authorized HTTPS ingress for an actual App, and never commit secrets.
Enable the installation and repository in the local scope tables only after
onboarding. Webhooks can disable scope but never grant or restore it.

A `bug` issue opened by a current writer or admin, an `autopilot` label
applied by one, or their exact `@autopilot fix` issue comment can create one
pending run. The worker re-reads current GitHub facts and ignores bots and PR
comments. Closing an issue or revoking scope cancels pending work. M1 stops at
persisting the pending run and acknowledging it; there is no coding dispatch.

The worker recovers the acknowledgment by checking the bot author and stable
marker, then uses the same comment ID for edits. If creation was attempted but
no matching comment can be found, it stops rather than risks a duplicate.
Check the issue and persisted intent before manually reconciling.

## Offline workflow

Run `pnpm test:e2e` with the pinned PostgreSQL image cached. It starts a
disposable database, explicitly opts synthetic runs into the coupon workflow,
and kills and restarts a separate fixture worker. The recording publisher
writes only to the local `recorded_drafts` table. No model, repository code,
GitHub credentials, or GitHub writes are involved. The webhook worker cannot
dispatch these tasks.

## Local Docker sandbox

Cache the pinned BusyBox image once, then run the sandbox tests offline:

```sh
docker pull busybox@sha256:ab3c17bffe320906cb217e1ef8d840a2c188a4a133b53216f6f10acb6360981d
pnpm test:sandbox
```

Set `SANDBOX_PROVIDER=docker` in `.env` (see `.env.example`), then run
`pnpm build && pnpm sandbox:preflight`. The preflight checks the pinned image
and read-only workspace before any engineering dispatch is wired. A missing
or unsupported provider fails without fallback. The webhook worker does not
use this setting. For trusted JavaScript fixtures, cache an operator-approved
Node 24 Alpine image and set `SANDBOX_DOCKER_IMAGE=node@sha256:...` to its
exact digest. Re-run preflight and use that same digest for dispatch and
verification. `pnpm test:sandbox` adds the Node regression when that variable
is exported. Unset it to keep the BusyBox default.

The runner accepts only trusted fixtures. It streams regular files from a
pinned Git commit into a private tmpfs, without mounting the host checkout or
passing through credentials. The tests exercise Docker limits, cancellation,
and cleanup after the host runner process is killed. They do not restart the
Docker daemon or establish a production isolation boundary.

The fixture workflow seals bounded text changes from the container workspace,
then reconstructs the exact tree from the pinned base for independent review
and verification. Review gets a read-only source copy; each verification check
gets a fresh writable copy. Failed checks are compared against the unchanged
base, and timeout or Docker infrastructure failures never count as a pass.
The isolated Docker host restart gate passed on a disposable Ubuntu Lima VM.
To repeat it, use a throwaway Linux host with local Docker Engine, no existing containers, project
dependencies installed, and the pinned image cached. Save evidence on disk that
survives reboot:

```sh
AUTOPILOT_DISPOSABLE_HOST=yes sh scripts/test-sandbox-reboot.sh prepare "$HOME/autopilot-reboot-state"
# After prepare succeeds, reboot the disposable host immediately.
# Once Docker is ready, run from the same checkout:
AUTOPILOT_DISPOSABLE_HOST=yes sh scripts/test-sandbox-reboot.sh verify "$HOME/autopilot-reboot-state"
```

The script does not reboot the host. It rejects a different daemon, an
unchanged boot ID, or a reboot too slow to distinguish cleanup from fixture
timeout. Verification also runs `pnpm test:sandbox`. Use a fresh state path
for each trial. Never run this on a shared daemon.

## Local Pi fixture probe

Set `AUTOPILOT_LOCAL_PROVIDER`, `AUTOPILOT_LOCAL_MODEL`, and
`AUTOPILOT_LOCAL_PORT` in `.env` (see `.env.example`). `AUTOPILOT_LOCAL_API_KEY`
is optional for an authenticated local endpoint. With the model cached, start
Ollama on loopback with cloud disabled and run the opt-in test:

```sh
# In a separate terminal; use the port configured in .env.
OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1 ollama serve
```

```sh
pnpm build
AUTOPILOT_TEST_LOCAL_PI=1 node --env-file=.env --test dist/test/engines/pi/local-fixture.test.js
```

This probe can read one pinned synthetic file in Docker; it cannot edit code
or publish. The OpenAI and Anthropic API key settings remain unused.

### Optional Pi Codex sign-in for engineering fixtures

Sign in through Pi (`/login openai-codex`). For an authorized fixture run, set
`AUTOPILOT_ENGINEERING_MODEL_SOURCE=pi-codex` and `AUTOPILOT_CODEX_MODEL` to
an exact model ID. `AUTOPILOT_PI_AUTH_PATH` can point to Pi's private auth file
when it lives outside Pi's default agent directory. Do not copy tokens into
`.env`. Pi's SDK manages OAuth refresh in that file; it does not load your Pi
settings, skills or extensions into the run.

Only set `AUTOPILOT_CODEX_INCLUDED_USAGE_ONLY=1` after confirming the account
cannot spend paid credits or auto-reload. Autopilot cannot verify those account
settings. New engineering runs count requests without a default request or tool
quota. An explicitly supplied request cap is still enforced. Workers renew live
leases until cancellation or the frozen 30-minute run deadline. Sandbox resource
limits and provider-side limits still apply. The run uses the pinned model over HTTPS with no
retries, API-key fallback or publication. Default tests stay offline.
