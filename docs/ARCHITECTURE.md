# TEKA-BRAIN Studio — Architecture

## 1. Product architecture

```
TEKA-BRAIN CORE  (teka_brain 0.4.1 — untouched, offline, NumPy-only)
    |
    |  public Python APIs only (no core patches):
    |  IntegratedCognitiveLoop.run_step_cycle · CognitiveDecisionPolicy.traces
    |  ArbitrationEngine traces · MemoryStore tables · GridWorld public attrs
    |
BRAIN ADAPTER  (backend/teka_studio/*)
    |  in-process driver + EventRecorder (contract v0.1, origin-tagged)
    |
    +--> Event stream (ring buffer + per-session JSONL + WebSocket fan-out)
    +--> State inspection   (env / episode / stage stats)
    +--> Memory inspection  (episodic · semantic · associations · working · routines · skills · goals)
    +--> Decision inspection(DecisionTrace · ArbitrationResult · Plan · SelectionResult)
    |
STUDIO BACKEND  (FastAPI, typed Pydantic schemas, strict validation)
    |  REST + WebSocket, isolated session storage, bounded buffers
    |
STUDIO FRONTEND (React 18 + TypeScript strict + Vite, zero runtime deps beyond react/router)
    |  SVG/Canvas visualizations, hand-rolled (no chart libs)
    |
INTERACTIVE COGNITIVE LABORATORY
```

### Dependency rule (enforced by review, documented here)
`frontend → backend API → adapter → teka_brain`. The adapter is the **only** module allowed to
import `teka_brain`. The Brain never imports Studio code. Visualization never reads Brain state
directly — only event envelopes and API responses.

## 2. Backend layout

