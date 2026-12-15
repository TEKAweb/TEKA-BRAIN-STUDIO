# TEKA-BRAIN Studio — Integration Report (Phase 0)

**Status:** complete · **Date:** 2026-12-15 · **Audited Brain:** `TEKAweb/TEKA-BRAIN` @ `tek01.6-dev` line, package version `0.4.1` (release `TEK01.4.1` + unmerged TEK01.6 phase 0–2 work on the default branch)

> Method: the complete repository was read (139 Python files, ~23.7k LOC, 25 test files, 60+ docs).
> Every statement below is grounded in actual code (file:line references into the Brain repo).
> Nothing in this report is inferred from the README alone; where the README claims more than the
> code delivers, this report reports the code.

---

## 1. What the Brain actually is

TEKA-BRAIN (TEK01) is an **offline-first experimental cognitive architecture** built around a
tabular RL core (Q-learning / Watkins Q(λ)) that learns in a 9×9 GridWorld family, wrapped by:

| Subsystem | Implementation | Key API surface |
| --- | --- | --- |
| 14-stage cognitive loop (v2) | `teka_brain/core/cognitive_loop_v2.py:454` | `IntegratedCognitiveLoop.run_step_cycle(ctx, episode_end=...)`, `replace_stage()`, `stage_stats` |
| Decision policy (opt-in) | `teka_brain/core/decision.py:184` | `CognitiveDecisionPolicy.decide(ctx) -> (action, DecisionTrace)`; per-step rows in `.traces` |
| Arbitration engine (TEK01.6 phase 2) | `teka_brain/core/arbitration/arbitration.py:56` | `arbitrate(List[(ActionCandidate, [Evidence])]) -> ArbitrationResult` (trust → legality → scoring → conflict → abstention) |
| Planner | `teka_brain/core/planning.py` | `LightweightPlanner.generate(env, agent, state, context) -> Plan` |
| Routine system | `teka_brain/memory/routine_registry.py`, `core/routine_exec.py` | discovery → versioned registry → Wilson-LB confidence-gated `RoutineSelector.select()` → controlled `RoutineExecutor` |
| Episodic memory | `teka_brain/memory/episodic.py` on SQLite `MemoryStore` | `add_transition()`, `partial_cue_search()`, records with `origin/source/validation_status/confidence/evidence` |
| Semantic memory | `teka_brain/memory/semantic.py` | SPO facts with `confidence`, `validation_status` (verified/unverified/contradicted), `history`, `superseded_by`; `detect_contradictions()`, `knowledge_gaps()` |
| Associative memory | `teka_brain/memory/associations.py` | Hebbian graph + spreading activation `activate()` / `retrieve_for_state()` |
| Working memory | `teka_brain/memory/working.py` | salience-decay capacity buffer, `items()` snapshot |
| Procedural memory | `teka_brain/memory/procedural.py` | versioned skills with benchmarks |
| Consolidation | `teka_brain/memory/consolidation.py` | verified-only fact extraction, beta-posterior confidence, contradiction flagging, undo |
| Adaptive forgetting | `teka_brain/memory/forgetting.py` | retention scoring, soft archive, recovery |
| Metacognition | `teka_brain/memory/metacog.py`, `metacog_v2.py` | predictions, calibration/Brier, `should_abstain()`, strategy effectiveness |
| Goals | `teka_brain/core/goals.py` | authorization-gated goal tree |
| External-AI boundary | `teka_brain/ai/adapter.py`, `connectors.py`, `orchestrator.py` | authorization tokens, validation gate, quarantine; external output always `unverified` |
| GridWorld | `teka_brain/learning/rl/gridworld.py` | `GridWorld(GridWorldConfig, seed)`, `reset()`, `step(a) -> StepResult(obs, reward, done, success)`; 6 fixed wall layouts |
| Experiment framework | `teka_brain/experiments/common.py`, `registry.py` | `ExperimentResult` JSON with pre-registered criteria + environment fingerprint; 16 registry experiments |
| Statistics | `teka_brain/learning/rl/metrics.py` | Welch-t, Mann-Whitney, Cohen's d, Wilson CI |

