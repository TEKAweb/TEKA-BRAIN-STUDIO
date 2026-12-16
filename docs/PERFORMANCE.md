# TEKA-BRAIN Studio — Performance & Stability Measurements

**Recorded:** 2026-12-16 · **Method:** `scripts/perf_probe.py` — drives the **real**
`teka_brain 0.4.1` (TEK01.4.1) through the public Studio adapter; every number below is
from one recorded run on the audit sandbox (Linux x86_64, Python 3.12.16, shared
container — absolute values are environment-specific, ratios and growth behavior are
the meaningful part). Re-run it yourself:

```bash
TEKA_BRAIN_PATH=/path/to/TEKA-BRAIN python3 scripts/perf_probe.py
```

## Results (recorded run)

| Probe | Result |
| --- | --- |
| Session create (cold stack build) | p50 **1.5 ms**, max 7.7 ms (5 sessions) |
| Single step (fresh session, steps 1–100) | p50 **1.21 ms**, p95 1.67 ms, max 3.38 ms |
| Soak: 60 episodes (7,878 steps, 110,653 events lifetime) | **43.8 s** (≈1.37 eps/s; ≈5.6 ms/step average incl. episode-end stages) |
| RSS growth over the soak | **+58 MB** (55.6 → 113.6 MB) |
| Full ring-buffer replay (20,000 events) | **4.1 ms** |
| 4 concurrent sessions stepping in parallel | 120 steps in 0.23 s (**518 steps/s aggregate**), 0 errors |
| 3 repeated small experiments (8 eps × 1 arm) | 0.56 / 0.45 / 0.55 s, RSS +4.3 MB total (stable) |

## What is healthy

- **Step latency is interactive-grade**: a cognitive step (all 14 stages, event
  emission, brain-event polling, JSONL write) costs ~1.2 ms at p50 early in a session.
- **Concurrency is safe and flat**: 4 sessions in parallel reached 518 steps/s aggregate
  with zero errors (per-session thread confinement holds; SQLite per-session stores do
  not contend).
- **Experiments do not leak**: repeated real-episode runs are time-stable and
  RSS-stable (each arm/seed stack is torn down in `finally`).
- **Retention is bounded and honest**: the ring buffer held exactly 20,000 of 110,653
  lifetime events (`dropped_from_buffer: 90653` — reported, not hidden); metrics
  windows are reported separately (mission 3.3).

## Known bottleneck #1 — brain-event polling cost grows with session length

**Measured:** early-session step p50 ≈ 1.2 ms vs ≈ 5.6 ms/step average during the
60-episode soak (the Brain's `event_log` grows by several rows per step).

**Root cause (verified in Brain source):** the adapter polls new Brain events with
`MemoryStore.get_events(limit=1000)` (`teka_brain/memory/store.py`). That query is
`SELECT * FROM event_log ORDER BY ts DESC LIMIT ?` — there is **no id-based cursor**
parameter, so once the log exceeds 1000 rows every poll transfers/sorts a 1000-row
window regardless of how many rows are actually new.

**Why the Studio does not patch it:** `get_events(since_id=…)` is a Brain-core API
change. Studio never modifies TEKA-BRAIN core (non-negotiable rule). The adapter
already transfers only *new* rows downstream (`_last_brain_event_id` dedup); the
excess cost is inside the Brain's query.

**Mitigations today (documented, not hidden):**
1. For long observation runs, `POST /reset` (keep_memory) or start a fresh session
   periodically; the JSONL record of closed sessions remains fully queryable.
2. Interactive inspection sessions (typical use) stay far below the regime where this
   matters — minutes of stepping cost milliseconds per step.

**Upstream request (proposed, not implemented):** a `since_id` cursor on
`MemoryStore.get_events` would restore flat ~1.2 ms/step for arbitrarily long
sessions. Filed in RISK_REGISTER (R13).

## Known bottleneck #2 — long-lived session RSS growth (quantified R12)

The soak showed **+58 MB over 60 episodes (~7.4 KB/step)**. The dominant term is the
Brain-owned `CognitiveDecisionPolicy.traces` / arbitration trace memory — the adapter
deliberately never caps or mutates Brain-owned lists (capping would falsify the
decision-history metrics the Decision Inspector shows). Adapter-owned mirrors ARE
capped with visible counters (`session_list_cap`, default 20,000; discards reported in
snapshot + `/metrics`). Practical guidance: for multi-hundred-episode sessions, export
or note the JSONL path and restart the session; memory then returns to baseline.

## WebSocket fan-out

Covered by the reliability suite (`backend/tests/test_reliability.py`): replay+sync,
two-client broadcast, ordering, overflow with `stream.truncated` notices, disconnect
cleanup, and server-initiated `session.closed` — all executed against the real
session/adapter stack in CI-style runs rather than estimated here.