| Module | Responsibility |
| --- | --- |
| `teka_studio/config.py` | `StudioSettings` (env-overridable): `TEKA_BRAIN_PATH`, data dir, buffer caps, host/port, CORS for dev |
| `teka_studio/brain_loader.py` | locates & imports `teka_brain` safely (env path → installed package → vendored location), probes every capability the Studio uses, reports failures per-component |
| `teka_studio/schemas.py` | Pydantic models: `SessionConfig`, `StepRequest`, snapshots, event envelope — single source of truth for the API |
| `teka_studio/events.py` | `EventRecorder`: monotonic `seq`, bounded ring buffer (with lifetime-vs-retained stats), per-session JSONL, async broadcast hub with bounded per-client queues — slow clients are frozen with a `stream.truncated` notice (`resume_from_seq`) and re-sync via REST `since_seq`; recorder close is idempotent and post-close emits are counted |
| `teka_studio/session.py` | `CognitiveSession`: builds the full cognitive stack from public constructors, drives `run_step_cycle` step-by-step (mirroring the Brain's own `run_episode` sequence exactly), serializes `CycleContext` → `cognitive.step` envelopes, polls native `event_log`. Explicit lifecycle (`starting → active → closing → closed | close_failed`), idempotent close that waits for in-flight Brain work (no use-after-close), observable cleanup failures, transparent retention caps on adapter-owned lists |
| `teka_studio/memory_api.py` | read-only serializers over `MemoryStore` getters (params validated, limits capped) |
| `teka_studio/experiments.py` | `ExperimentRunner`: arms × seeds × episodes with per-mechanism/memory toggles, real statistics via `teka_brain.learning.rl.metrics`, JSON/CSV export |
| `teka_studio/demo.py` | loads the committed demo dataset (a **recorded real run**) and serves it with `mode: demo` framing |
| `teka_studio/app.py` | FastAPI factory, routes, WebSocket endpoint, static mount of the built frontend, safe local defaults |

## 3. Frontend layout

```
src/
  api/        typed client (fetch + WS), types mirrored from the backend schemas
  state/      AppContext: mode (real|demo), connection status, settings (theme, prefer-demo)
  components/ design-system primitives (Panel, Badge, Stat, Bar, Sparkline, Toggle, Tabs, Drawer, ModeBadge, JsonView)
  modules/    one folder per product area:
    overview/      project explanation + capability status
    live/          Cognitive Activity Map (14 real stage nodes + step stream)
    memory/        Memory Explorer (7 tabs, search/filter/detail drawer, counts + uncertainty panel)
    decisions/     Decision Inspector (timeline + full anatomy + arbitration view)
    gridworld/     GridWorld Lab (SVG grid render, controls, observation/decision/memory/episode panels)
    experiments/   Experiment Lab (arms, seeds, results, export)
    timeline/      Event Timeline (kind/origin filters, JSON search, detail, JSON/CSV export, demo-referenced compare)
    docs/          Developer documentation (in-app, rendered from typed data)
    settings/      theme, mode, endpoint, buffer info, privacy statement
  styles/     tokens.css (design tokens) + global.css
```

Routing: `react-router` with 9 primary routes. State: React context + hooks (no external state
library). Visualization: hand-rolled SVG components — the Brain's real data is small and
structured; a graph/chart library would add weight without honesty value.

## 4. Modes

- **REAL MODE** — backend has a working `teka_brain`; sessions execute real cognition; every
  panel is fed by the live event stream; the mode badge is always visible.
- **DEMO MODE** — the committed dataset (recorded from a genuine seeded Brain run via the same
  adapter, provenance embedded: brain version, seeds, timestamp) is played back client-side.
  Every view renders the same components with `data_source="demo-dataset"`. Demo mode never
  presents itself as live execution; the UI shows "recorded demonstration data".
- Mode is decided by the backend's capability probe + the user's explicit override in Settings.

## 5. Session lifecycle, retention & failure semantics (2026-12-16)

- **Lifecycle:** every session reports `starting → active → closing → closed |
  close_failed` in its snapshot and in `GET /api/v1/sessions` (`details`). `close()`
  is idempotent, emits `session.closed` for live stream clients, waits for in-flight
  Brain work (the session executor is serial), closes the SQLite store on the session
  thread, and records any cleanup failure in `close_error` + the manager's
  `cleanup_failures` — teardown problems are observable, never swallowed.
- **Bounded registry:** `TEKA_STUDIO_MAX_SESSIONS` (default 16). Terminal-state
  sessions are purged on demand; beyond the cap creation is REFUSED with HTTP 429 —
  the Studio never silently evicts a session a client may be watching.
- **Use-after-close:** operations on closed sessions raise/return HTTP 409
  (`SessionClosedError`); queued work that races a close fails loudly instead of
  touching a torn-down store.
- **Retention (transparent):** the event ring buffer is capped (default 20,000;
  `lifetime_emitted` / `retained` / `dropped_from_buffer` reported in snapshots,
  `/metrics`, and the events endpoint). Adapter-owned mirrors (`_episode_summaries`,
  `_decision_records`) are capped (`TEKA_STUDIO_SESSION_LIST_CAP`, default 20,000)
  with visible discard counters; metrics state which window they cover. Brain-owned
  `policy.traces` is never mutated by the Studio (measured growth: see
  `docs/PERFORMANCE.md`).
- **Concurrency:** experiments are serialized (`409` when one is already running);
  each session owns one worker thread (SQLite affinity); WebSocket clients are
  bounded and cannot block cognition.

## 6. Storage & safety

- Session data: `data/sessions/<id>/events.jsonl` (bounded per session; delete the folder to
  remove a recording — no in-app deletion UI in v0.1). Experiments: `data/experiments/<id>.json`.
- SQLite stores are session-scoped and in-memory (`:memory:`); the durable record is the
  per-session JSONL event file.
- Input validation on every route (Pydantic + explicit bounds). No path parameters reach the
  filesystem. No secrets, no network calls, no telemetry — the backend binds localhost by
  default and performs zero outbound connections.