Runtime dependencies: **NumPy only**. No network I/O anywhere (grep-audited by the Brain's own CI).
Test suite: **~320 tests across 25 files**, all passing at HEAD.

## 2. Capability matrix (Studio integration view)

Legend — **✅ implemented** (verified in code): the Studio can rely on it today.
**🟡 partial**: data exists but only in-memory / partially surfaced.
**🔵 proposed**: this report proposes it; does not exist yet.
**⛔ not possible without core changes**: the Brain's API cannot express it.

### 2.1 Live cognitive observation

| Capability | Status | Evidence / constraint |
| --- | --- | --- |
| Drive one 14-stage cycle at a time | ✅ | `run_step_cycle(ctx)` is public; the Brain's own tests drive stages this way (`tests/test_cognitive_loop_planning_tek01_4_1.py`) |
| Per-stage result (ok / error / output / duration_ms) | ✅ | `StageResult` dataclass (`cognitive_loop_v2.py:40`) |
| Real state perception (walls, goal, position) | ✅ | `CycleContext.perception` via `represent_state()`; `env.walls/.start/.goal/.pos/.steps` public |
| Working-memory contents per step | ✅ | `ctx.wm_items`, `WorkingMemory.items()` (in-memory by design) |
| Associative retrieval per step | ✅ | `ctx.associated` (spreading-activation hits) |
| Routine selection + abstention reason per step | ✅ | `ctx.selection` (`SelectionResult.reason` incl. `abstained:<why>`) |
| Retrieved knowledge (verified/unverified facts) | ✅ | `ctx.knowledge` |
| Plan with chosen strategy + alternatives + evidence | ✅ | `ctx.plan.to_dict()` |
| Per-decision trace (source, action, excluded, details) | 🟡 | `CognitiveDecisionPolicy.traces` exists **in memory only**; the Studio adapter reads it in-process — no other process can see it |
| Full arbitration trace (candidates, evidence, trust, scores, conflicts, abstention) | 🟡 | `policy.last_arbitration_trace` in memory; persisted to `event_log` **only** when "interesting" (`decision.py:720-725`) |
| Routine-step decision attribution | 🟡 | ActStage executes routine steps **before** `decide()`; no DecisionTrace row is emitted for them. Studio derives `source="plan_routine"` from observed context and labels it `origin: adapter` |
| Push/subscribe event stream | ⛔ | No callback/observer/pub-sub anywhere (package-wide grep). Sole mechanism: SQLite `event_log` via `record_event`/`get_events` (poll-based) → **Studio adapter polls in-process and fans out over WebSocket itself** |
| v2 loop writing `decision_log` table | ⛔ | Only the legacy v1 loop writes `decision_log` (`cognitive_loop.py:200-207`); v2 never does. Studio surfaces v2 decisions from the in-process adapter instead |

### 2.2 Memory inspection

| Capability | Status | Evidence / constraint |
| --- | --- | --- |
| Episodic records with provenance + confidence + validation | ✅ | `Experience` dataclass (`store.py:39-83`): `origin`, `source`, `evidence`, `validation_status ∈ {verified, unverified, contradicted}`, `temporal_state`, `importance`, `confidence`, `access_count`, `occurrences`, `archived` |
| Semantic facts with contradiction & supersession history | ✅ | `get_facts()` rows include `history`, `superseded_by`, `validation_status`; `SemanticMemory.detect_contradictions()` |
| Associations (graph edges with weight/support/kind) | ✅ | `get_all_associations()` — **no confidence field on edges** (computed weakness only) |
| Working memory snapshot | ✅ | in-memory; no provenance fields (honest limitation) |
| Skills / routines with versioned history | ✅ | `skill_history()`, `RoutineRecord.to_dict()` incl. `provenance`, `outcome_log`, Wilson-LB `confidence()` |
| Retrieval-cue audit ("who queried me") | ⛔ | `touch()` bumps counters but records no cue; `partial_cue_search` auto-touches, plain queries are invisible |
| Unified confidence scale | ⛔ | episodic/semantic/routine confidence have different semantics; Studio displays them per-store with their real definitions |

### 2.3 GridWorld integration

| Capability | Status | Evidence / constraint |
| --- | --- | --- |
| Programmatic env with fixed seed | ✅ | `GridWorld(GridWorldConfig(...), seed)`; slip-noise + agent RNG deterministic via `derive_seed(base_seed, stream)` (SHA-256 stream derivation, `config.py:311-328`) |
| Step-by-step external control | ✅ | `reset()`/`step()` public; adapter mirrors the exact `run_episode` driver sequence |
| Wall layout variety | 🟡 | exactly 6 fixed layouts (`environments.py:41-61`): classic, shifted, goalflip, mirror, open, labyrinth — **all designed for 9×9**; `rows/cols` are configurable but start/goal are pinned to (0,0)/(8,8) |
| User-drawn obstacles | ⛔ | `WALL_LAYOUTS` is a closed lookup; no custom-wall API. Listed as *not yet possible without a core change* — the Studio will not fake it |
| render() / serialization | ⛔ | none exists; Studio renders from public attributes (`walls`, `start`, `goal`, `pos`) |
| Trajectory recording for replay | 🔵 | no recorder in the Brain; **Studio records one** (per-step JSONL events), and seed-determinism makes re-simulation bit-exact |
| Multi-trial + evaluation | ✅ | `runner.train/evaluate`, `EvalStats`, Wilson CI |
| Agents | ✅ | `QLearningAgent`, `WatkinsQLambdaAgent`, `ActiveListWatkinsAgent`, `FeatureQLearningAgent`, `SimilarityRetrievalAgent`, transfer agents, `RandomAgent` |
| "Learned behavior" claims | ⚠️ policy | learning is only claimed from measured metrics (e.g. success-rate curves); the UI will present curves, never the word "learned" without an attached measurement |

### 2.4 Experiments

| Capability | Status |
| --- | --- |
| Per-mechanism ablation toggles | ✅ `CognitiveDecisionConfig` has 5 independent toggles (`wm_guard`, `plan_execution`, `assoc_prior`, `fact_guidance`, `meta_steering`) |
| Memory-mechanism toggles | ✅ loop accepts `associations=None`, `semantic=None`, `executor=None`, `planner=None` honestly (`_NullStage`) |
| Seeds & reproducibility | ✅ official stream names + `derive_seed`; same-seed runs bit-identical (pinned by tests) |
| Resource measurement | ✅ `experiments/common.py` `peak_ram_mb()`, `cpu_seconds()` |
| Statistics | ✅ Welch/Mann-Whitney/Cohen-d/Wilson importable from `teka_brain.learning.rl.metrics` |

## 3. Safest integration points (decision)

1. **In-process adapter (chosen).** The Studio backend imports `teka_brain` as a library
   (`TEKA_BRAIN_PATH` env or pip-installed), constructs the full cognitive stack from public
   constructors, and drives `run_step_cycle()` step-by-step — the exact pattern the Brain's own
   test suite uses. It reads (never mutates) `policy.traces`, `policy.last_arbitration_trace`,
   `loop.stage_stats`, `store` tables. **Zero core-code changes required.**
2. **Adapter-emitted event stream.** The Brain has no push events, so the adapter emits a
   structured event envelope per step (see [EVENT_CONTRACT.md](EVENT_CONTRACT.md)), tagged
   `origin: "brain"` (native `event_log` rows) or `origin: "adapter"` (structured step envelopes
   the adapter assembles from public API outputs). Everything the frontend shows traces to one of
   these two; nothing is synthesized after the fact.
3. **Isolated storage.** Sessions run on `MemoryStore(":memory:")` or a session-scoped SQLite file
   under the Studio data dir — the user's `data/brain.db` is never touched.
4. **Provenance preservation.** Brain-native event rows keep their `ts`, `channel`, `level`,
   `event_type`, `data` verbatim; adapter events carry the episode/step coordinates the Brain
   computed (`ctx.episode_idx`, `ctx.step_idx`), plus wall-clock receive time.

## 4. Already implemented / Partially / Proposed / Not yet possible (summary)

- **Already implemented (Studio relies on it):** everything in §2 marked ✅ — the complete
  cognitive stack, memory subsystems with provenance, arbitration anatomy, GridWorld, seeds,
  statistics, experiment toggles.
- **Partially implemented:** per-decision + arbitration traces (in-memory only — solved by the
  in-process adapter), event observability (poll-only — solved by adapter fan-out), wall layouts
  (fixed set), decision attribution for routine steps (derived, labeled `origin: adapter`).
- **Proposed (this repo, labeled experimental):** the Studio Event Contract, session/replay
  JSONL format, the experiment-runner JSON/CSV schema, the HTTP/WebSocket inspection API.
- **Not yet possible (honest):** user-drawn obstacles, retrieval-cue audit, unified confidence
  scale, cross-machine bit-exact replay (BLAS-dependent, documented by the Brain's own E12
  forensics), push subscriptions from inside the Brain core without a patch.

## 5. Brain version pinning

The Studio adapter targets the interfaces audited above and reports the detected Brain version
(`__version__`/`RELEASE`) in `/api/v1/system/capabilities`. If an interface is missing at import
time, the Studio degrades to **demo mode** and reports exactly which capability probe failed —
it never fakes REAL mode.
