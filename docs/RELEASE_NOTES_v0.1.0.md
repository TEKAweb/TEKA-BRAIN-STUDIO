# Release Notes — TEKA-BRAIN Studio v0.1.0 (draft, untagged)

**Status:** prepared on branch `audit-remediation`. Merging, tagging and publishing
require explicit authorization (nothing is merged or published automatically).

## What this release is

A local-first **cognitive observatory** for [TEKAweb/TEKA-BRAIN](https://github.com/TEKAweb/TEKA-BRAIN)
(`teka_brain` 0.4.1 / TEK01.4.1): it drives the real 14-stage cognitive loop through a
read-only adapter and lets you watch, step, inspect, replay-record, and experiment —
with every displayed value traceable to a recorded event (`origin: brain | adapter`,
`derived` flags, per-store confidence semantics). Offline. No LLM, no GPU, no telemetry.
It is explicitly **not** an AI demo: missing information renders as *unavailable*, and
the "Uncertainty & Limits" panel documents what the Brain cannot do.

## Highlights

- Real-mode GridWorld, Memory Explorer (7 stores), Decision Inspector with full
  arbitration anatomy, Event Timeline with JSON/CSV export, Experiment Lab
  (multi-arm ablations, Wilson CIs, seeds), recorded-real demo dataset with embedded
  provenance.
- Event contract v0.1 (experimental): two-origin envelopes, monotonic `seq`,
  bounded buffers, honest provenance ledger.
- Strict-TS frontend, typed Pydantic backend, zero outbound network I/O, loopback
  binding by default.

## New in this release (reliability & instrumentation round, 2026-12-16)

- **Deterministic session lifecycle** — explicit states (`starting → active → closing
  → closed | close_failed`), idempotent close that joins in-flight Brain work, 409
  on closed-session use, 429 instead of silent eviction at the session cap
  (`TEKA_STUDIO_MAX_SESSIONS`), observable cleanup failures (recorded, never
  swallowed), `session.closed` stream frame + clean server-side WS close.
- **WebSocket reliability** — replay+sync with gap flag, bounded per-client queues,
  `stream.truncated` notices carrying cumulative `dropped_total` +
  `resume_from_seq`, frontend auto-reconnect with REST re-sync and visible
  drop banners; ordering and multi-client behavior under test.
- **Transparent retention** — ring-buffer counters (`lifetime_emitted` vs `retained`
  vs `dropped_from_buffer`), capped adapter lists with visible discard counts,
  `/metrics` + snapshots report lifetime vs window; JSONL remains the complete record.
- **Performance measurements** (`docs/PERFORMANCE.md`, `scripts/perf_probe.py`) —
  step p50 1.2 ms; 4 concurrent sessions at 518 steps/s aggregate; two documented,
  measured bottlenecks (Brain `get_events` cursor gap; Brain-owned trace memory
  growth) with mitigations — no core patches.
- **QA depth** — 52 backend tests green with the Brain (18 pass + 34 declared skips
  without), including a dedicated lifecycle/WebSocket/retention suite
  (`test_reliability.py`); REAL and DEMO end-to-end smoke scripts
  (`scripts/smoke.sh`); suite verified to run from a bare checkout.
- **Docs** — `API_EXAMPLES.md`, `TROUBLESHOOTING.md`, expanded contract
  (lifecycle §7, backpressure §6), architecture lifecycle section, honest limitations
  in the README.

## Known limitations (read before relying on it)

1. Experimental contract: the Brain has no native event API yet — everything is
   adapter-assembled over public APIs and may change until the Brain adopts a contract.
2. Wall layouts / start / goal are fixed Brain-side (custom walls not possible without
   core changes — documented, not faked).
3. Per-step polling cost grows with session length (no `get_events` id cursor in the
   Brain — measured; mitigate via session reset; upstream request filed).
4. Long-lived sessions grow in memory (Brain-owned decision traces ~7.4 KB/step
   measured); adapter-owned lists are capped and the discards are visible.
5. Same-runtime same-seed trajectories are bit-identical; cross-machine bit-exactness
   is not guaranteed (OpenBLAS dispatch).
6. Local-first single-user tool: no authentication — do not expose beyond loopback.
7. One experiment at a time (deliberate serialization); session cap 16.

## Upgrade / install

See the README quick start. From a bare checkout:
`pip install -e "backend/[dev]"` (tests also run without it), clone the Brain,
`TEKA_BRAIN_PATH=…` (or `./brain-src`), `uvicorn teka_studio.app:app --port 8741`,
frontend `npm ci && npm run dev` (or `npm run build` for single-origin serving).

## Verification record (this exact tree)

| Check | Command | Result |
| --- | --- | --- |
| Backend suite (Brain present) | `TEKA_BRAIN_PATH=… python -m pytest backend/tests` | **52 passed** |
| Backend suite (Brain absent) | `python -m pytest backend/tests` | **18 passed, 34 skipped** (declared) |
| Frontend strict build | `cd frontend && npm ci && npm run build` | clean (`tsc -b` + Vite) |
| REAL smoke | `TEKA_BRAIN_PATH=… bash scripts/smoke.sh` | PASSED (lifecycle, retention fields, 404-after-delete) |
| DEMO smoke | `SMOKE_MODE=demo bash scripts/smoke.sh` | PASSED (honest demo, 11,298 recorded events) |
| Performance probe | `python3 scripts/perf_probe.py` | recorded in `docs/PERFORMANCE.md` |
| Brain integrity | `git -C <brain> status` | byte-identical (zero core changes) |

## Checklist for the maintainer (before tagging)

- [ ] Review this branch; merge to `main` (explicit authorization required)
- [ ] Add 2–3 screenshots (Live Cognition, GridWorld, Decision Inspector) to the README
- [ ] `git tag v0.1.0` + GitHub release with these notes
- [ ] Point the README badge/links at the release tag
- [ ] Announce with the honest framing: *an inspection tool for a real cognitive
      architecture — not a demonstration of intelligence*
