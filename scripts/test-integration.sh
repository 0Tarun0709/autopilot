#!/bin/sh
# Exercise migrations and queue transactions on a disposable Compose database.
set -eu

scratch=$(mktemp -d)
project="autopilot-test-$(basename "$scratch" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
rmdir "$scratch"

# Scope every Compose operation to this test invocation.
compose() {
  docker compose -p "$project" -f compose.yaml "$@"
}

# Remove test resources while preserving the test exit status.
cleanup() {
  status=$?
  trap - EXIT
  compose down --volumes || exit 1
  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose up --detach --wait --wait-timeout 90 --pull never
address=$(compose port postgres 5432)
export DATABASE_URL="postgresql://autopilot:local-dev-only@$address/autopilot"
pnpm db:migrate
# Verify reversible migrations before exercising the freshly reapplied schema.
for migration in migrations/*.sql; do
  pnpm db:rollback
done
tables=$(compose exec -T postgres psql -XAt -v ON_ERROR_STOP=1 \
  -U autopilot -d autopilot -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'pgmigrations'")
if [ -n "$tables" ]; then
  printf '%s\n' 'Down migrations left domain tables behind' >&2
  exit 1
fi
pnpm db:migrate
node --test "${1:-dist/integration/**/*.integration.js}"
