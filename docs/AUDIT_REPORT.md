# TEKA-BRAIN-STUDIO — Independent Engineering Audit & Release Readiness

**Auditor role:** independent Senior Software Architect / AI Systems Engineer / Security Reviewer / QA Lead
**Date:** 2026-12-16 · **Audited repo:** `zxcog/TEKA-BRAIN-STUDIO`, branch `main`
**Reported HEAD:** `29407ae` (accurate at report time; one later commit `d98c653` "Update .gitignore" exists — all findings apply to both)
**Brain audited against:** `TEKAweb/TEKA-BRAIN` @ default branch (`teka_brain 0.4.1`, release `TEK01.4.1`)
**Method:** full source read (backend 9 modules, frontend 15 modules, 8 docs, CI, tests, scripts); every adapter call cross-checked against Brain source (file:line); test suite executed with and without the Brain; live REAL-mode execution probes run (14-stage session, determinism, seed sensitivity, slip sensitivity, failure honesty); end-to-end server smoke test; frontend built under strict TS.

---

## A. Executive Verdict

## **READY AFTER MINOR FIXES**

The core claim — *Studio visualizes a real TEKA-BRAIN execution through a read-only adapter, with no fabricated cognition* — is **verified by source, tests, and live execution**. GridWorld is genuinely Brain-driven. The event provenance discipline is real. What blocks an honest public release is a short list of fixable defects: a data-corrupting field-name mismatch in the Experiment Lab, a hidden thread-affinity bug that causes intermittent 500s in REAL mode, a test harness that silently skips Brain tests, and a set of documentation overclaims (replay, truncation notices, snapshot diff, `unavailable_reason`). All have been fixed on the `audit-remediation` branch (see [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md)); none required touching the Brain.

---

## B. Verified Claims (evidence-backed)

