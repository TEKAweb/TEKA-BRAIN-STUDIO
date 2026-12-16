#!/usr/bin/env bash
# E2E smoke test — starts the Studio backend and exercises the release-critical
# path, including the lifecycle/retention behaviors introduced 2026-12-16.
#
#   TEKA_BRAIN_PATH=/path/to/TEKA-BRAIN bash scripts/smoke.sh            # REAL
#   SMOKE_MODE=demo bash scripts/smoke.sh                                # DEMO
#
# Notes:
# - runs from a bare checkout (no pip install needed; PYTHONPATH is set here)
# - DEMO mode hides brain-src/ and points TEKA_BRAIN_PATH at /nonexistent so the
#   probe result is honest (the Studio never fakes REAL mode)
set -euo pipefail

HOST=127.0.0.1
PORT=${SMOKE_PORT:-8799}
BASE="http://$HOST:$PORT/api/v1"
DATA_DIR=$(mktemp -d /tmp/teka-smoke.XXXX)
SERVER_PID=""
STASHED_BRAIN=""

cleanup() {
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  if [[ -n "$STASHED_BRAIN" ]]; then mv "$STASHED_BRAIN" brain-src 2>/dev/null || true; fi
}
trap cleanup EXIT

echo "== starting backend (mode: ${SMOKE_MODE:-real}) =="
export PYTHONPATH="$PWD/backend${PYTHONPATH:+:$PYTHONPATH}"
if [[ "${SMOKE_MODE:-real}" == "demo" ]]; then
  if [[ -d brain-src ]]; then mv brain-src /tmp/teka-smoke-brain-src && STASHED_BRAIN=/tmp/teka-smoke-brain-src; fi
  TEKA_BRAIN_PATH=/nonexistent TEKA_STUDIO_DATA="$DATA_DIR" \
    python3 -m uvicorn teka_studio.app:app --host "$HOST" --port "$PORT" >/tmp/teka-smoke-uvicorn.log 2>&1 &
else
  TEKA_STUDIO_DATA="$DATA_DIR" \
    python3 -m uvicorn teka_studio.app:app --host "$HOST" --port "$PORT" >/tmp/teka-smoke-uvicorn.log 2>&1 &
fi
SERVER_PID=$!
for _ in $(seq 1 40); do
  curl -sf "$BASE/system/health" >/dev/null 2>&1 && break
  sleep 0.5
done

MODE=$(curl -s "$BASE/system/health" | python3 -c 'import json,sys; print(json.load(sys.stdin)["mode"])')
echo "mode: $MODE"
LIMITS=$(curl -s "$BASE/system/capabilities" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("max_sessions:", d["limits"]["max_sessions"], "| probes:", sum(1 for v in d["probes"].values() if v), "/", len(d["probes"]), "| mode:", d["mode"])')
echo "capabilities: $LIMITS"

if [[ "$MODE" == "demo" ]]; then
  META=$(curl -s "$BASE/demo/meta" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("demo events:", d.get("event_count"), "| brain:", d.get("meta", {}).get("brain_release"), "| available:", d.get("available"))')
  echo "demo: $META"
  echo "DEMO SMOKE PASSED"
  exit 0
fi

SID=$(curl -s -X POST "$BASE/sessions" -H 'Content-Type: application/json' -d '{"max_steps":40}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["session_id"])')
echo "session: $SID"

curl -s -X POST "$BASE/sessions/$SID/step" -H 'Content-Type: application/json' -d '{"steps":2}' \
| python3 -c '
import json, sys
d = json.load(sys.stdin)
step = [e for e in d["events"] if e["kind"] == "cognitive.step"][-1]["data"]
print("step ok | decision:", step["decision"]["source"], "| state:", step["state"], "| memory:", step["memory_after"])'

curl -s "$BASE/sessions/$SID/events?since_seq=0" \
| python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["oldest_seq"] == 1 and d["lifetime_emitted"] == d["last_seq"], "retention fields wrong"
print("events ok | last_seq:", d["last_seq"], "| oldest:", d["oldest_seq"], "| lifetime:", d["lifetime_emitted"])'

curl -s "$BASE/sessions/$SID/metrics" | python3 -c '
import json, sys
m = json.load(sys.stdin)
assert "retention" in m and "event_retention" in m, "retention blocks missing"
print("metrics ok | retention note present:", bool(m["retention"]["note"]))'

curl -s "$BASE/sessions" | python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["details"][0]["state"] == "active", "lifecycle state missing"
print("lifecycle ok | state:", d["details"][0]["state"], "| stats:", {k: d["stats"][k] for k in ("live","created_total","close_failed_total")})'

STATE=$(curl -s -X DELETE "$BASE/sessions/$SID" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["state"])')
echo "delete ok | state: $STATE"

# after a DELETE the session is gone from the registry → sequential access is 404
# (a 409 "session is closed" occurs on the close/step RACE — covered by tests)
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/sessions/$SID/step" -H 'Content-Type: application/json' -d '{"steps":1}')
[[ "$CODE" == "404" ]] || { echo "FAIL: expected 404 after delete, got $CODE"; exit 1; }
echo "post-delete access ok | HTTP 404 (gone, not faked)"

echo "REAL SMOKE PASSED"
