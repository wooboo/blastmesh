#!/usr/bin/env bash
# Validates deploy/kubernetes on a throwaway kind cluster with PostgreSQL 18.
# Usage: scripts/test-kubernetes.sh <web image> <probe image>
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <web image> <probe image>" >&2
  exit 2
fi

web_image=$1
probe_image=$2
repo_root=$(cd "$(dirname "$0")/.." && pwd)
kind_node_image="${KIND_NODE_IMAGE:-kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5}"
cluster_name="blastmesh-test-k8s-$$"
ns="blastmesh-test"
api_token="k8s-test-api-token"

for bin in kind kubectl docker; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "missing required tool: $bin" >&2
    exit 1
  fi
done

workdir=$(mktemp -d "${TMPDIR:-/tmp}/blastmesh-test-k8s.XXXXXX")
export KUBECONFIG="$workdir/kubeconfig"
bg_pids=()
cluster_created=false
start_ts=$(date +%s)

log() {
  local elapsed=$(( $(date +%s) - start_ts ))
  printf '[k8s-test +%3ds] %s\n' "$elapsed" "$*"
}

dump_diagnostics() {
  echo "=== Kubernetes diagnostics (namespace: $ns) ===" >&2
  kubectl -n "$ns" get pods,deployments,svc,endpointslices,pdb -o wide >&2 || true
  echo "--- Events ---" >&2
  kubectl -n "$ns" get events --sort-by=.lastTimestamp >&2 || true
  for pod in $(kubectl -n "$ns" get pods -o jsonpath='{.items[*].metadata.name}' 2>/dev/null || true); do
    echo "--- Logs: $pod ---" >&2
    kubectl -n "$ns" logs "$pod" --all-containers --tail=80 >&2 || true
    kubectl -n "$ns" logs "$pod" --all-containers --previous --tail=40 2>/dev/null >&2 || true
  done
}

cleanup() {
  local rc=$?
  set +e
  if [[ $rc -ne 0 && $cluster_created == true ]]; then
    dump_diagnostics
  fi
  for pid in "${bg_pids[@]}"; do
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
  done
  if [[ $cluster_created == true ]]; then
    kind delete cluster --name "$cluster_name" >/dev/null 2>&1 || true
  fi
  rm -rf "$workdir"
  exit "$rc"
}
trap cleanup EXIT