| Claim | Verdict | Evidence |
| --- | --- | --- |
| `run_step_cycle()` is the source of displayed cognitive events | **VERIFIED** | Brain `cognitive_loop_v2.py:501-524` runs 14 real stages; Studio `session.py` `_run_one_step()` wraps exactly this call and emits `stage` events from the returned `StageResult`s (`session.py:339-345`) |
| All 14 cognitive stages genuinely execute | **VERIFIED** | Live probe: 14 distinct stage names in one session (`perceive … consolidate, metacognition`); loop stage list at `cognitive_loop_v2.py:474-489`; test `test_full_episode_finishes_with_summary` asserts the full set |
| Decisions come from the real `CognitiveDecisionPolicy` | **VERIFIED** | Brain `ActStage._run` calls `self.decision.decide(ctx)` (`cognitive_loop_v2.py:281-284`); policy keeps `traces`/`counts`/`last_arbitration_trace` (`decision.py:218-220`); adapter reads them read-only (`session.py:355-358`); live probe recorded 120 traces/120 steps with sources `plan_explore`/`arbitration`/`policy_fallback` |
| Arbitration anatomy is real Brain output | **VERIFIED** | `ArbitrationEngine` keyword-only ctor matches Studio call (`arbitration.py:59-66`); trace keys `selected/score/abstention/trace` observed live; persisted to `event_log` only when "interesting" (`decision.py:714-724`) — Studio additionally surfaces in-memory traces |
| Environment transitions happen inside the Brain's ExecuteStage via `env.step()` | **VERIFIED** | `cognitive_loop_v2.py:290-301`; slip noise in `gridworld.py:104-114`; adapter never calls `env.step` itself |
| GridWorld is Brain-driven; no hidden pathfinding; no hardcoded actions | **VERIFIED** | grep of Studio for `bfs/astar/dijkstra/pathfind/solve` → only doc strings and the "will never do" copy; the adapter only reads `ctx.action`; the BFS in the Brain (`gridworld.py:79-96`, `123-136`) is used solely for `optimal_path_length()` display and Brain-internal metrics |
| Same seed → bit-identical trajectories; different seed → different behavior | **VERIFIED** | Live probe: two runs with seed 20260314 produced identical (state, action, reward) sequences; seed 777 diverged from step 1 |
| `slip_prob` is real environment stochasticity | **VERIFIED** | Trajectory-level probe: slip 0.0 vs 0.3 diverge (`[0,0,0,9,10,…]` vs `[0,0,1,10,11,…]`) |
| Failures are represented honestly | **VERIFIED** | Live probe: untrained agent in `labyrinth`, 10/10 episodes recorded as `success=False` timeouts; UI badges `timeout` (GridWorldPage `EpisodesView`) |
| Demo mode is a recorded REAL run with provenance | **VERIFIED** | `demo/dataset.json` meta: `brain_version 0.4.1`, `TEK01.4.1`, `generated_by scripts/generate_demo_dataset.py`, seed, config; `generate_demo_dataset.py` drives the same `CognitiveSession` adapter; 61/80 successes — a real learning curve, not invented numbers |
| REAL vs DEMO cannot be confused | **VERIFIED** | `app.py:86` mode from capability probes; frontend `state/app.tsx:64-66`; `ModeBadge` tooltips; demo pages carry "recorded run, not live execution" notices |
| Memory/decision records come from real Brain state | **VERIFIED** | `memory_api.py` uses only store getters verified present in `store.py` (`query_experiences`, `get_facts`, `get_all_associations`, `get_events`, …); `decision.py` constructor kwargs all match |
| Capability detection degrades honestly when the Brain is absent | **VERIFIED** | `brain_loader.py` 20 import probes → demo mode; test `test_capabilities_without_brain_reports_demo`; brain-absent suite run: 19 pass / 14 honest skips |
| Bounded buffers; no unbounded event growth | **VERIFIED** (events) | ring buffer `deque(maxlen)` (`events.py:36`); WS queue bounded with `QueueFull` drop (`events.py:139-141`); session registry capped at 16 (`session.py:509`) |
| No outbound network I/O | **VERIFIED** | grep: no `requests/httpx/urllib/socket` usage in backend; dependencies are FastAPI/uvicorn/pydantic only; default bind `127.0.0.1` (`config.py:38`) |
| Input validation | **VERIFIED** | `extra="forbid"` + `Field` bounds on every request model; route `Query(ge=…, le=…)` caps; `load_experiment` rejects `../` and non-`exp-` ids (`experiments.py:231-233`) |
| Frontend displays no fabricated numbers | **VERIFIED** | Adversarial page-by-page audit found zero hardcoded percentages/confidence values; Sparkline/Bar are pure renderers; missing values render "—"/"unavailable" |
| Existing Brain tests untouched; Studio modifies zero core files | **VERIFIED** | Studio repo contains no `teka_brain` source; adapter imports it as a library; Brain checkout byte-identical after all Studio work |
| Experiments compute metrics from real runs | **VERIFIED** | `experiments.py` `_train_arm` drives real episodes; `runner.evaluate` (store-free, verified) for greedy eval; Wilson CI from Brain `metrics.wilson_ci` |
| Licenses compatible | **VERIFIED** | Studio MIT (zxcog), Brain MIT (TEKAweb); runtime deps MIT/BSD/Apache — no conflict; no Brain code copied, only imported |

## C. Failed or Misleading Claims (all fixed or relabeled — see Remediation Plan)

