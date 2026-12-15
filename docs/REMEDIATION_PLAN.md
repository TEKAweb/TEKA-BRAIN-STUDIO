# Remediation Plan — Independent Audit 2026-12-16

Priority-ordered. Every fix below is implemented on branch `audit-remediation`, is the smallest safe change, includes/updates tests, and was verified by re-running the full suite and the frontend build. TEKA-BRAIN core was not touched (the Brain checkout is byte-identical).

Legend: ✅ done · 📋 planned (next increment) · 🔵 proposed

## P0 — data integrity & reliability (fixed in this pass)

### ✅ R-1 · Experiment Lab corrupted real metrics (field-name mismatch)
- **Problem:** backend emits `episodes_to_0.9_mean` / `seeds_reached_0.9`; frontend read underscore variants → real computed metrics displayed as `—` / `undefined`.
- **Files:** `frontend/src/types.ts`, `frontend/src/modules/experiments/ExperimentLabPage.tsx`.
- **Smallest safe change:** align frontend to the backend's verbatim keys (quoted TS properties). Backend keys pinned by new test `test_experiment_summary_keys_are_contract_stable` so the two sides can never drift again.
- **Test:** added regression test; full suite green.

### ✅ R-2 · Thread-affinity SQLite failures (intermittent REAL-mode 500s)
- **Problem:** Brain `MemoryStore` binds its SQLite connection to the creating thread; FastAPI sync routes run on any threadpool worker → `sqlite3.ProgrammingError` under concurrent requests (reproduced).
- **Files:** `backend/teka_studio/session.py`, `backend/teka_studio/app.py`, `backend/teka_studio/experiments.py`, `scripts/generate_demo_dataset.py`, `backend/tests/test_studio.py`.
- **Smallest safe change:** one dedicated worker thread per session (`ThreadPoolExecutor(max_workers=1)`); the stack is built ON that thread; every public method (`step`, `run_episode`, `run_trials`, `reset`, `snapshot`) and every store-touching route (`memory/*`, `decisions`, `metrics`, `brain-events`) submits through it; store close also confined; experiment runner + demo generator use the public API. A per-session `RLock` stays as defense-in-depth.
- **Test:** `test_concurrent_steps_are_serialized` (6 threads × 8 steps → unique monotonic seqs, all landed); all 33 tests green in both Brain-present and Brain-absent paths.

### ✅ R-3 · Test harness silently skipped Brain tests
- **Problem:** `load_brain("")` ignored `TEKA_BRAIN_PATH`, contradicting the test docstring and the README quickstart; anyone following the env-var workflow got 14 silent skips.
- **Files:** `backend/tests/test_studio.py`.
- **Smallest safe change:** `load_brain(os.environ.get("TEKA_BRAIN_PATH", ""))`.
- **Test:** `test_load_brain_honors_env_var`.

### ✅ R-4 · Broken/incompatible Brain → raw 500
- **Problem:** import-level probes cannot catch interface drift; session creation raised unhandled exceptions.
- **Files:** `backend/teka_studio/app.py`.
- **Smallest safe change:** honest **503** with a probe-pointer message ("The Studio will not fake REAL mode").
- **Test:** `test_broken_brain_build_returns_503`.

## P1 — honesty of documentation & UI (fixed in this pass)

### ✅ R-5 · Docs overclaiming nonexistent features
- replay ("verified in code + smoke test"), WS truncation notices, `unavailable_reason`, `trial.summary`, before/after snapshot diff, dead component references (`DataSourceBadge`, scrubber, canvas editor, `summary.json`, "backend url" setting, "file-backed" stores, 6-vs-7 tabs).
- **Files:** `docs/ARCHITECTURE.md`, `docs/GRIDWORLD_FEASIBILITY.md`, `docs/ROADMAP.md`, `docs/RISK_REGISTER.md`, `docs/EVENT_CONTRACT.md` (+ new §8 "honesty ledger"), `README.md`, `frontend/src/modules/overview/OverviewPage.tsx`, `frontend/src/modules/docs/DeveloperDocsPage.tsx` string.
- Status labels corrected: DONE → DONE-except-X / proposed / planned-not-implemented.

### ✅ R-6 · Event contract drift
- `decision.source` enum updated to the actually-emitted values (incl. derived `plan_routine`, `plan_policy_step`, `legacy_agent_act`); `origin_note` corrected to sibling `decision_origin_note`; WS control frames (`stream.synced`, `stream.ping`) documented.

### ✅ R-7 · UI labels
- Live Cognition: "not installed" → "no runs yet (or stage disabled for this session)".
- Experiment Lab: Wilson column relabeled "Wilson 95% (seed-level)" (semantics documented in code).
- App.tsx: phantom arrow-key claim removed; Space shortcut no longer hijacks focused buttons/links.

### ✅ R-8 · Committed-artifact hygiene
- Demo dataset regenerated from a fresh real 80-episode run via the fixed script (same seed → equivalent recorded cognition; 61/80 successes); meta now carries `brain_source: "external TEKAweb/TEKA-BRAIN checkout"` instead of an absolute build-machine path; `brain-src/` gitignored.

### ✅ R-9 · `_jsonable` latent crash
- Numpy scalars/0-d arrays convert via `.item()`; multi-element arrays stringify instead of raising; the always-truthy nonsense condition removed. Test: `test_jsonable_numpy_values`.

## P2 — planned next increment 📋
1. WebSocket integration test (replay + live frame + disconnect).
2. Honest retention: cap long-lived-session lists (`policy.traces`, `_episode_summaries`, `_decision_records`) **only** with an explicit `retention_note` surfaced in `/metrics`; until then documented as RISK_REGISTER R12 (capping silently would falsify metric windows).
3. `stream.truncated` implementation (or permanent removal from ledger).
4. CI job that regenerates + integrity-checks the demo dataset on the pinned seed.
5. `TEKA_STUDIO_WS_QUEUE` already documented; add settings-page visibility of env configuration.

## P3 — proposed 🔵 (require design, not urgent)
- Session replay view (JSONL + seed re-simulation; feasibility documented).
- Before/after memory-record diff view.
- Timeline keyboard arrow navigation.
- `unavailable_reason` typed field.

## Verification record (post-fix)

| Check | Result |
| --- | --- |
| `TEKA_BRAIN_PATH=… pytest backend/tests -q` | 33 passed |
| pytest with no Brain available | 19 passed, 14 declared skips |
| `npm ci && npm run build` (strict TS) | clean |
| demo regeneration `--episodes 80 --seed 20260314` | 5.25 MB, 11298 events, real learning curve, no path leak |
| E2E uvicorn smoke test (REAL mode) | health/capabilities/session/step/memory/delete OK |
| Brain repo modified? | **no** (byte-identical) |
