# TEKA-BRAIN STUDIO — Final Engineering Report

**Date:** 2026-12-16 · **Branch:** `audit-remediation` (see §Commit for exact SHA)
**Scope:** the reliability & instrumentation mission executed on top of the same-day
independent audit (F-1…F-14, all previously fixed). This report is written as an
independent audit of that work: every claim names its source file, its test, and its
remaining limitation. Brain core: `teka_brain 0.4.1` (TEK01.4.1) — verified
byte-identical before and after all work.

---

## 0. Verdict

## **READY TO MERGE**

**Evidence behind the verdict.** (1) All mandated reliability work (lifecycle,
WebSocket, retention) is implemented and each behavior has a passing test — 52
backend tests green with the real Brain, 18 + 34 declared skips without. (2) The
strict-TS frontend builds clean with the new reconnect/truncation/closed handling.
(3) REAL and DEMO end-to-end smokes pass against a running server. (4) Performance
and memory behavior is *measured*, and the two real bottlenecks found are documented
with mitigations instead of hidden. (5) Nothing in the UI or docs claims a capability
the code lacks — the honesty ledger shrank this round (three planned items became
implemented) and grew by exactly zero false entries. (6) The only remaining items are
honest ledger entries and maintainer-side release chores (screenshots, tag), none of
which affect correctness or honesty. "READY TO MERGE" is not "please merge now":
merging remains an explicit maintainer action, per the non-negotiable rules.

---

## 1. Baseline report (mandated before implementation)

| Item | Verified state at start |
| --- | --- |
| Repo | `/audit/studio`, branch `audit-remediation` @ `c53b5f8` == `origin/audit-remediation` (pushed); working tree clean (spurious filemode-only diffs from the sandbox mount; `core.filemode=false` set — zero content diffs, `0 insertions(+)`) |
| Prior round | F-1…F-14 fixed/documented; suite then 33 pass / 19+14 skips; build clean |
| Brain | `/audit/brain` @ `4b6ce40`, `teka_brain.__version__ = "0.4.1"`, `RELEASE = "TEK01.4.1"` |
| Docs re-read | README, AUDIT_REPORT, REMEDIATION_PLAN, ARCHITECTURE, EVENT_CONTRACT (§8 ledger), GRIDWORLD_FEASIBILITY, RISK_REGISTER — current round-1 state, no stale conclusions trusted |
| Known honest gaps | no WS tests; `stream.truncated` documented as planned; silent client drops; `SessionManager` unsynchronized w/ silent eviction; close() `except: pass`; use-after-close → raw 500; unbounded adapter lists (R12, documented not capped); no perf numbers; no reconnect; no truncation UI; no troubleshooting/API docs; no release notes |

Nothing from the round-1 reports was trusted without re-checking against the code;
one round-1 conclusion was **overturned** by this re-check (see §4, finding G-1).

## 2. What was implemented (by mission section)

### 3.1 Session lifecycle — `backend/teka_studio/session.py`, `app.py`, `config.py`
- Explicit lifecycle states `starting → active → closing → closed | close_failed`;
  reported in every snapshot (`state`, `closed_at`, `close_error`) and in
  `GET /api/v1/sessions → details`.
- `CognitiveSession.close()` is **idempotent** (guarded by `_close_once`), emits
  `session.closed` before teardown, closes the SQLite store **on the session thread**,
  and joins in-flight work (`shutdown(wait=True)`) — no use-after-close is possible.
- Cleanup failures are **observable**: `_close_store` exceptions set
  `close_failed` + `close_error` (fault-injection test proves it); `SessionManager`
  records `cleanup_failures` and `close_failed_total`; lifespan shutdown logs every
  non-clean result.
- Use-after-close raises `SessionClosedError` at submit time *and* at execution time
  (a task that races a close fails loudly rather than touching a torn-down store) →
  registered exception handler returns **409**.
- `SessionManager` is thread-safe (`threading.Lock`); the cap
  (`TEKA_STUDIO_MAX_SESSIONS`, default 16) **refuses with 429** instead of silently
  evicting (terminal-state sessions are purged first); create/close counters exposed
  via `stats()`; `DELETE` returns the close result incl. `state`/`error`, 404 when
  unknown.
- Experiments serialized: a second concurrent `POST /api/v1/experiments` gets **409**
  (`TEKA_STUDIO_MAX_CONCURRENT_EXPERIMENTS`, default 1).

