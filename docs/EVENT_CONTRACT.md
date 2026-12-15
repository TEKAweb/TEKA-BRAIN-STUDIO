# TEKA-BRAIN Studio — Event Contract v0.1 (EXPERIMENTAL)

> **Status: experimental.** The Brain (`teka_brain` 0.4.1) does not yet expose a stable,
> documented event API — its only native observability channel is the SQLite `event_log`
> table, polled via `MemoryStore.get_events()` (`teka_brain/memory/store.py:966-985`).
> This contract is therefore **a proposal by TEKA-BRAIN Studio**, implemented entirely in the
> Studio adapter on top of public Brain APIs. It is versioned (`contract_version: "0.1.0"`)
> and may change until the Brain adopts a native contract.

## 1. Design rules

1. **Two origins, always labeled.** Every event carries `origin`:
   - `"brain"` — a native row from the Brain's `event_log` (verbatim `channel`, `event_type`,
     `level`, `data`, and the Brain's own `ts`).
   - `"adapter"` — an event the Studio adapter assembles from values it *observed* on public
     Brain APIs in-process (stage results, decision traces, environment state). The adapter
     never invents values; derived fields are computed from those observations and marked
     `derived: true` where they interpret rather than copy.
2. **Monotonic, dense ids.** `seq` is a per-session monotonic integer assigned by the recorder,
   so clients can resume with `?since_seq=`.
3. **Bounded buffers.** The in-memory ring buffer is capped (default 20,000 events); the JSONL
   file per session is the durable record. No unbounded growth.
4. **No wall-clock-only causality.** Cognitive ordering uses `(episode, step, stage_index)`;
   wall-clock `ts` is presentational metadata only.
5. **Nothing is rendered that was not observed.** Missing information is exposed as `null`
   with an explicit `unavailable_reason` — the UI renders "unavailable", never a placeholder.

## 2. Envelope

```json
{
  "seq": 1042,
  "contract_version": "0.1.0",
  "session_id": "s-3f9c…",
  "ts": 1765812345.123,
  "origin": "brain" | "adapter",
  "kind": "…see §3…",
  "episode": 0,
  "step": 3,
  "derived": false,
  "data": { }
}
```

## 3. Kinds

| `kind` | `origin` | Emitted when | `data` highlights |
| --- | --- | --- | --- |
| `session.created` | adapter | session constructed | config snapshot, brain version/release, seeds, component availability |
| `episode.started` | adapter | `env.reset()` after `agent.start_episode()` | episode index, start state, Q-based prediction (null if agent has no Q) |
| `stage` | adapter | each `StageResult` of `run_step_cycle` | `stage`, `ok`, `duration_ms`, `error`, `stage_index`, `output` (JSON-safe) |
| `cognitive.step` | adapter | after the 12 actionable stages of a step | the full step envelope (§4) — the primary payload for Live Cognition / Decision Inspector |
| `brain.event` | brain | whenever a new `event_log` row appears while polling | verbatim row: `channel`, `event_type`, `level`, `data` |
| `episode.finished` | adapter | `done` or `max_steps` | `return`, `steps`, `success`, stage timing totals, decision record from `policy.after_episode()` |
| `session.reset` | adapter | explicit reset | reason |
| `trial.summary` | adapter | end of each trial (multi-trial runs) | per-trial metrics |

## 4. `cognitive.step` payload (the heart)

```jsonc
{
  "state": 12,
  "state_rc": [1, 3],
  "perception": { /* verbatim CycleContext.perception */ },
  "context_name": "gridworld:classic",
  "wm_items": [ /* WorkingMemory.snapshot_contents() tail */ ],
  "associated": [ /* [node_id, energy] pairs from AssociationEngine.retrieve_for_state */ ],
  "selection": { "routine_id": null, "score": 0.0,
                 "reason": "abstained:no_candidate_with_validated_evidence",
                 "components": {} },
  "knowledge": [ /* semantic fact dicts, ≤5, with confidence + validation_status */ ],
  "plan": { /* Plan.to_dict(): chosen{strategy,steps,expected_success,evidence}, alternatives, n_subgoals */ },
  "decision": {
    "source": "plan_explore | policy_weighted | assoc_prior | fact_reward | fact_avoid | arbitration | wm_replan_explore | policy_fallback | wm_guard_replaced | routine_precondition_break",
    "action": 2, "action_name": "left",
    "excluded": [ ],
    "details": { /* verbatim DecisionTrace.details */ },
    "origin_note": null            // "derived-routine-step" when ActStage took the routine path (no decide() trace exists)
  },
  "arbitration": { /* full ArbitrationResult.to_dict(): trace{candidates_received, trust_evaluations,
                     legality_filtered, scores, conflicts, abstention, selected_id, selected_action} or null */ },
  "stage_timings": { "perceive": 0.01, "…": 0.0 },
  "step_result": { "reward": -0.04, "obs": 7, "done": false, "success": false, "moved": true },
  "env": { "pos": [1, 2], "steps": 4, "done": false },
  "memory_after": {
    "episodic_total": 128, "semantic_active": 6, "association_edges": 118,
    "wm_size": 12
  }
}
```

Notes:
- `decision.origin_note = "derived-routine-step"` marks the only adapter-*derived* source label
  (the Brain executes routine steps inside `ActStage` before `decide()` and records no trace row).
- `arbitration` is `null` unless the arbitration path actually ran this step
  (the Brain runs it only in the safe-fallback path, `decision.py:602-738`).
- `associated` energies are real spreading-activation outputs; the UI labels them
  *activation energy*, not confidence.

## 5. REST/WebSocket surface (Studio API, experimental)

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/system/capabilities` | brain availability/version, per-component probe results, active mode (`real`/`demo`) |
| `POST /api/v1/sessions` | create a session (validated `SessionConfig`) |
| `GET /api/v1/sessions/{id}` | full snapshot: env, episode state, memory stats, counters |
| `POST /api/v1/sessions/{id}/step` | run N step-cycles (`{"steps": 1}`) |
| `POST /api/v1/sessions/{id}/episode` | run to the end of the current episode |
| `POST /api/v1/sessions/{id}/trials` | run `count` full episodes, return summaries |
| `POST /api/v1/sessions/{id}/reset` | reset env + policy episode state |
| `GET /api/v1/sessions/{id}/events?since_seq=&kind=&limit=` | buffered events |
| `WS /api/v1/sessions/{id}/events/stream` | live event fan-out (JSON envelopes) |
| `GET /api/v1/sessions/{id}/memory/{episodic,semantic,associations,working,routines,skills,goals}` | memory inspection (typed query params, validated) |
| `GET /api/v1/sessions/{id}/decisions?limit=&episode=` | decision traces + aggregated source counts |
| `GET /api/v1/sessions/{id}/metrics` | episode summaries, stage stats, source counts, memory growth |
| `POST /api/v1/experiments` · `GET /api/v1/experiments` · `GET /api/v1/experiments/{id}` · `?format=csv` | experiment lab |
| `GET /api/v1/demo/dataset` | demo dataset (recorded real run, clearly labeled) |

## 6. Backpressure & safety

- WebSocket clients that fall behind receive a `stream.truncated` notice with the lost range;
  they re-sync via `?since_seq=`. The recorder never blocks the cognitive loop.
- All query parameters are validated (bounds-capped `limit`s); session ids are server-generated
  UUIDs; the API never accepts filesystem paths from clients.
- The Studio performs **no network I/O** except listening on its configured host/port; no
  telemetry, no external calls, no embedded third-party scripts.