format_kustomize_image() {
  local target_name=$1 ref=$2 new_name tag_or_digest
  if [[ $ref == *@* ]]; then
    new_name=${ref%%@*}
    tag_or_digest="digest: ${ref#*@}"
  else
    local last_slash=${ref##*/}
    if [[ $last_slash == *:* ]]; then
      new_name=${ref%:*}
      tag_or_digest="newTag: \"${ref##*:}\""
    else
      new_name=$ref
      tag_or_digest='newTag: "latest"'
    fi
  fi
  printf '  - name: %s\n    newName: %s\n    %s\n' "$target_name" "$new_name" "$tag_or_digest"
}

poller_pid=""
start_traffic_poller() {
  local out_file=$1
  kubectl -n "$ns" exec client -- rm -f /tmp/stop-poller
  kubectl -n "$ns" exec client -- node -e '
    const fs = require("node:fs");
    const http = require("node:http");
    const url = new URL("http://blastmesh-web:3000/api/v1/nodes");
    let total = 0, ok = 0, failed = 0;
    const errors = [];
    const reqOnce = () => new Promise((resolve) => {
      const req = http.request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
        agent: false,
        timeout: 5000,
        headers: { connection: "close" },
      }, (res) => {
        res.resume();
        res.on("end", () => {
          total++;
          if (res.statusCode === 200) {
            ok++;
          } else {
            failed++;
            if (errors.length < 20) errors.push({ ts: new Date().toISOString(), status: res.statusCode });
          }
          resolve();
        });
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", (err) => {
        total++;
        failed++;
        if (errors.length < 20) errors.push({ ts: new Date().toISOString(), error: err.code || err.message });
        resolve();
      });
      req.end();
    });
    const worker = async () => {
      while (!fs.existsSync("/tmp/stop-poller")) {
        await reqOnce();
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    Promise.all([worker(), worker(), worker(), worker()]).then(() => {
      process.stdout.write(JSON.stringify({ total, ok, failed, errors }) + "\n");
    });
  ' > "$out_file" &
  poller_pid=$!
  bg_pids+=("$poller_pid")
}

stop_traffic_poller() {
  local pid=$1 out_file=$2 label=$3
  kubectl -n "$ns" exec client -- touch /tmp/stop-poller
  wait "$pid"
  local summary
  summary=$(cat "$out_file")
  log "$label traffic: $summary"
  node -e '
    const s = JSON.parse(process.argv[1]);
    if (s.total < 20) {
      console.error("too few requests recorded:", s);
      process.exit(1);
    }
    if (s.failed > 0) {
      console.error("failed requests to Service:", JSON.stringify(s));
      process.exit(1);
    }
  ' "$summary"
}

ready_endpoints_count() {
  kubectl -n "$ns" get endpointslices -l kubernetes.io/service-name=blastmesh-web -o json | node -e '
    const list = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    let ready = 0;
    for (const slice of list.items || []) {
      for (const ep of slice.endpoints || []) {
        if (ep.conditions && ep.conditions.ready === true) ready++;
      }
    }
    console.log(ready);
  '
}

log "creating kind cluster $cluster_name ($kind_node_image)"
kind create cluster --name "$cluster_name" --image "$kind_node_image" --kubeconfig "$KUBECONFIG" >/dev/null
cluster_created=true

log "loading images into kind: $web_image, $probe_image"
kind load docker-image "$web_image" "$probe_image" --name "$cluster_name" >/dev/null

kubectl create namespace "$ns" >/dev/null

log "starting PostgreSQL 18, fake ntfy, and in-cluster client"
kubectl -n "$ns" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: postgres-data
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: postgres
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: postgres
  template:
    metadata:
      labels:
        app: postgres
    spec:
      containers:
        - name: postgres
          image: postgres:18-alpine
          env:
            - name: POSTGRES_USER
              value: blastmesh
            - name: POSTGRES_PASSWORD
              value: blastmesh
            - name: POSTGRES_DB
              value: blastmesh
          ports:
            - containerPort: 5432
          volumeMounts:
            - name: data
              mountPath: /var/lib/postgresql
          readinessProbe:
            exec:
              command: ["pg_isready", "-h", "127.0.0.1", "-U", "blastmesh", "-d", "blastmesh"]
            periodSeconds: 2
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: postgres-data
---
apiVersion: v1
kind: Service
metadata:
  name: postgres
spec:
  selector:
    app: postgres
  ports:
    - port: 5432
      targetPort: 5432
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: fake-ntfy
spec:
  replicas: 1
  selector:
    matchLabels:
      app: fake-ntfy
  template:
    metadata:
      labels:
        app: fake-ntfy
    spec:
      containers:
        - name: fake-ntfy
          image: ${web_image}
          imagePullPolicy: IfNotPresent
          command:
            - node
            - -e
            - |
              const http = require("node:http");
              const deliveries = [];
              http.createServer((req, res) => {
                if (req.method === "GET" && req.url === "/healthz") {
                  res.writeHead(200, { "content-type": "text/plain" }).end("ok\n");
                  return;
                }
                if (req.method === "GET" && req.url === "/deliveries") {
                  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(deliveries));
                  return;
                }
                if (req.method === "POST") {
                  let raw = "";
                  req.on("data", (c) => { raw += c; });
                  req.on("end", () => {
                    try {
                      deliveries.push({ ...JSON.parse(raw), receivedAt: new Date().toISOString() });
                      res.writeHead(200, { "content-type": "application/json" }).end("{}");
                    } catch (err) {
                      res.writeHead(400).end(String(err));
                    }
                  });
                  return;
                }
                res.writeHead(404).end();
              }).listen(8080, "0.0.0.0");
          ports:
            - containerPort: 8080
          readinessProbe:
            httpGet:
              path: /healthz
              port: 8080
            periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: fake-ntfy