### 3.2 WebSocket reliability — `backend/teka_studio/events.py`, `app.py`
- **Truncation notices implemented** (previously "planned"): on per-client queue
  overflow the queue *freezes* for that client, drops are counted cumulatively, and a
  `stream.truncated` control frame (`seq: null`) — carrying `dropped_total` (kept
  up-to-date while the client is behind) and `resume_from_seq` (the first missed seq)
  — is guaranteed to be the **last frame** the slow client reads. The cognitive loop
  is never blocked.
- `stream.synced` now reports `oldest_seq` and a `gap` flag (requested `since_seq`
  predates the ring buffer) — honest initial synchronization.
- Guaranteed `unsubscribe` + clean close in `finally`; server-side close is now an
  event (`session.closed` frame, then close), not silence.
- Subscriber registry moved to a loop-agnostic `threading.Lock` (the old asyncio.Lock
  was constructed off-loop and effectively never guarded anything).

### 3.3 Memory & retention — `events.py`, `session.py`, `memory_api.py`
- Ring buffer introspection: `stats()` exposes `buffer_maxlen`, `retained`,
  `lifetime_emitted`, `dropped_from_buffer`, `oldest_retained_seq`,
  `dropped_for_clients`, `truncation_notices`, `post_close_events`, `subscribers`,
  and JSONL `lines_written`/`write_errors`. `oldest_seq` on the events endpoint lets
  any client detect ring-buffer gaps honestly.
- Adapter-owned lists (`_episode_summaries`, `_decision_records`) are capped
  (`TEKA_STUDIO_SESSION_LIST_CAP`, default 20,000) with visible discard counters;
  snapshots carry a `retention` block and `/metrics` carries `retention` +
  `event_retention`, stating explicitly which window metrics cover and that lifetime
  totals are preserved. Brain-owned `policy.traces` is deliberately **not** mutated.
- Measured under load (`scripts/perf_probe.py`): short session, 60-episode soak,
  4 concurrent sessions, repeated experiments — numbers in §5.

### 4+5 Frontend & scientific integrity — `state/app.tsx`, `ui.tsx`, 3 pages, `types.ts`
- WS client: auto-reconnect (5 attempts, capped exponential backoff, resync from
  `lastSeqRef`), REST backfill of the missed window on `stream.truncated` + amber
  banner (drop is never invisible), `session.closed` → "closed by server" note,
  `StreamStatusBar` on Live Cognition + Timeline announcing degraded states
  (`connecting… / offline — REST sync active`).
- Retention visibility: timeline stat line states the client window vs server ring vs
  complete JSONL; Settings shows lifecycle state, server limits, and session-manager
  stats (created/rejected/closed/cleanup failures).
- Envelope `seq: number | null` with null-safe merge (control frames can never pollute
  event ordering or `lastSeq`).

### 6 Performance — `scripts/perf_probe.py`, `docs/PERFORMANCE.md`
- Real measured numbers (see §5). Two bottlenecks root-caused and **documented, not
  patched**: (1) Brain `get_events` has no id cursor — per-poll cost grows with
  `event_log` size (`ORDER BY ts DESC LIMIT 1000`); (2) Brain-owned decision-trace
  memory growth (~7.4 KB/step measured). Mitigations + upstream request recorded
  (RISK_REGISTER R13/R14).

### 7 Developer experience — `docs/API_EXAMPLES.md`, `docs/TROUBLESHOOTING.md`, `scripts/smoke.sh`
- API examples for every feature (sessions, steps, memory, decisions, metrics,
  WS resume, experiments, lifecycle, demo), verified against implemented behavior.
- Troubleshooting covering real failure modes incl. the new 409/429/503/404 semantics,
  truncation banner meaning, Brain-not-detected workflow, port/proxy notes,
  determinism caveats, demo regeneration.
- `scripts/smoke.sh`: REAL + DEMO end-to-end against a live uvicorn (bare-checkout
  runnable; DEMO hides brain sources so the probe result is honest).

### 8 QA — see §5 below for exact commands and outputs.
### 9 Release engineering — `docs/RELEASE_NOTES_v0.1.0.md` (draft; version
consistency verified: backend package `0.1.0` == `__init__.__version__` == frontend
`package.json`; contract `0.1.0`). Nothing merged, tagged, or published.

### Documentation truthfulness pass
- `EVENT_CONTRACT.md`: `session.closed` added to §3; §6 rewritten as *implemented*
  with the exact slow-client policy; new §7 (lifecycle & retention); §8 ledger
  shrunk honestly (truncation removed from "planned").
