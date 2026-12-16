<div align="center">

# TEKA-BRAIN STUDIO

### See the cognition. Inspect the decisions. Trust the evidence.

**An interactive laboratory for the TEKA-BRAIN cognitive architecture —
built to make real cognition observable, not to simulate intelligence.**

REAL mode · offline-first · no LLM required · no GPU · no telemetry

</div>

---

> **This is not an AI pretending to think.**
> It is a cognitive system whose internal mechanisms can be inspected, tested, and questioned.
>
> Studio is the observatory for [TEKAweb/TEKA-BRAIN](https://github.com/TEKAweb/TEKA-BRAIN) —
> an offline-first cognitive architecture (Q(λ)-learning core, 14-stage cognitive loop, four
> memory systems on SQLite, a central arbitration engine, and metacognition). Studio connects to
> a *real* Brain execution through a read-only adapter and lets you watch, step, inspect,
> and experiment — with every claim traceable to a recorded event.

---

## The idea in 60 seconds

| Traditional "AI dashboard" | TEKA-BRAIN Studio |
| --- | --- |
| Fake neural-network animations | A **real 14-stage cognitive loop**, highlighted by actual stage events |
| Arbitrary percentages and fake confidence | **Measured** durations, Wilson bounds, per-store confidence semantics |
| A chatbot pretending to reason | The **Decision Inspector**: evidence, trust tiers, conflicts, abstentions, rejected alternatives — exactly as the Brain recorded them |
| Marketing claims of "learning" | Learning curves computed from **your own runs**, with reproducible seeds |
| Mystical outputs | Missing information is rendered as **"unavailable"** — the system is allowed to say *I don't know* |

## Two modes — always labeled

- **REAL** — connected to an actual `teka_brain` execution. Live events over WebSocket,
  real memory stores, real arbitration traces. Capability probes decide this honestly.
- **DEMO** — a deterministic, clearly labeled dataset **recorded from a genuine seeded Brain
  run** through this same adapter (provenance embedded: brain version, seeds, timestamp).
  Explore the full interface without installing the Brain. Never presented as live execution.

Every visualization indicates its data source. Events carry `origin: brain | adapter`;
adapter-derived attributions are flagged `derived`.

## What you can do

1. **Live Cognition** — watch the Cognitive Activity Map: all 14 real stages
   (`perceive → … → consolidate → metacognition`), active-by-event highlighting, per-stage
   timing, click any stage for its last recorded result. Uninstalled subsystems render as
   *not installed* — never as active.
2. **GridWorld Lab** — start a real agent (Q-learning / Watkins Q(λ) / random baseline) in the
   Brain's six validated wall layouts. Step, play, finish episodes, run trials, reset.
   Environment state vs. agent observation vs. working memory vs. decision, side by side.
   No hardcoded paths, no secret pathfinding — the Brain's own loop decides everything.
3. **Memory Explorer** — episodic records with `origin / source / validation_status /
   confidence / evidence`, semantic facts with contradiction and supersession history, Hebbian
   association graph, working memory, versioned routines with Wilson-bound confidence,
   skills, consolidation logs. Stored / retrieved / inferred / external information is
   distinguished by its real provenance fields.
4. **Decision Inspector** — the full anatomy of any recorded decision: context, options,
   plan alternatives with evidence, arbitration (trust evaluations, score breakdowns, conflicts,
   typed abstentions), selected action, excluded actions, outcome. Nothing explained after the
   fact; missing decision info marked unavailable.
5. **Event Timeline** — the chronological event explorer: filters by kind/origin, JSON search,
   detail panel, export to JSON/CSV, session comparison.
6. **Experiment Lab** — multi-arm experiments with per-mechanism ablation toggles
   (`wm_guard`, `plan_execution`, `assoc_prior`, `fact_guidance`, `meta_steering`), memory
   subsystem toggles, official seed streams, Wilson CIs, CSV/JSON export, persisted history.
   No invented benchmark numbers — metrics are computed from runs executed in your backend.
7. **Developer Docs** — quick start, integration examples, the event contract, the stability
   ladder, troubleshooting.
8. **Settings** — theme, mode override, data controls, and the privacy statement.

## Quick start

```bash
# 1 — the Brain (cognitive engine; separate repo, NumPy-only runtime)
git clone https://github.com/TEKAweb/TEKA-BRAIN.git brain-src

# 2 — the Studio backend
pip install -e "backend/[dev]"
export TEKA_BRAIN_PATH="$PWD/brain-src"     # optional if ./brain-src exists
uvicorn teka_studio.app:app --host 127.0.0.1 --port 8741

# 3 — the Studio frontend
cd frontend && npm install && npm run dev   # http://localhost:5173
```

Without step 1 the Studio still runs in **demo mode** — no faked REAL mode, ever.

Production single-origin serving: `cd frontend && npm run build`, then start the backend —
it serves `frontend/dist` automatically.

## Architecture

```
TEKA-BRAIN CORE  (teka_brain 0.4.1 — untouched)
    |  public APIs only: run_step_cycle · policy.traces · arbitration traces ·
    |  MemoryStore getters · GridWorld public attrs
BRAIN ADAPTER  (backend/teka_studio — the only layer that imports teka_brain)
    |  in-process driver + EventRecorder (contract v0.1, origin-tagged, bounded)
    +--> Event stream (ring buffer + JSONL + WebSocket fan-out)
    +--> State / Memory / Decision inspection
STUDIO BACKEND  (FastAPI — validated, bounded, local-first, no outbound I/O)
STUDIO FRONTEND (React 18 + TypeScript strict + Vite — hand-rolled SVG, no chart libs)
```

Read the full Phase-0 deliverables in [`docs/`](docs):

- [INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md) — repository audit + capability matrix
  (implemented / partial / proposed / not-yet-possible, with file:line evidence)
- [EVENT_CONTRACT.md](docs/EVENT_CONTRACT.md) — the proposed event schema (**experimental**)
- [ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [API_EXAMPLES.md](docs/API_EXAMPLES.md) — minimal working curl/WS examples for every feature
- [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — real failure modes and their fixes
- [PERFORMANCE.md](docs/PERFORMANCE.md) — measured latency/memory/concurrency numbers + known bottlenecks
- [AUDIT_REPORT.md](docs/AUDIT_REPORT.md) — independent engineering audit + remediation ledger
- [GRIDWORLD_FEASIBILITY.md](docs/GRIDWORLD_FEASIBILITY.md)
- [ROADMAP.md](docs/ROADMAP.md) · [RISK_REGISTER.md](docs/RISK_REGISTER.md)

## Engineering quality

- **Backend:** typed Pydantic schemas, strict bounds on every route, bounded event buffers with
  visible retention counters, per-session JSONL, deterministic session lifecycle (idempotent
  close, 409 after close, 429 instead of silent eviction), WebSocket slow-client notices
  (`stream.truncated`), capability probes with honest degradation, **52 tests**
  (`pytest backend/tests`) that run the *real* Brain when present (and skip with declared
  reasons when absent — 18 pass / 34 declared skips with no Brain).
- **Frontend:** `strict` TypeScript (`noUnusedLocals`, `noUncheckedIndexedAccess`), zero runtime
  dependencies beyond React + Router, hand-rolled SVG visualizations, keyboard controls,
  responsive down to mobile, dark/light themes, accessible contrast, automatic WebSocket
  reconnection with REST re-sync and visible drop notices.
- **CI:** backend tests (with and without the Brain) + frontend typecheck/build + secret scan
  (`.github/workflows/ci.yml`).
- The Brain's own test suite is never touched; Studio modifies **zero** core files.

## Honest limitations (v0.1)

- Wall layouts, start and goal positions are fixed by the Brain (user-drawn obstacles =
  *not yet possible* without core changes — documented, not faked).
- The Brain has no push-event API: the Studio polls `event_log` in-process and fans events out
  itself; routine-step decision attribution is adapter-derived (flagged).
- The Brain's `get_events` has no id cursor, so per-step polling cost grows with session
  length (measured in [PERFORMANCE.md](docs/PERFORMANCE.md); mitigate by resetting long
  sessions — an upstream `since_id` parameter is requested, not patched).
- Long-lived sessions grow in memory (Brain-owned decision traces, ~7.4 KB/step measured);
  adapter-owned lists are capped with visible discard counters; export + fresh session for
  multi-hundred-episode runs.
- Cross-machine bitwise replay is not guaranteed (OpenBLAS dispatch — the Brain's E12 forensics).
- Association edges carry weight/support but no confidence (Brain design); confidence semantics
  differ per store and are displayed with their real definitions.

## Credits & license

Built on top of **TEKA-BRAIN (TEK01)** by TEKAweb — an offline-first experimental cognitive
architecture. Studio is MIT-licensed like the Brain; the cognitive engine remains an
independent project and is not modified by this repository.

<div align="center">
<sub>TEKA-BRAIN STUDIO — SEE THE COGNITION · INSPECT THE DECISIONS · TRUST THE EVIDENCE</sub>
</div>
