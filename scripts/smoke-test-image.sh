#!/usr/bin/env bash
# Starts an image, waits until its health check passes and compares the version.
# For web, runs against both SQLite and PostgreSQL 18 and verifies that a stop leaves
# the last check in the database and a second start on PostgreSQL succeeds.
# Usage: scripts/smoke-test-image.sh <web|probe> <image> <expected version> [<commit, web only>]
set -euo pipefail

kind=$1 image=$2 expected=$3 commit=${4:-}
[[ $kind == web && -n $commit ]] && expected+=" $commit"
case $kind in
  web) port=3000 ;;
  probe) port=3001 ;;
  *) echo "unknown image kind: $kind" >&2; exit 2 ;;
esac

containers=()
network=""
cleanup() {
  for c in "${containers[@]}"; do
    docker rm --force --volumes "$c" >/dev/null 2>&1 || true
  done
  if [[ -n $network ]]; then
    docker network rm "$network" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

wait_healthy() {
  local c=$1 label=$2 health=starting running=true
  for _ in $(seq 60); do
    health=$(docker inspect --format '{{.State.Health.Status}}' "$c")
    running=$(docker inspect --format '{{.State.Running}}' "$c")
    [[ $health == healthy || $running == false ]] && break
    sleep 1
  done
  if [[ $health != healthy ]]; then
    echo "$label did not become healthy ($health)" >&2
    docker logs "$c" >&2
    exit 1
  fi
}

check_version() {
  local c=$1 label=$2 actual
  actual=$(docker exec "$c" node -e \
    "fetch('http://127.0.0.1:$port/healthz').then(r => r.json()).then(b => console.log([b.version, b.commit].filter(Boolean).join(' ')))")
  if [[ $actual != "$expected" ]]; then
    echo "$label reports version $actual instead of $expected" >&2
    exit 1
  fi
  echo "$actual"
}

post_probe_check() {
  local c=$1
  docker exec "$c" node -e "
    fetch('http://127.0.0.1:$port/api/v1/nodes/core-ledger/probe-status', {
      method: 'POST',
      headers: {
        authorization: 'Bearer smoke-test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        statusTag: 'probe.status.up',
        managedTags: ['probe.status.up', 'probe.status.degraded', 'probe.status.down'],
        customFields: { 'probe.result.latency_ms': 42 },
      }),
    }).then(async (r) => {
      if (!r.ok) {
        console.error('probe-status failed:', r.status, await r.text());
        process.exit(1);
      }
    });
  "
}

suffix="$$"
arch=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")

# 1. Default run (probe, or web on SQLite).
run_args=(--detach --name "blastmesh-test-smoke-${kind}-${suffix}" --health-interval=2s)
if [[ $kind == web ]]; then
  run_args+=(--env BLASTMESH_API_TOKEN=smoke-test-token --volume /data)
fi
container=$(docker run "${run_args[@]}" "$image")
containers+=("$container")

wait_healthy "$container" "$kind"
actual=$(check_version "$container" "$kind")

if [[ $kind == web ]]; then
  post_probe_check "$container"
  docker stop "$container" >/dev/null
  # Reads a copy of the database file alone, as a backup of a stopped container would.
  docker run --rm --name "blastmesh-test-smoke-sqlite-verify-${suffix}" --volumes-from "$container" "$image" node -e "
    require('fs').copyFileSync('/data/blastmesh.db', '/tmp/copy.db');
    const db = require('better-sqlite3')('/tmp/copy.db');
    if (!db.prepare('SELECT 1 FROM checks WHERE value = 42').get()) {
      console.error('the last check is missing from the SQLite database file after a stop');
      process.exit(1);
    }
  "
  echo "web (sqlite) $actual is healthy on $arch"

  # 2. PostgreSQL 18 run: own network, startup guard, flush on stop, and second start.
  network="blastmesh-test-smoke-net-${suffix}"
  docker network create "$network" >/dev/null

  pg_container="blastmesh-test-smoke-pg-${suffix}"
  docker run --detach --name "$pg_container" --network "$network" --network-alias postgres \
    --env POSTGRES_USER=blastmesh \
    --env POSTGRES_PASSWORD=blastmesh \
    --env POSTGRES_DB=blastmesh \
    postgres:18-alpine >/dev/null
  containers+=("$pg_container")

  pg_ready=false
  for _ in $(seq 60); do
    # Over TCP, because the image first starts a temporary server that only has a socket.
    if docker exec "$pg_container" pg_isready -h 127.0.0.1 -U blastmesh -d blastmesh >/dev/null 2>&1; then
      pg_ready=true
      break
    fi
    sleep 1
  done
  if [[ $pg_ready != true ]]; then
    echo "postgres:18-alpine did not become ready" >&2
    docker logs "$pg_container" >&2
    exit 1
  fi

  pg_url="postgresql://blastmesh:blastmesh@postgres:5432/blastmesh"

  # Refuses to start on PostgreSQL without SESSION_SECRET (exit code 1).
  set +e
  no_secret_out=$(docker run --rm --name "blastmesh-test-smoke-nosecret-${suffix}" \
    --network "$network" \
    --env "DATABASE_URL=$pg_url" \
    "$image" 2>&1)
  no_secret_rc=$?
  set -e
  if [[ $no_secret_rc -ne 1 || $no_secret_out != *SESSION_SECRET* ]]; then
    echo "web without SESSION_SECRET exited with $no_secret_rc instead of 1 and a reason" >&2
    echo "$no_secret_out" >&2
    exit 1
  fi

  # First start on empty PostgreSQL database.
  web_pg1="blastmesh-test-smoke-web-pg1-${suffix}"
  docker run --detach --name "$web_pg1" --network "$network" --health-interval=2s \
    --env "DATABASE_URL=$pg_url" \
    --env SESSION_SECRET=smoke-test-session-secret \
    --env BLASTMESH_API_TOKEN=smoke-test-token \
    "$image" >/dev/null
  containers+=("$web_pg1")

  wait_healthy "$web_pg1" "web (postgresql first start)"
  actual_pg1=$(check_version "$web_pg1" "web (postgresql first start)")
  post_probe_check "$web_pg1"
  docker stop "$web_pg1" >/dev/null

  pg_check=$(docker exec "$pg_container" psql -U blastmesh -d blastmesh -tAc "SELECT count(*) FROM checks WHERE value = 42")
  if [[ $pg_check != "1" ]]; then
    echo "the last check is missing from PostgreSQL after a stop (count=$pg_check)" >&2
    exit 1
  fi

  # Second start against the already-migrated and seeded PostgreSQL database.
  web_pg2="blastmesh-test-smoke-web-pg2-${suffix}"
  docker run --detach --name "$web_pg2" --network "$network" --health-interval=2s \
    --env "DATABASE_URL=$pg_url" \
    --env SESSION_SECRET=smoke-test-session-secret \
    --env BLASTMESH_API_TOKEN=smoke-test-token \
    "$image" >/dev/null
  containers+=("$web_pg2")

  wait_healthy "$web_pg2" "web (postgresql second start)"
  actual_pg2=$(check_version "$web_pg2" "web (postgresql second start)")
  docker stop "$web_pg2" >/dev/null

  echo "web (postgresql) $actual_pg2 is healthy on $arch"
else
  echo "$kind $actual is healthy on $arch"
fi
