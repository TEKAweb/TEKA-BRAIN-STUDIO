# API Examples — TEKA-BRAIN Studio v0.1

Minimal working examples against a locally running backend
(`python -m uvicorn teka_studio.app:app` → `http://127.0.0.1:8741`).
All bodies and responses are JSON; every listed behavior is implemented and
covered by `backend/tests/` (see `docs/TROUBLESHOOTING.md` for failure
semantics).

## 0. Is a real Brain connected?

```bash
curl -s http://127.0.0.1:8741/api/v1/system/capabilities | python3 -m json.tool | head -12
# "mode": "real"        ← a real Brain was probed and loaded
# "mode": "demo"        ← no Brain / failed probes — check "failures"
# "limits": { ... }     ← bounded-resource report (sessions, buffers, caps)
# "session_stats": { "live": 0, "max_sessions": 16, ... }
```

## 1. One cognitive step, inspected

```bash
SID=$(curl -s -X POST http://127.0.0.1:8741/api/v1/sessions \
      -H 'Content-Type: application/json' \
      -d '{"max_steps": 200, "seed": 20260314}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["session_id"])')

curl -s -X POST http://127.0.0.1:8741/api/v1/sessions/$SID/step \
     -H 'Content-Type: application/json' -d '{"steps": 1}' \
| python3 -c '
import json, sys
d = json.load(sys.stdin)
step = [e for e in d["events"] if e["kind"] == "cognitive.step"][-1]["data"]
print("state:", step["state"], "decision:", step["decision"]["source"],
      "action:", step["decision"]["action"], "reward:", step["step_result"]["reward"])
print("snapshot.state:", d["snapshot"]["state"], "| memory:", d["snapshot"]["memory"])'
```

Every `cognitive.step` carries the full step envelope (perception, working memory,
associations, knowledge, plan, decision trace, arbitration when it ran, stage
timings) — see `docs/EVENT_CONTRACT.md` §4. Fields marked `derived: true` with a
`decision_origin_note` are the ONLY adapter-derived values; everything else is read
from the running Brain.

## 2. Run a full episode

```bash
curl -s -X POST http://127.0.0.1:8741/api/v1/sessions/$SID/episode | \
  python3 -c 'import json,sys; s=json.load(sys.stdin)["episode_summary"]; \
  print("episode", s["episode"], "return", s["return"], "steps", s["steps"], "success", s["success"])'
```

## 3. Memory inspection (read-only, from the real stores)

```bash
curl -s "http://127.0.0.1:8741/api/v1/sessions/$SID/memory/episodic?limit=5" | head -c 400; echo
curl -s "http://127.0.0.1:8741/api/v1/sessions/$SID/memory/working" | python3 -m json.tool | head -8
curl -s "http://127.0.0.1:8741/api/v1/sessions/$SID/decisions?limit=10" | \
  python3 -c 'import json,sys; d=json.load(sys.stdin); print("sources:", d["counts"])'
curl -s "http://127.0.0.1:8741/api/v1/sessions/$SID/metrics" | \
  python3 -c 'import json,sys; m=json.load(sys.stdin); \
  print("episodes:", m["episodes"], "success_rate:", m["success_rate"], \
        "wilson95:", m["success_rate_wilson_ci"], "retention:", m["retention"]["episodes_total"])'
```

## 4. Event stream (WebSocket) with resume

```python
import asyncio, json, websockets   # pip install websockets (client only)

async def main():
    sid = "s-…"  # from step 1
    async with websockets.connect(
        f"ws://127.0.0.1:8741/api/v1/sessions/{sid}/events/stream?since_seq=0"
    ) as ws:
        while True:
            ev = json.loads(await ws.recv())
            if ev["kind"] == "stream.synced":
                print("synced at", ev["last_seq"], "gap:", ev["gap"])
            elif ev["kind"] == "stream.truncated":
                print("DROPPED", ev["data"]["dropped_total"],
                      "→ re-sync from", ev["data"]["resume_from_seq"])
            elif ev["kind"] == "session.closed":
                print("server closed the stream"); break
            else:
                print(ev["seq"], ev["origin"], ev["kind"])

asyncio.run(main())
```

Control frames (`stream.synced`, `stream.ping`, `stream.truncated`,
`session.closed`) never carry an event `seq` (`seq: null`) — ignore them for
resume bookkeeping. REST resume after a gap:
`GET /api/v1/sessions/{id}/events?since_seq=<resume_from_seq>` (response includes
`oldest_seq` so you can detect when even the ring buffer can no longer serve you —
the JSONL file is then the complete record).

## 5. Reproducible multi-arm experiment

```bash
curl -s -X POST http://127.0.0.1:8741/api/v1/experiments \
  -H 'Content-Type: application/json' -d '{
    "name": "wm-guard-ablation",
    "question": "does the working-memory guard change time-to-90%?",
    "base": {"max_steps": 120, "seed": 11},
    "arms": [
      {"label": "full"},
      {"label": "no-wm-guard", "wm_guard": false}
    ],
    "seeds": [11, 23, 47],
    "episodes": 40, "eval_episodes": 20
  }' | python3 -c '
import json, sys
r = json.load(sys.stdin)
for arm in r["arms"]:
    s = arm["summary"]
    print(arm["label"], "| train", s["train_success_rate_mean"],
          "| eval", s["eval_success_rate_mean"],
          "| eps→90%", s["episodes_to_0.9_mean"],
          "| seeds≥90%", s["seeds_reached_0.9"], "/", len(arm["seeds"]),
          "| wilson95(seed-level)", s["wilson_ci_train_success"])
print("id:", r["id"], "| brain:", r["brain_version"], r["brain_release"])'
```

Export: `GET /api/v1/experiments/{id}?format=csv` (one row per arm×seed).
A second concurrent experiment gets **409** (serialization is deliberate).

## 6. Lifecycle: list, reset, close

```bash
curl -s http://127.0.0.1:8741/api/v1/sessions | python3 -m json.tool
# {"sessions": ["s-…"], "details": [{"id": "s-…", "state": "active", ...}], "stats": {...}}
curl -s -X POST http://127.0.0.1:8741/api/v1/sessions/$SID/reset \
     -H 'Content-Type: application/json' -d '{"keep_memory": true}'
curl -s -X DELETE http://127.0.0.1:8741/api/v1/sessions/$SID
# → {"closed": "s-…", "state": "closed", "error": null}   (idempotent; 404 if unknown)
```

After a DELETE, operations on that id return **409** ("session is closed") and live
WebSocket clients receive a `session.closed` frame followed by a clean close.

## 7. Demo dataset (recorded real run — clearly labeled)

```bash
curl -s http://127.0.0.1:8741/api/v1/demo/meta | python3 -m json.tool | head -12
# meta includes brain_version / brain_release / generated_by / config — a real
# recorded TEKA-BRAIN run, never live, never fabricated.
```
