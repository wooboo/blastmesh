#!/usr/bin/env bash
# Starts an image, waits until its health check passes and compares the version.
# For web, also verifies that pending checks are flushed to SQLite on SIGTERM.
# Usage: scripts/smoke-test-image.sh <web|probe> <image> <expected version> [<commit, web only>]
set -euo pipefail

kind=$1 image=$2 expected=$3 commit=${4:-}
[[ $kind == web && -n $commit ]] && expected+=" $commit"
case $kind in
  web) port=3000 ;;
  probe) port=3001 ;;
  *) echo "unknown image kind: $kind" >&2; exit 2 ;;
esac

run_args=(--detach --health-interval=2s)
if [[ $kind == web ]]; then
  run_args+=(-e BLASTMESH_API_TOKEN=smoke-test-token)
fi
container=$(docker run "${run_args[@]}" "$image")
trap 'docker rm --force --volumes "$container" >/dev/null' EXIT

wait_healthy() {
  local health=starting running=true
  for _ in $(seq 60); do
    health=$(docker inspect --format '{{.State.Health.Status}}' "$container")
    running=$(docker inspect --format '{{.State.Running}}' "$container")
    [[ $health == healthy || $running == false ]] && break
    sleep 1
  done
  if [[ $health != healthy ]]; then
    echo "$kind did not become healthy ($health)" >&2
    docker logs "$container" >&2
    exit 1
  fi
}

wait_healthy

actual=$(docker exec "$container" node -e \
  "fetch('http://127.0.0.1:$port/healthz').then(r => r.json()).then(b => console.log([b.version, b.commit].filter(Boolean).join(' ')))")
if [[ $actual != "$expected" ]]; then
  echo "$kind reports version $actual instead of $expected" >&2
  exit 1
fi

if [[ $kind == web ]]; then
  docker exec "$container" node -e "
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
  docker stop "$container" >/dev/null
  docker start "$container" >/dev/null
  wait_healthy
  docker exec "$container" node --input-type=module -e "
    import Database from 'better-sqlite3';
    const db = new Database('/data/blastmesh.db', { readonly: true });
    const row = db.prepare('SELECT value FROM checks WHERE value = 42 LIMIT 1').get();
    db.close();
    if (!row) {
      console.error('expected check row to be flushed on shutdown, found none');
      process.exit(1);
    }
  "
fi

echo "$kind $actual is healthy on $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")"
