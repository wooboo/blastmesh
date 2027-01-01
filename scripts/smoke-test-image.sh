#!/usr/bin/env bash
# Starts an image, waits until its health check passes and compares the version.
# Usage: scripts/smoke-test-image.sh <web|probe> <image> <expected version> [<commit, web only>]
set -euo pipefail

kind=$1 image=$2 expected=$3 commit=${4:-}
[[ $kind == web && -n $commit ]] && expected+=" $commit"
case $kind in
  web) port=3000 ;;
  probe) port=3001 ;;
  *) echo "unknown image kind: $kind" >&2; exit 2 ;;
esac

container=$(docker run --detach --health-interval=2s "$image")
trap 'docker rm --force --volumes "$container" >/dev/null' EXIT

health=starting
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

actual=$(docker exec "$container" node -e \
  "fetch('http://127.0.0.1:$port/healthz').then(r => r.json()).then(b => console.log([b.version, b.commit].filter(Boolean).join(' ')))")
if [[ $actual != "$expected" ]]; then
  echo "$kind reports version $actual instead of $expected" >&2
  exit 1
fi
echo "$kind $actual is healthy on $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")"
