# Troubleshooting — TEKA-BRAIN Studio

Every entry below reflects actual verified behavior of this codebase. If you hit a
problem not listed here, check the browser console (frontend) and the uvicorn log
(backend) first — the backend is deliberately noisy about *honest* failures
(cleanup failures, probe failures) and silent about nothing.

## The Brain is not detected (Studio runs in DEMO mode)

**Symptoms:** `GET /api/v1/system/capabilities` → `"mode": "demo"`,
`brain_available: false`, Settings page says "brain not detected".

**Fixes, in order of likelihood:**
1. `TEKA_BRAIN_PATH` must point to a **checkout** of `TEKAweb/TEKA-BRAIN` (the
   directory that contains `teka_brain/`), not to a parent directory:
   ```bash
   git clone https://github.com/TEKAweb/TEKA-BRAIN.git
   TEKA_BRAIN_PATH=$PWD/TEKA-BRAIN python -m uvicorn teka_studio.app:app --port 8741
   ```
2. Autodetection also accepts a `brain-src/` directory next to the Studio repo, or an
   installed `teka_brain` package. The capabilities endpoint lists **which** probes
   failed and why (`failures` map) — read it, it names the missing module.
3. Python ≥ 3.11 is required; numpy must be importable (the Brain depends on it).
4. The Studio **never fakes REAL mode**. If probes fail, demo mode with the failure
   list is the honest result, not a bug.

## Tests silently skip Brain tests

`pytest backend/tests` skips 34 tests when no Brain is found. That is by design
(declared skips, never hidden failures). To run the full suite:
```bash
export TEKA_BRAIN_PATH=/path/to/TEKA-BRAIN   # or create ./brain-src symlink
python -m pytest backend/tests
```
Note: the suite runs from a **bare checkout** — no `pip install -e` required
(the test harness inserts `backend/` into `sys.path` itself; an earlier version
needed the editable install, which masked a path bug — fixed 2026-12-16).

## HTTP 429 "session limit reached"

The registry is capped (`TEKA_STUDIO_MAX_SESSIONS`, default 16). The Studio **refuses
rather than evicts** — close sessions you no longer watch:
```bash
curl -X DELETE http://127.0.0.1:8741/api/v1/sessions/<id>
```
Terminal-state sessions are purged automatically on the next create.

## HTTP 409 "session is closed"

The session was deleted or the server is shutting down. Closed sessions cannot be
stepped or snapshotted (deterministic lifecycle, no use-after-close). Create a new
session. If you see `close_failed` in a snapshot or in `session_stats`, the store
close itself errored — the error text is included in `close_error` and in
`GET /api/v1/sessions` → `stats.cleanup_failures`.

## HTTP 503 "session build failed … incompatible"

Import probes passed but the Brain's interface does not match what the adapter
expects (version drift). Check `capabilities.probes` — and check which Brain version
you cloned; Studio is validated against `teka_brain 0.4.1` (TEK01.4.1).

## HTTP 409 on `POST /api/v1/experiments`

One experiment runs at a time (`TEKA_STUDIO_MAX_CONCURRENT_EXPERIMENTS`, default 1)
because experiments execute real episodes on real stacks. Retry when the current run
finishes; results land in `data/experiments/` and survive the wait.

## The live stream banner says "stream offline — REST sync active"

The WebSocket dropped (network blip, laptop sleep, proxy timeout). The frontend
reconnects with capped exponential backoff (≤5 attempts) and resyncs from the last
received sequence; meanwhile every step/episode REST response carries its events, so
**no data is lost while offline** — the banner just tells you the push channel is
down. If the server was restarted, the old session is gone: create a new one.

## The banner says "⚠ N events dropped for this client"

You left a tab backgrounded while a long experiment/soak ran; the server's bounded
per-client queue overflowed (by design — a slow client must never block cognition).
The frontend **automatically re-fetched the missing window** via
`GET /api/v1/sessions/{id}/events?since_seq=…`. The complete record is always in
`data/sessions/<id>/events.jsonl`.

## Steps get slower the longer a session runs

Measured and documented in `docs/PERFORMANCE.md` (bottleneck #1): the Brain's
`get_events` has no id cursor, so polling cost grows with `event_log` size.
Mitigation: reset (keep memory) or start a fresh session for long runs. Long-session
memory growth (~7.4 KB/step, Brain-owned decision traces) is documented there too.

## Port 8741 already in use

`TEKA_STUDIO_PORT=… python -m uvicorn teka_studio.app:app --port $TEKA_STUDIO_PORT`.
The Vite dev proxy targets `127.0.0.1:8741` — if you change the port, update
`frontend/vite.config.ts` or use the built frontend (backend serves `frontend/dist`
when present).

## Frontend shows DEMO although the Brain is connected

Check the "force demo mode" toggle in Settings (persisted in localStorage) — it
overrides REAL mode by explicit user choice.

## Regenerating the demo dataset

```bash
TEKA_BRAIN_PATH=/path/to/TEKA-BRAIN python3 scripts/generate_demo_dataset.py \
  --episodes 80 --seed 20260314
```
This re-records a **real** run through the same adapter (80 episodes take ~1 min).
The dataset embeds its provenance; `pytest -k demo` verifies integrity.

## Determinism caveats

Same seed + same machine + same versions → bit-identical trajectories (verified).
Cross-machine bit-exactness is **not** guaranteed (OpenBLAS dispatch — documented in
the Brain's E12 forensics). Experiments record brain version/release, Python and
platform so you can compare like with like.