- `ARCHITECTURE.md`: new §5 lifecycle/retention/failure-semantics; module table
  updated.
- `RISK_REGISTER.md`: R3 updated (drops no longer silent); R13/R14/R15 added with
  measured evidence.
- `README.md`: doc links added; QA counts updated (52 / 18+34); new limitations
  stated (polling cost growth, memory growth coefficient).
- `AUDIT_REPORT.md` / `REMEDIATION_PLAN.md`: round-2 sections appended with the
  verification record.

## 3. Independent audit of this work (claim → source → test → limitation)

| # | Claim | Implementation | Test that proves it | Remaining limitation |
| --- | --- | --- | --- | --- |
| G-1 | Suite runs from a bare checkout | `tests/*: sys.path` fixed (`parents[1]` = backend, not `backend/backend`) | entire suite executed **without any pip install** (the sandbox had lost the editable install — which is how the latent bug surfaced) | none known; CI still installs the package first (harmless) |
| G-2 | close() is idempotent & joins work | `session.py::close` (`_close_once`, `shutdown(wait=True)`) | `test_lifecycle_states_and_idempotent_close`, `test_concurrent_step_and_delete_are_safe` | deletion of a busy session waits for the in-flight operation (by design; documented) |
| G-3 | Use-after-close is 409, never a crash | `submit/_guarded` raise `SessionClosedError`; handler in `app.py` | `test_use_after_close_raises_session_closed` (direct), post-delete smoke asserts 404 (gone); 409 covers the close/step race class | sequential access after DELETE is **404** (session gone) — 409 is for closed-but-known sessions/races; both documented |
| G-4 | Cap refuses, never evicts | `SessionManager.create` (lock + purge-terminal + `SessionLimitError`) | `test_session_cap_rejects_instead_of_evicting` + 429 handler | none |
| G-5 | Cleanup failures observable | `close_error`/`close_failed` state; manager ledger; shutdown log | `test_close_failure_is_observable_not_silent` (fault injection) | none |
| G-6 | Slow clients are told about drops | `events.py::_push` freeze+notice policy | `test_truncation_notice_on_overflow` (asserts `dropped_total ≥ 40`, `resume_from_seq == last_delivered+1`, marker last) | client may re-read a duplicate notice after catch-up (idempotent re-sync; harmless) |
| G-7 | Stream ordering & multi-client | recorder + WS route | `test_ordering_no_duplicates_when_client_keeps_up`, `test_two_clients_both_receive_live_frames` | WS tests use the in-process TestClient, not a real browser socket |
| G-8 | Server-initiated close is visible | `session.closed` frame + clean close | `test_server_initiated_close_sends_session_closed_frame` | none |
| G-9 | Disconnect frees resources | `finally: unsubscribe + close` | `test_replay_sync_then_live_in_order` (subscriber_count back to 0) | none |
| G-10 | Retention counters truthful | `events.py::stats`, session caps | `test_stats_lifetime_vs_retained`, `test_capped_lists_count_discards` (lifetime totals preserved: 8 episodes done, 5 retained, 3 discarded) | metrics windows shrink when the cap is hit — stated in the response (`note`) |
| G-11 | Frontend reconnects & resyncs | `state/app.tsx::openWs` | strict TS build + backend WS contract tests; visual banner states degradation | reconnect path itself is not unit-tested (no frontend test rig in repo — honest ledger) |
| G-12 | Performance claims | `scripts/perf_probe.py` | one recorded run in `docs/PERFORMANCE.md` | sandbox-shared environment: absolute numbers vary; ratios/growth are the signal |
| G-13 | Brain untouched | — | `git -C <brain> status` clean after `core.filemode=false` (mode-only mount artifact) | none |

**Findings against my own work this round:** G-1 (fixed), an initial truncation
policy that allowed the marker itself to be evicted (caught by the overflow test,
redesigned to freeze+single-notice), a lifecycle-vs-driver `_state` name collision
that briefly made snapshots report `state: 0` (caught by
`test_snapshot_carries_lifecycle_and_retention`, fixed by renaming to
`_lifecycle_state`), and a smoke assertion expecting 409 where the documented
sequential semantics is 404 (fixed the test/expectation, documented both codes).
All four are fixed with the regression tests listed.

## 4. Explicitly incomplete work (honest ledger)

- **Planned (unchanged):** `unavailable_reason` typed field; `trial.summary` kind;
  replay/re-simulation UI — all still documented as not implemented (EVENT_CONTRACT §8).
