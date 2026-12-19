#!/bin/sh
# Two-phase M3 gate. Use only on a disposable Linux host with local Docker Engine.
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(uname -s)" = Linux ] || fail 'This check requires a disposable Linux host.'
[ "${AUTOPILOT_DISPOSABLE_HOST:-}" = yes ] || fail 'Confirm the host is disposable with AUTOPILOT_DISPOSABLE_HOST=yes.'
[ "$#" -eq 2 ] || fail 'Usage: sh scripts/test-sandbox-reboot.sh prepare|verify /absolute/path/to/state'
state=$2
case "$state" in /*) ;; *) fail 'Use an absolute state path on persistent disk.' ;; esac
[ -z "${DOCKER_CONTEXT:-}" ] || fail 'Unset DOCKER_CONTEXT before running this check.'
export DOCKER_HOST=unix:///var/run/docker.sock
boot=$(tr -d '\n' </proc/sys/kernel/random/boot_id)
host=$(tr -d '\n' </etc/machine-id)
[ -n "$host" ] || fail 'Expected a persistent Linux machine ID.'
daemon=$(docker info --format '{{.ID}}')
[ -n "$daemon" ] || fail 'Expected a persistent Docker Engine ID.'

case "$1" in
  prepare)
    [ ! -e "$state" ] || fail 'State already exists; choose a fresh path.'
    containers=$(docker ps -aq)
    [ -z "$containers" ] || fail 'The disposable daemon must have no existing containers.'
    pnpm build
    scratch=$(mktemp -d)
    runner=''
    trap '[ -z "$runner" ] || kill -KILL "$runner" 2>/dev/null || true; rm -rf "$scratch"' EXIT
    git -C "$scratch" init -q
    printf '%s\n' 'reboot fixture' >"$scratch/fixture"
    git -C "$scratch" add fixture
    git -C "$scratch" -c user.name=Fixture -c user.email=fixture@example.invalid \
      -c core.hooksPath=/dev/null commit -qm fixture
    revision=$(git -C "$scratch" rev-parse HEAD)
    node --input-type=module - "$scratch" "$revision" <<'JS' &
import { runFixture } from './dist/src/sandbox/local.js';
const [, , cwd, commit] = process.argv;
await runFixture({ cwd, commit, command: 'touch reboot-ready; sleep 60', seconds: 30 });
JS
    runner=$!
    id=''
    for attempt in 1 2 3 4 5; do
      id=$(docker ps --no-trunc -q --filter label=org.autopilot.fixture=v1)
      if [ -n "$id" ] && docker exec "$id" test -f /work/reboot-ready; then break; fi
      id=''
      sleep 1
    done
    [ -n "$id" ] || fail 'The fixture never reached its ready marker.'
    kill -KILL "$runner"
    wait "$runner" 2>/dev/null || true
    runner=''
    started=$(docker inspect --format '{{.State.StartedAt}}' "$id")
    [ "$(docker inspect --format '{{.State.Running}}' "$id")" = true ] || fail 'The fixture exited before reboot.'
    (umask 077; set -C; printf '%s\n' "$boot" "$id" "$started" "$host" "$daemon" >"$state")
    sync
    # The operator invokes the reboot separately; verify rejects late shutdowns.
    printf '%s\n' "Fixture $id is live. Reboot this disposable host now (fixture lifetime: 30 seconds)."
    ;;
  verify)
    {
      IFS= read -r old_boot
      IFS= read -r id
      IFS= read -r started
      IFS= read -r old_host
      IFS= read -r old_daemon
    } <"$state"
    [ "$host" = "$old_host" ] && [ "$daemon" = "$old_daemon" ] || fail 'Use the same host and Docker Engine after reboot.'
    [ "$boot" != "$old_boot" ] || fail 'Host has not rebooted.'
    # Linux boot time is rounded to seconds; reject trials that could have timed out first.
    booted_at=$(awk '$1 == "btime" { print $2 }' /proc/stat)
    started_at=$(date -u -d "$started" +%s)
    elapsed=$((booted_at - started_at))
    [ "$elapsed" -ge 0 ] && [ "$elapsed" -lt 29 ] || fail 'Could not rule out the fixture timing out before reboot; retry.'
    containers=$(docker ps -aq --no-trunc)
    if printf '%s\n' "$containers" | grep -Fxq "$id"; then fail "Fixture survived reboot: $id"; fi
    pnpm test:sandbox
    printf '%s\n' "M3 restart gate passed: fixture $id is absent after a Linux reboot."
    ;;
  *) fail 'Expected prepare or verify.' ;;
esac