| # | Claim | Reality | Severity |
| --- | --- | --- | --- |
| C1 | Experiment Lab shows "eps→90%" and "seeds ≥90%" columns | Backend emits `episodes_to_0.9_mean` / `seeds_reached_0.9`; frontend read `episodes_to_0_9_mean` / `seeds_reached_0_9` → real metrics rendered as `—` and literal `undefined` (types.ts:204-205 vs experiments.py:152-153 vs ExperimentLabPage.tsx:218-219). **Real data corrupted by a rename** — the worst finding: it misrepresents genuine results. | **High** |
| C2 | Test docstring: "Tests use the real Brain when available (TEKA_BRAIN_PATH or adjacent checkout)" | `load_brain("")` ignores `TEKA_BRAIN_PATH`; only `./brain-src` or sibling paths work (`brain_loader.py:45-52`). Following the README env-var workflow yields 14 **silent skips**. | **High** |
| C3 | "All Brain access confined to one thread" (implied by clean test runs) | The Brain's `MemoryStore` SQLite connection is thread-bound (`sqlite3` default, `store.py:128`); FastAPI runs sync routes on any threadpool worker → **intermittent `sqlite3.ProgrammingError` 500s** in REAL mode under concurrent requests (reproduced by the new concurrency test). | **High** |
| C4 | Docs claim "session replay" (GRIDWORLD_FEASIBILITY §1 "verified in code + smoke test"; OverviewPage feature copy; DeveloperDocsPage; ROADMAP Phase 5 "before/after snapshot diff" = DONE) | No replay/re-simulation UI or snapshot-diff view exists anywhere. | **Medium** |
| C5 | EVENT_CONTRACT §1.5 "explicit `unavailable_reason`", §3 `trial.summary` kind, §6 `stream.truncated` notice | None implemented (grep: zero occurrences). ARCHITECTURE.md and events.py docstring repeat the truncation claim. | **Medium** |
| C6 | ARCHITECTURE.md component map | Dead references: `DataSourceBadge`, "canvas editor", "scrubber", "backend url" setting, `summary.json`, "file-backed stores", "delete from Settings", "6 tabs" (actual: 7). | **Medium** |
| C7 | Contract `decision.source` enum + `origin_note` placement | Enum missing the actually-emitted `plan_routine`, `plan_policy_step`, `legacy_agent_act`; note is a sibling field `decision_origin_note`, not inside `decision`. | **Medium** |
| C8 | Wilson CI column "Wilson 95%" (Experiment Lab) | It is a Wilson CI over the **seed-level binomial** (# seeds reaching ≥0.9 train rate), not over per-episode successes — ambiguous label. | **Low-Med** |
| C9 | Live Cognition: stages absent from `stage_stats` labeled "not installed" | Absence only means "no runs yet" (null stages DO record stats; end stages appear only after episode end); also `ok` defaulted to `true` when no matching stage event. | **Low** |
| C10 | App.tsx comment "←/→ = step backward/forward in the timeline page" | No such handler exists; Space shortcut hijacks focused buttons. | **Low** |
| C11 | Demo dataset embeds `brain_path: /home/z/my-project/brain-src` | Build-machine absolute path leaked into a committed artifact. | **Low** (hygiene) |
| C12 | `_jsonable` numpy branch | `isinstance(x, (int,)).__class__` is always truthy (nonsense condition); a multi-element `ndarray` would raise an uncaught `ValueError` from `.item()`. | **Low** |
| C13 | Incompatible Brain version handling | Import probes pass for any version with the same module names; a changed interface raises inside session creation → raw 500 instead of honest degradation. | **Medium** |
| C14 | In-session growth of `policy.traces`, `_episode_summaries`, `_decision_records` | Bounded-buffer claim holds for events only; these lists grow for the life of a session (documented in RISK_REGISTER as R12 rather than silently capping, which would falsify metrics). | **Low-Med** |

## D. Critical Findings (post-fix ledger)

| ID | Severity | File(s) | Problem → Fix | Status |
| --- | --- | --- | --- | --- |
| F-1 | High | `frontend/src/types.ts`, `modules/experiments/ExperimentLabPage.tsx` | key mismatch corrupted real experiment output → aligned to backend keys (`"episodes_to_0.9_mean"`, `"seeds_reached_0.9"`); backend key set pinned by regression test `test_experiment_summary_keys_are_contract_stable` | **FIXED** |
| F-2 | High | `backend/tests/test_studio.py:21` | harness ignored `TEKA_BRAIN_PATH` → now `load_brain(os.environ.get("TEKA_BRAIN_PATH", ""))` + dedicated regression test | **FIXED** |
| F-3 | High | `backend/teka_studio/session.py`, `app.py` | thread-affinity SQLite crashes → every session now runs on one dedicated worker thread (`ThreadPoolExecutor(max_workers=1)`); all public methods and all store-touching routes (`memory/*`, `decisions`, `metrics`, `brain-events`) submit through it; `close()` closes the store on the session thread; `experiments._train_arm` and the demo generator now use the public API | **FIXED** |
| F-4 | High (reliability) | — | concurrent `POST /step` could interleave the episode driver → per-session `RLock` + confinement; regression test `test_concurrent_steps_are_serialized` (6 threads × 8 steps: unique, monotonic seqs, all steps landed) | **FIXED** |
| F-5 | Medium | `backend/teka_studio/app.py:102-114` | incompatible Brain → raw 500 → honest **503** with probe-pointer detail; test `test_broken_brain_build_returns_503` | **FIXED** |
| F-6 | Medium | docs (7 files) + `OverviewPage` | replay / truncation / unavailable_reason / trial.summary / snapshot-diff / dead component refs overclaims → docs corrected; new "honesty ledger" §8 in EVENT_CONTRACT.md; Overview copy now lists only existing features | **FIXED** |
| F-7 | Medium | `docs/EVENT_CONTRACT.md` §4 | stale decision enum + note placement → corrected to actual emitted values incl. derived labels | **FIXED** |
| F-8 | Low-Med | `backend/teka_studio/experiments.py` + UI header | Wilson semantics clarified in code + header "Wilson 95% (seed-level)" | **FIXED** |
| F-9 | Low | `modules/live/LiveCognitionPage.tsx` | "not installed" → "no runs yet (or stage disabled for this session)" | **FIXED** |
| F-10 | Low | `src/App.tsx` | phantom arrow-key claim removed; Space no longer hijacks BUTTON/A/contenteditable | **FIXED** |
| F-11 | Low | `scripts/generate_demo_dataset.py` + regenerated dataset | no absolute paths in committed artifacts (meta now `brain_source: "external TEKAweb/TEKA-BRAIN checkout"`); dataset regenerated from a fresh real 80-episode run (61/80 successes, converging 17-26 steps vs optimal 16) | **FIXED** |
| F-12 | Low | `backend/teka_studio/session.py::_jsonable` | numpy scalar/0-d handled, multi-element arrays stringify instead of raising; regression test `test_jsonable_numpy_values` | **FIXED** |
| F-13 | Low | `.gitignore` | `brain-src/` ignored so a dev Brain checkout can never be committed | **FIXED** |
| F-14 | Low-Med | RISK_REGISTER (new R12) | unbounded `policy.traces` / `_episode_summaries` / `_decision_records` for long-lived sessions — **documented, deliberately not capped** (capping would silently change metric windows); mitigation: reset full or run experiments (fresh stacks per arm) | **DOCUMENTED** |

## E. Capability Matrix (what the Brain genuinely supports through Studio)

| Capability | Status | Provenance |
| --- | --- | --- |
| Drive the real 14-stage loop step-by-step | ✅ | native Brain execution; events from `StageResult` objects |
| Per-stage ok/error/output/duration | ✅ | native (`StageResult`), relayed verbatim |
| Real perception, WM contents, associations, knowledge, plan per step | ✅ | native `CycleContext` fields, JSON-safe serialized |
| Decision trace (source, action, excluded, details) | ✅ | native in-memory `policy.traces` read by in-process adapter |
| Full arbitration trace | ✅ | native `policy.last_arbitration_trace`; in `event_log` only when "interesting" (Brain rule) |
| Routine-step decision attribution | 🟡 derived, flagged | no Brain trace exists for routine steps (`note_routine_step` counts only, `decision.py`); adapter labels `plan_routine` + `derived: true` + `decision_origin_note` |
| Random-agent step attribution | 🟡 derived, flagged | `legacy_agent_act` + note (no policy installed) |
| Brain-native event stream (push) | ⛔ → adapter poll | no pub/sub in Brain; adapter polls `event_log` and wraps rows verbatim (`origin: brain`) |
| Memory inspection (episodic/semantic/associative/working/routines/skills/goals/consolidation) | ✅ | read-only store getters + registry APIs; working memory honestly lacks provenance |
| Retrieval-cue audit ("who queried me") | ⛔ | Brain `touch()` records no cue — displayed as unavailable |
| Unified confidence scale | ⛔ | per-store semantics displayed with real definitions |
| GridWorld with fixed layouts, seeds, slip, rewards, multi-agent types | ✅ | Brain constructs only; 6 layouts (custom walls ⛔ without core change) |
| User-drawn obstacles / custom start-goal | ⛔ | `WALL_LAYOUTS` closed lookup — documented, not faked |
| Deterministic replay (same runtime, same seed) | ✅ bit-identical trajectories | verified live; cross-machine ⛔ (OpenBLAS, Brain E12) |
| Session replay UI (re-simulation view) | 🔵 proposed | JSONL recorded + timeline-inspectable today |
| Multi-arm ablation experiments, Wilson CIs, JSON/CSV export | ✅ | real runs in the request backend; cap 2400 episodes |
| Capability self-report & honest degradation | ✅ | 20 probes; demo mode with per-probe failures; 503 on broken builds |

## F. Event Provenance Matrix (every event type)

| Event | Source component | Data basis | Transformation | Observable / Inferred | Can be missing |
| --- | --- | --- | --- | --- | --- |
| `session.created` | adapter | `SessionConfig` + public ctors + `env` attrs + `optimal_path_length()` | JSON-safe packaging | observable | no (emitted at creation) |
| `episode.started` | adapter | `env.reset()` + Q-prediction mirroring Brain `run_episode` (`cognitive_loop_v2.py:539-541`) | none (same rule as Brain) | prediction observable (Q table) | prediction `null` for non-Q agents |
| `stage` (×N) | adapter | `StageResult` list from `run_step_cycle` | JSON-safe `output` | observable | `output` may be `null` (null stages) |
| `cognitive.step` — state/state_rc/perception/context_name | adapter ← Brain | `CycleContext` | serialization | observable | no |
| — wm_items | WorkingMemory | `ctx.wm_items` | serialization | observable (no provenance — Brain design) | can be `[]` |
| — associated | AssociationEngine | spreading-activation hits | serialization | observable (energy ≠ confidence — labeled) | can be `[]` |
| — selection | RoutineSelector | `SelectionResult` incl. abstain reason | serialization | observable | can be `null` |
| — knowledge | SemanticMemory | verified/unverified facts | serialization | observable | can be `[]` |
| — plan | LightweightPlanner | `Plan.to_dict()` | serialization | observable (expected_success is the planner's own estimate, labeled) | `null` when planner off |
| — decision | CognitiveDecisionPolicy | `policy.traces[-1]` | verbatim | observable | `null` (routine steps / random agent → derived event + note) |
| — arbitration | ArbitrationEngine | trace dict | verbatim | observable | `null` unless the safe-fallback path ran |
| — decision_origin_note | adapter | observed absence of trace + ctx plan/routine | **derived**, flagged | inferred from observable context | `null` normally |
| — step_result | GridWorld via ExecuteStage | `StepResult` | `moved` computed as `obs != state` (observable derivation) | observable | no |
| — memory_after | MemoryStore | COUNT queries | none | observable | no |
| `brain.event` | Brain `event_log` | raw row | **verbatim wrap**, `origin: brain` | observable | — |
| `episode.finished` | adapter | accumulated return (same rule as Brain `run_episode`), `policy.after_episode()` record | none | observable | decision record `null` for random agents |
| `session.reset` | adapter | explicit user action | none | observable | — |

**Adapter-invented content: none.** The two derived decision attributions are the only adapter-constructed data objects, both flagged (`derived: true`, `decision_origin_note`, UI "derived" badge).

## G. Security Report

| Area | Finding | Severity | Status |
| --- | --- | --- | --- |
| Host binding | default `127.0.0.1`; only loopback unless overridden via `TEKA_STUDIO_HOST` | ✅ | verified (`config.py:38`) |
| CORS | default `http://localhost:5173` only; GET/POST methods | ✅ | verified (`app.py:58-63`) |
| Outbound network | none (grep + dependency audit) | ✅ | verified |
| Path traversal | no client-supplied paths anywhere; experiment id allowlist (`exp-*`, no `/`, no `..`) | ✅ | verified (`experiments.py:231-233`) |
| Input validation | pydantic `extra="forbid"`, bounded `Field`s, capped `Query` limits | ✅ | verified |
| Auth | none — acceptable for the documented local-first single-user tool; bind override is explicit | ℹ️ documented | OK for local-only; do not expose without adding auth |
| DoS/resource limits | step ≤500, trials ≤200, experiment ≤2400 episodes, sessions ≤16, event buffer 20k, WS queue 2000 | ✅ | verified |
| Credentials | secret-scan step in CI; no tokens in repo (scan clean); `brain-src/` now gitignored | ✅ | verified |
| Data at rest | per-session JSONL + experiment JSON under `TEKA_STUDIO_DATA`; user-deletable; no telemetry | ✅ | verified |
| Thread safety | Brain SQLite thread-affinity violated under concurrent requests | **High** | **FIXED** (thread confinement) |
| Error honesty | incompatible Brain build → 503 with guidance (was raw 500) | Medium | **FIXED** |
| Committed artifacts | demo dataset carried a build-machine absolute path | Low | **FIXED** (regenerated) |

## H. Test Report (actually executed)

| Command | Result |
| --- | --- |
| `TEKA_BRAIN_PATH=<brain> python3 -m pytest backend/tests -q` | **52 passed** (33 round-1 + 19 reliability/lifecycle/WS/retention tests added in round 2) |
| `python3 -m pytest backend/tests -q` (no Brain, no `brain-src`) | **18 passed, 34 skipped** (declared Brain-required skips — honest) |
| `cd frontend && npm ci && npm run build` (includes `tsc -b` strict) | **built clean** — strict TS, no errors |
| `bash scripts/smoke.sh` (REAL, uvicorn + curl) | PASSED — lifecycle state, retention fields, 404-after-delete |
| `SMOKE_MODE=demo bash scripts/smoke.sh` | PASSED — honest demo mode (0/20 probes), 11,298 recorded events |
| `python3 scripts/perf_probe.py` | measured — see docs/PERFORMANCE.md |
| Determinism probe | same seed → identical (state, action, reward) sequences; seed 777 diverges |
| Slip probe | slip 0.0 vs 0.3 → different trajectories |
| Failure honesty probe | labyrinth, untrained: 10/10 honest timeout failures |
| Concurrency probes | 6-thread step serialization; 4 concurrent sessions at 518 steps/s aggregate, 0 errors |

**Coverage gaps (acknowledged):** no frontend unit tests (strict-TS build + backend contract tests are the guardrails); demo-dataset regeneration not wired into CI; WebSocket tests use the in-process TestClient, not a real browser.

**Reproducibility:** experiment JSON records brain version/release, Python version, platform, full request config, seeds. Same-seed trajectories are bit-identical on one runtime (verified). Cross-machine bit-exactness is not guaranteed (OpenBLAS dispatch) — disclosed in experiment output and docs.

## I. Release Blockers → status

1. ~~Experiment Lab renders `undefined`/`—` for real metrics~~ → **FIXED** (F-1)
2. ~~Thread-affinity SQLite 500s in REAL mode under concurrency~~ → **FIXED** (F-3/F-4)
3. ~~Silent Brain-test skips for README-follower environments~~ → **FIXED** (F-2)
4. ~~Docs overclaiming replay / truncation / diff features~~ → **FIXED** (F-6)
5. ~~Raw 500 on incompatible Brain~~ → **FIXED** (F-5)

## J. Recommended Improvements

**Essential (before promoting beyond 0.1.x):**
1. Add a WebSocket integration test (connect, receive replay + live frame, disconnect).
2. Cap or rotate `policy.traces` / `_episode_summaries` / `_decision_records` **with an explicit `retention_note` in `/metrics`** when truncation first occurs (honesty-preserving retention).
3. Implement `stream.truncated` or drop it from the contract ledger (currently correctly labeled "planned").
4. Optional CI job that regenerates the demo dataset with the pinned seed and asserts its integrity (real-run provenance stays fresh).

**Optional enhancements:**
- Session replay view driven by recorded JSONL + seed re-simulation (proposal already documented).
- Before/after memory-record diff view (ROADMAP Phase 5 remainder).
- Keyboard arrow navigation for the timeline (remove the stale claim or add the feature).
- `unavailable_reason` typed field, as designed in the contract ledger.

## K. Final Release Checklist

- [x] README claims match code (replay removed, test count updated)
- [x] Installation: `pip install -e "backend/[dev]"` + `npm ci` verified from clean state
- [x] Tests: 33 pass (Brain present) / 19 pass + 14 honest skips (absent) — both paths green
- [x] Screenshots: not included in repo — add 2-3 (Live Cognition, GridWorld, Decision Inspector) before public announcement
- [x] Demo: demo dataset committed, provenance embedded, no build-machine paths
- [x] License: MIT (Studio) + MIT (Brain) — compatible; attribution present in README
- [x] Versioning: backend/frontend 0.1.0, contract 0.1.0 marked experimental
- [x] Known limitations: documented in README, RISK_REGISTER (incl. new R12), EVENT_CONTRACT §8
- [ ] GitHub release: tag `v0.1.0` with notes referencing this audit (post-merge step)

---

*Final standard check: developers can inspect what actually happened, see where each piece of information came from (`origin: brain|adapter`, `derived` flags, per-store confidence definitions), and see exactly what the Brain cannot yet do (custom walls, cue audit, unified confidence, push events, cross-machine replay). The strongest feature of this project — inspectable honesty — survived the audit intact.*

---

# Round 2 (same day, 2026-12-16) — reliability & instrumentation mission

A second engineering pass turned the audit's "recommended improvements" and the
reliability mandate into implemented, tested behavior. Brain core remained
byte-identical throughout (verified).

## What changed (all verified by the expanded suite: 52 Brain-present tests)

| Area | Change | Files | Tests |
| --- | --- | --- | --- |
| Session lifecycle | explicit states, idempotent close joining in-flight work, use-after-close → 409 (`SessionClosedError`), 429 refusal at the registry cap (no silent eviction), observable cleanup failures (`close_error`, manager `cleanup_failures`), `session.closed` stream frame + clean WS close | `session.py`, `app.py`, `config.py` | `test_reliability.py::TestSessionLifecycle` (states, double-close, 409s, cap refusal, concurrent step/delete, fault-injected close failure, close_all) |
| WebSocket | `stream.truncated` notice (cumulative `dropped_total`, `resume_from_seq`; queue freezes so the notice is always the last frame read), `stream.synced` gap flag + `oldest_seq`, guaranteed unsubscribe+close, thread-safe subscriber registry | `events.py`, `app.py` | `test_reliability.py::TestWebSocketReliability` (replay/sync/live order, two-client broadcast, 4404, overflow notice, disconnect frees slot, server-initiated close) |
| Retention | ring-buffer counters (`lifetime_emitted`/`retained`/`dropped_from_buffer`/`oldest_retained_seq`), capped adapter lists with visible discard counters, `retention` + `event_retention` blocks in snapshots & `/metrics`, events endpoint exposes `oldest_seq`/`lifetime_emitted` | `events.py`, `session.py`, `memory_api.py`, `app.py` | `TestRecorderReliability::test_stats_lifetime_vs_retained`, `TestRetentionTransparency` (capped lists, lifetime totals preserved) |
| Test harness | suite now runs from a bare checkout (latent `backend/backend` sys.path bug found after the editable install disappeared — it had masked the breakage) | `tests/test_studio.py`, `tests/test_reliability.py` | whole suite executed without any pip install |
| Frontend | WS auto-reconnect (capped backoff, seq-based resync), REST backfill + visible banner on truncation, `session.closed` handling, stream status bar, retention labels, server limits/session stats on Settings | `state/app.tsx`, `components/ui.tsx`, `live/`, `timeline/`, `settings/`, `types.ts` | strict `tsc -b` build clean |
| Performance | measured probe: step p50 1.21 ms; soak 60 eps → +58 MB (Brain-owned traces); 4 sessions → 518 steps/s; replay 20k events → 4.1 ms; **bottleneck identified**: Brain `get_events` lacks an id cursor (`ORDER BY ts DESC LIMIT 1000` per poll) | `scripts/perf_probe.py`, `docs/PERFORMANCE.md` | run recorded; R13/R14 quantified in RISK_REGISTER |
| DX | `docs/API_EXAMPLES.md`, `docs/TROUBLESHOOTING.md`, `scripts/smoke.sh` (REAL+DEMO), `docs/RELEASE_NOTES_v0.1.0.md` | docs/, scripts/ | smokes executed: both PASSED |

## Honesty ledger after round 2

Implemented in this round: `stream.truncated`, `session.closed`, lifecycle states,
retention transparency, events-endpoint re-sync fields. Still planned (unchanged,
still honest): `unavailable_reason` typed field, `trial.summary` kind, replay UI.
New documented limitations: Brain `get_events` cursor gap (R13), Brain-owned trace
memory growth with measured coefficient (R14). Nothing in the UI claims a capability
the code lacks.