- **Proposed, not scheduled:** upstream Brain `get_events(since_id=…)` (would make
  long-session polling flat); queued/async experiment runner (current: serialized with
  409); in-app JSONL recording browser; frontend unit-test rig; CI job that
  regenerates + integrity-checks the demo dataset on the pinned seed.
- **Maintainer release chores:** README screenshots; git tag + GitHub release
  (authorization required; not done here by design).
- Not attempted (out of scope by rule): any TEKA-BRAIN core change; any authentication
  layer (local-first tool; exposure beyond loopback is documented as unsafe).

## 5. Test report (exact commands, real outputs)

| # | Command | Output |
| --- | --- | --- |
| 1 | `TEKA_BRAIN_PATH=/…/TEKA-BRAIN python3 -m pytest backend/tests` | **52 passed in 3.98s** |
| 2 | `python3 -m pytest backend/tests` (Brain removed: no env var, `brain-src` moved aside) | **18 passed, 34 skipped in 0.89s** (all skips declared Brain-required) |
| 3 | `cd frontend && npm ci && npm run build` | `✓ built in 1.05s` — `tsc -b` strict, zero errors |
| 4 | `TEKA_BRAIN_PATH=… bash scripts/smoke.sh` | `REAL SMOKE PASSED` — mode real, 20/20 probes, lifecycle `active`, retention fields present, delete → `state: closed`, post-delete → 404 |
| 5 | `SMOKE_MODE=demo bash scripts/smoke.sh` | `DEMO SMOKE PASSED` — mode demo, **0/20 probes**, 11,298 recorded events, brain TEK01.4.1 |
| 6 | `python3 scripts/perf_probe.py --json /tmp/perf1.json` | recorded — see §6 |
| 7 | `git -C <brain> status --short` | clean (byte-identical) |

No test was weakened, skipped silently, or marked XFAIL to obtain these results; the
two failures encountered during development (truncation policy, state-name collision)
were fixed and their regression tests kept strict.

## 6. Performance measurements (summary; full record in `docs/PERFORMANCE.md`)

| Probe | Measured |
| --- | --- |
| Session create (cold) | p50 1.5 ms, max 7.7 ms |
| Step latency (fresh session) | p50 **1.21 ms**, p95 1.67 ms, max 3.38 ms |
| Soak: 60 episodes / 7,878 steps / 110,653 events | 43.8 s; RSS **+58 MB** (≈7.4 KB/step, Brain-owned traces) |
| Ring-buffer retention | 20,000 retained of 110,653 lifetime (`dropped_from_buffer: 90,653` — reported, not hidden) |
| Full-buffer replay (20,000 events) | 4.1 ms |
| 4 concurrent sessions | 120 steps in 0.23 s (**518 steps/s**), 0 errors |
| 3 repeated experiments | 0.45–0.56 s each; RSS +4.3 MB total (stable — no leak) |

Bottlenecks identified before optimizing: polling-cost growth (Brain `get_events`
cursor gap — documented, upstream request filed) and Brain-owned trace memory
(documented coefficient + guidance). No premature complexity added.

## 7. Final release checklist

- **Repository:** branch `audit-remediation` only; `main` untouched; no force-push.
- **README:** accurate (claims match code; counts updated; limitations include the two
  measured bottlenecks) — ☑ done.
- **Installation:** bare-checkout pytest verified; quickstart unchanged (`pip install -e
  "backend/[dev]"` remains recommended for serving).
- **Screenshots:** ☐ maintainer (2–3: Live Cognition, GridWorld, Decision Inspector).
- **Demo:** committed recorded-real dataset with provenance; integrity-tested; smoke-
  verified in DEMO mode — ☑.
- **Tests:** 52 / 18+34 both green; smoke scripts in-repo — ☑.
- **License:** Studio MIT + Brain MIT; attribution in README — ☑ unchanged.
- **Versioning:** 0.1.0 consistent across backend package, `__init__`, frontend,
  contract — ☑.
- **GitHub release:** ☐ maintainer — tag `v0.1.0` with `docs/RELEASE_NOTES_v0.1.0.md`
  (notes prepared, incl. known limitations).
- **Known limitations:** README §Honest limitations + EVENT_CONTRACT §8 +
  RISK_REGISTER R13/R14/R15 + PERFORMANCE.md — ☑.

---

*Final standard: Studio shows what the Brain actually did, where every value came
from, and what the Brain cannot do — and now also guarantees that streams degrade
loudly, sessions die deterministically, retention is visible, and the numbers about
its own performance are measured, not marketed.*
