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
| `teka_studio/events.py` | `EventRecorder`: monotonic `seq`, bounded ring buffer, per-session JSONL, async broadcast hub with slow-client truncation notices |
| `teka_studio/session.py` | `CognitiveSession`: builds the full cognitive stack from public constructors, drives `run_step_cycle` step-by-step (mirroring the Brain's own `run_episode` sequence exactly), serializes `CycleContext` → `cognitive.step` envelopes, polls native `event_log` |
| `teka_studio/memory_api.py` | read-only serializers over `MemoryStore` getters (params validated, limits capped) |
| `teka_studio/experiments.py` | `ExperimentRunner`: arms × seeds × episodes with per-mechanism/memory toggles, real statistics via `teka_brain.learning.rl.metrics`, JSON/CSV export |
| `teka_studio/demo.py` | loads the committed demo dataset (a **recorded real run**) and serves it with `mode: demo` framing |
| `teka_studio/app.py` | FastAPI factory, routes, WebSocket endpoint, static mount of the built frontend, safe local defaults |

## 3. Frontend layout

```
src/
  api/        typed client (fetch + WS), types mirrored from the backend schemas
  state/      AppContext: mode (real|demo), connection status, settings (theme, backend url)
  components/ design-system primitives (Panel, Badge, Stat, Toggle, Tabs, Drawer, DataSourceBadge…)
  modules/    one folder per product area:
    overview/      project explanation + capability status
    live/          Cognitive Activity Map (14 real stage nodes + step stream)
    memory/        Memory Explorer (6 tabs, search/filter/detail, before-after)
    decisions/     Decision Inspector (timeline + full anatomy + arbitration view)
    gridworld/     GridWorld Lab (canvas editor, controls, side panels, replay)
    experiments/   Experiment Lab (arms, seeds, results, export)
    timeline/      Event Timeline (filters, scrubber, detail, export, compare)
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

## 5. Storage & safety

- Session data: `data/sessions/<id>/events.jsonl` + `summary.json` (bounded by session; user
  can delete from Settings). Experiments: `data/experiments/<id>.json`.
- SQLite stores are session-scoped (`:memory:` by default, file-backed for replayable sessions).
- Input validation on every route (Pydantic + explicit bounds). No path parameters reach the
  filesystem. No secrets, no network calls, no telemetry — the backend binds localhost by
  default and performs zero outbound connections.
