# Autopilot

Autopilot will turn eligible issues into verified draft pull requests for human
review. M0 provides the local development setup, first policy check, and
database and queue foundation. See [plan.md](plan.md) for progress.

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
docker compose up -d --wait postgres
export DATABASE_URL="postgresql://autopilot:local-dev-only@$(docker compose port postgres 5432)/autopilot"
pnpm db:migrate
```

`DATABASE_URL` points the migration runner at PostgreSQL. The URL above is
only for local development; keep any real credentials out of Git. Use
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