spec:
  selector:
    app: fake-ntfy
  ports:
    - port: 8080
      targetPort: 8080
---
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  containers:
    - name: client
      image: ${web_image}
      imagePullPolicy: IfNotPresent
      command: ["sh", "-c", "trap 'exit 0' TERM INT; while true; do sleep 60; done"]
EOF

kubectl -n "$ns" rollout status deployment/postgres --timeout=120s >/dev/null
kubectl -n "$ns" rollout status deployment/fake-ntfy --timeout=90s >/dev/null
kubectl -n "$ns" wait --for=condition=Ready pod/client --timeout=90s >/dev/null

# 1. Strict server-side validation, startup, HTTP and ping probe checks.
log "step 1: strict server-side validation of deploy/kubernetes"
kubectl -n "$ns" apply --dry-run=server --validate=strict -k "$repo_root/deploy/kubernetes" >/dev/null

log "step 1: applying Secret and deploy/kubernetes manifests with test images"
kubectl -n "$ns" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: blastmesh
type: Opaque
stringData:
  DATABASE_URL: postgresql://blastmesh:blastmesh@postgres:5432/blastmesh
  SESSION_SECRET: k8s-test-session-secret-0123456789abcdef
  BLASTMESH_API_TOKEN: ${api_token}
  BLASTMESH_SEED: "false"
  NTFY_URL: http://fake-ntfy:8080/k8s-ops
  ALERT_INTERVAL_SECONDS: "1"
  ALERT_GRACE_SECONDS: "0"
  ALERT_RECOVERY_SECONDS: "0"
  BLASTMESH_PUBLIC_URL: https://blastmesh.example.com
EOF

mkdir -p "$workdir/overlay"
cp -R "$repo_root/deploy/kubernetes" "$workdir/overlay/base"
{
  cat <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

resources:
  - base

images:
EOF
  format_kustomize_image "ghcr.io/wooboo/blastmesh-web" "$web_image"
  format_kustomize_image "ghcr.io/wooboo/blastmesh-probe" "$probe_image"
  cat <<'EOF'
patches:
  - target:
      kind: Deployment
      name: blastmesh-web
    patch: |-
      - op: add
        path: /spec/template/spec/containers/0/imagePullPolicy
        value: IfNotPresent
  - target:
      kind: Deployment
      name: blastmesh-probe
    patch: |-
      - op: add
        path: /spec/template/spec/containers/0/imagePullPolicy
        value: IfNotPresent
      - op: add
        path: /spec/template/spec/containers/0/env/-
        value:
          name: PROBE_INTERVAL_MS
          value: "2000"
EOF
} > "$workdir/overlay/kustomization.yaml"

kubectl -n "$ns" apply --validate=strict -k "$workdir/overlay" >/dev/null
kubectl -n "$ns" rollout status deployment/blastmesh-web --timeout=120s >/dev/null
kubectl -n "$ns" rollout status deployment/blastmesh-probe --timeout=120s >/dev/null

# Pods are ready a moment before the node routes the Service to them.
kubectl -n "$ns" exec client -- node -e '
  const deadline = Date.now() + 30000;
  const ask = async () => {
    const ok = await fetch("http://blastmesh-web:3000/healthz").then((r) => r.ok, () => false);
    if (ok) return;
    if (Date.now() > deadline) { console.error("the Service does not answer"); process.exit(1); }
    setTimeout(ask, 250);
  };
  ask();
'

# Confirm probe never receives database credentials.
probe_pod=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=probe -o jsonpath='{.items[0].metadata.name}')
if kubectl -n "$ns" exec "$probe_pod" -- env | grep -qE '^(DATABASE_URL|SESSION_SECRET)='; then
  echo "probe pod unexpectedly received DATABASE_URL or SESSION_SECRET" >&2
  exit 1
fi

fake_ntfy_ip=$(kubectl -n "$ns" get pod -l app=fake-ntfy -o jsonpath='{.items[0].status.podIP}')
log "step 1: verifying HTTP and ICMP ping probe results (ping target $fake_ntfy_ip)"
kubectl -n "$ns" exec client -- node -e '
  const base = "http://blastmesh-web:3000";
  const headers = {
    authorization: "Bearer " + process.argv[1],
    "content-type": "application/json",
  };
  const pingIp = process.argv[2];
  async function createNode(body) {
    const res = await fetch(base + "/api/v1/nodes", { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error("createNode " + body.slug + " failed: " + res.status + " " + await res.text());
  }
  async function main() {
    await createNode({
      slug: "k8s-http-target",
      name: "K8s HTTP Target",
      team: "platform",
      customFields: { "probe.http.url": "http://fake-ntfy:8080/healthz" },
    });
    await createNode({
      slug: "k8s-ping-target",
      name: "K8s Ping Target",
      team: "platform",
      customFields: { "probe.icmp.host": pingIp },
    });
    const deadline = Date.now() + 30000;
    let lastHttp = null, lastPing = null;
    while (Date.now() < deadline) {
      const [r1, r2] = await Promise.all([
        fetch(base + "/api/v1/nodes/k8s-http-target", { headers }),
        fetch(base + "/api/v1/nodes/k8s-ping-target", { headers }),
      ]);
      lastHttp = await r1.json();
      lastPing = await r2.json();
      const httpOk = (lastHttp.tags || []).includes("probe.status.up") && lastHttp.customFields?.["probe.result.kind"] === "http";
      const pingOk = (lastPing.tags || []).includes("probe.status.up") && lastPing.customFields?.["probe.result.kind"] === "icmp";
      if (httpOk && pingOk) {
        console.log("HTTP and ICMP ping checks reported up:", {
          httpLatency: lastHttp.customFields["probe.result.latency_ms"],
          pingLatency: lastPing.customFields["probe.result.latency_ms"],
        });
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.error("Timed out waiting for HTTP and ping checks:", { lastHttp, lastPing });
    process.exit(1);
  }
  main().catch((err) => { console.error(err); process.exit(1); });
' "$api_token" "$fake_ntfy_ip"

# 2. Pod deletion under continuous traffic while components go down and alert.
log "step 2: deleting one web pod while traffic runs and 6 components go down"
kubectl -n "$ns" exec client -- node -e '
  const base = "http://blastmesh-web:3000";
  const headers = {
    authorization: "Bearer " + process.argv[1],
    "content-type": "application/json",
  };
  (async () => {
    for (let i = 1; i <= 6; i++) {
      const res = await fetch(base + "/api/v1/nodes", {
        method: "POST",
        headers,
        body: JSON.stringify({ slug: `alert-comp-${i}`, name: `Alert Comp ${i}`, team: "ops" }),
      });
      if (!res.ok) throw new Error("create alert-comp-" + i + ": " + res.status + " " + await res.text());
    }
  })().catch((err) => { console.error(err); process.exit(1); });
' "$api_token"

step2_out="$workdir/step2-traffic.json"
start_traffic_poller "$step2_out"
step2_pid=$poller_pid
victim_pod=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=web -o jsonpath='{.items[0].metadata.name}')

for i in 1 2 3 4 5 6; do
  kubectl -n "$ns" exec client -- node -e '
    const slug = process.argv[2];
    fetch(`http://blastmesh-web:3000/api/v1/nodes/${slug}/probe-status`, {
      method: "POST",
      headers: { authorization: "Bearer " + process.argv[1], "content-type": "application/json" },
      body: JSON.stringify({
        statusTag: "probe.status.down",
        managedTags: ["probe.status.up", "probe.status.degraded", "probe.status.down"],
        autoCreateTag: { name: "Probe Down", description: "Down", color: "#ef4444", lineWidth: 4, lineStyle: "solid" },
      }),
    }).then(async (r) => {
      if (!r.ok) { console.error("probe-status failed", slug, r.status, await r.text()); process.exit(1); }
    });
  ' "$api_token" "alert-comp-${i}"
  if [[ $i -eq 2 ]]; then
    log "step 2: deleting web pod $victim_pod"
    kubectl -n "$ns" delete pod "$victim_pod" --wait=false >/dev/null
  fi
  sleep 1
done

kubectl -n "$ns" wait --for=delete "pod/$victim_pod" --timeout=120s >/dev/null
kubectl -n "$ns" rollout status deployment/blastmesh-web --timeout=120s >/dev/null
stop_traffic_poller "$step2_pid" "$step2_out" "step 2 (pod delete)"

log "step 2: verifying all 6 alerts arrived and nothing remains unsent in PostgreSQL"
kubectl -n "$ns" exec client -- node -e '
  async function main() {
    const expected = ["Alert Comp 1", "Alert Comp 2", "Alert Comp 3", "Alert Comp 4", "Alert Comp 5", "Alert Comp 6"];
    const deadline = Date.now() + 45000;
    let deliveries = [];
    while (Date.now() < deadline) {
      const res = await fetch("http://fake-ntfy:8080/deliveries");
      deliveries = await res.json();
      const text = deliveries.map((d) => `${d.title}\n${d.message}`).join("\n");
      const missing = expected.filter((name) => !text.includes(name));
      if (missing.length === 0) {
        const seqs = new Set(deliveries.map((d) => d.sequence_id));
        console.log(`all 6 components alerted (${deliveries.length} deliveries, ${seqs.size} unique sequence_id)`);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.error("missing alerts after timeout:", deliveries);
    process.exit(1);
  }
  main().catch((err) => { console.error(err); process.exit(1); });
'

unsent_ok=false
for _ in $(seq 15); do
  unsent=$(kubectl -n "$ns" exec deploy/postgres -- psql -U blastmesh -d blastmesh -tAc "SELECT count(*) FROM alert_deliveries WHERE status != 'sent'")
  if [[ $unsent == "0" ]]; then
    unsent_ok=true
    break
  fi
  sleep 1
done
if [[ $unsent_ok != true ]]; then
  echo "unsent deliveries remain in database: $unsent" >&2
  exit 1
fi

# 3. Rolling restart without failed requests or empty Service endpoints.
log "step 3: rollout restart of blastmesh-web under continuous traffic"
step3_out="$workdir/step3-traffic.json"
start_traffic_poller "$step3_out"
step3_pid=$poller_pid
ep_flag="$workdir/stop-ep-watch"
ep_out="$workdir/ep-min.txt"
(
  min_ep=999
  samples=0
  while [[ ! -f $ep_flag ]]; do
    cnt=$(ready_endpoints_count)
    samples=$((samples + 1))
    if (( cnt < min_ep )); then min_ep=$cnt; fi
    sleep 0.25
  done
  printf '%s %s\n' "$min_ep" "$samples" > "$ep_out"
) &
ep_pid=$!
bg_pids+=("$ep_pid")

kubectl -n "$ns" rollout restart deployment/blastmesh-web >/dev/null
kubectl -n "$ns" rollout status deployment/blastmesh-web --timeout=120s >/dev/null
# Keep traffic running until the old pods finish preStop and terminate completely.
for _ in $(seq 60); do
  pod_count=$(kubectl -n "$ns" get pods -l app.kubernetes.io/component=web --no-headers | wc -l)
  if (( pod_count == 2 )); then
    break
  fi
  sleep 0.5
done

touch "$ep_flag"
wait "$ep_pid"
stop_traffic_poller "$step3_pid" "$step3_out" "step 3 (rollout restart)"
read -r min_ep ep_samples < "$ep_out"
log "step 3: minimum ready endpoints during rollout = $min_ep ($ep_samples samples)"
if (( min_ep < 1 )); then
  echo "Service endpoints became empty during rollout restart" >&2
  exit 1
fi

# 4. PostgreSQL scaled to 0 and back: no restarts on web or probe, both become ready again.
log "step 4: scaling PostgreSQL to 0 and verifying no pod restarts"
web_pods_before=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=web -o jsonpath='{range .items[*]}{.metadata.name}:{.metadata.uid}{"\n"}{end}' | sort)
probe_pod_before=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=probe -o jsonpath='{.items[0].metadata.name}:{.items[0].metadata.uid}')

kubectl -n "$ns" scale deployment/postgres --replicas=0 >/dev/null
kubectl -n "$ns" wait --for=delete pod -l app=postgres --timeout=60s >/dev/null

outage_start=$(date +%s)
# Wait for web pods to report unready while /livez still answers 200.
unready_ok=false
for _ in $(seq 30); do
  ready_web=$(ready_endpoints_count)
  if [[ $ready_web == "0" ]]; then
    unready_ok=true
    break
  fi
  sleep 1
done
if [[ $unready_ok != true ]]; then
  echo "web pods stayed ready while PostgreSQL was scaled to 0" >&2
  exit 1
fi

web_pod_ip=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=web -o jsonpath='{.items[0].status.podIP}')
livez_status=$(kubectl -n "$ns" exec client -- node -e 'fetch(`http://${process.argv[1]}:3000/livez`).then((r) => console.log(r.status))' "$web_pod_ip")
if [[ $livez_status != "200" ]]; then
  echo "/livez returned $livez_status instead of 200 during database outage" >&2
  exit 1
fi

# Hold the outage for 45s so a misconfigured /healthz liveness probe would restart pods.
elapsed_outage=$(( $(date +%s) - outage_start ))
if (( elapsed_outage < 45 )); then
  sleep $(( 45 - elapsed_outage ))
fi
probe_pod_ip=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=probe -o jsonpath='{.items[0].status.podIP}')
probe_healthz=$(kubectl -n "$ns" exec client -- node -e 'fetch(`http://${process.argv[1]}:3001/healthz`).then((r) => console.log(r.status))' "$probe_pod_ip")
log "step 4: during outage web /livez=$livez_status, probe /healthz=$probe_healthz"

log "step 4: scaling PostgreSQL back to 1 and checking recovery"
kubectl -n "$ns" scale deployment/postgres --replicas=1 >/dev/null
kubectl -n "$ns" rollout status deployment/postgres --timeout=120s >/dev/null

# Wait until both web pods and the probe pod are Ready again.
for _ in $(seq 60); do
  web_ready=$(kubectl -n "$ns" get deployment blastmesh-web -o jsonpath='{.status.readyReplicas}')
  probe_ready=$(kubectl -n "$ns" get deployment blastmesh-probe -o jsonpath='{.status.readyReplicas}')
  if [[ ${web_ready:-0} == "2" && ${probe_ready:-0} == "1" ]]; then
    break
  fi
  sleep 1
done
if [[ ${web_ready:-0} != "2" || ${probe_ready:-0} != "1" ]]; then
  echo "deployments did not recover after PostgreSQL returned (web=${web_ready:-0}, probe=${probe_ready:-0})" >&2
  exit 1
fi

web_pods_after=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=web -o jsonpath='{range .items[*]}{.metadata.name}:{.metadata.uid}{"\n"}{end}' | sort)
probe_pod_after=$(kubectl -n "$ns" get pod -l app.kubernetes.io/component=probe -o jsonpath='{.items[0].metadata.name}:{.items[0].metadata.uid}')
if [[ $web_pods_before != "$web_pods_after" || $probe_pod_before != "$probe_pod_after" ]]; then
  echo "pods were recreated during PostgreSQL outage" >&2
  exit 1
fi

restarts=$(kubectl -n "$ns" get pods -l app.kubernetes.io/name=blastmesh -o jsonpath='{range .items[*]}{.metadata.name}={.status.containerStatuses[0].restartCount}{"\n"}{end}')
log "step 4: restart counts after outage:"
echo "$restarts"
if echo "$restarts" | grep -qv '=0$'; then
  echo "one or more BlastMesh containers restarted during PostgreSQL outage" >&2
  exit 1
fi

healthz_status=$(kubectl -n "$ns" exec client -- node -e 'fetch("http://blastmesh-web:3000/healthz").then((r) => console.log(r.status))')
if [[ $healthz_status != "200" ]]; then
  echo "Service /healthz returned $healthz_status after recovery" >&2
  exit 1
fi

log "all Kubernetes checks passed"
