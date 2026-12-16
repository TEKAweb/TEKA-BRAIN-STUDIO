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
5. **Nothing is rendered that was not observed.** Missing information is exposed as `null` / a
   missing field, and the UI renders it as "unavailable" — never a placeholder value. (A typed
   `unavailable_reason` field is planned but NOT implemented in v0.1; see §8.)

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
| `session.closed` | adapter | session teardown (explicit delete or server shutdown) — emitted BEFORE the recorder closes so live clients see it | `reason` (`"explicit"` / `"server shutdown"`) |
| ~~`trial.summary`~~ | — | **not implemented in v0.1** — multi-trial results are returned in the REST body of `POST .../trials`, not as events | — |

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
    // actual source values emitted in v0.1 (all real Brain trace sources plus
    // two adapter-derived labels; enum matches the demo dataset counts):
    "source": "plan_explore | policy_weighted | policy_fallback | assoc_prior | fact_reward | fact_avoid | arbitration | wm_replan_explore | wm_guard_replaced | wm_guard_active | routine_precondition_break | plan_routine* | plan_policy_step* | legacy_agent_act*",
    "action": 2, "action_name": "left",   // action_name may be absent on derived decisions
    "excluded": [ ],
    "details": { /* verbatim DecisionTrace.details */ }
  },
  "decision_origin_note": null   // SIBLING of decision (not inside it): "derived-routine-step" (routine path — no decide() trace exists) or "derived-no-decision-policy" (random agent)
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
- `decision_origin_note = "derived-routine-step"` marks the only adapter-*derived* routine attribution
  (the Brain executes routine steps inside `ActStage` before `decide()` and records no trace row);
  `"derived-no-decision-policy"` marks steps where no decision policy is installed (random agent).
  Steps carrying a note are also flagged `derived: true` on the envelope.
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
| `GET /api/v1/sessions/{id}/events?since_seq=&kind=&limit=` | buffered events (+ `oldest_seq`, `lifetime_emitted`, `dropped_from_buffer` — honest re-sync support) |
| `WS /api/v1/sessions/{id}/events/stream` | live event fan-out (JSON envelopes) |
| `GET /api/v1/sessions/{id}/memory/{episodic,semantic,associations,working,routines,skills,goals}` | memory inspection (typed query params, validated) |
| `GET /api/v1/sessions/{id}/decisions?limit=&episode=` | decision traces + aggregated source counts |
| `GET /api/v1/sessions/{id}/metrics` | episode summaries, stage stats, source counts, memory growth |
| `POST /api/v1/experiments` · `GET /api/v1/experiments` · `GET /api/v1/experiments/{id}` · `?format=csv` | experiment lab |
| `GET /api/v1/demo/dataset` | demo dataset (recorded real run, clearly labeled) |

## 6. Backpressure & safety

- WebSocket slow-client behavior (implemented 2026-12-16): the per-client queue is
  bounded; when it is full, the Studio **stops delivering and freezes the queue** for
  that client, counts the drops, and enqueues a `stream.truncated` control frame that
  is always the last frame the slow client reads. The notice carries the cumulative
  `dropped_total` (kept up to date while the client is behind) and `resume_from_seq`
  (the first seq the client missed) so the client can re-sync via
  `GET /api/v1/sessions/{id}/events?since_seq=<resume_from_seq>`. The cognitive loop is
  never blocked by a slow client. The session JSONL file always holds the complete
  record.
- WS control frames (`seq: null` — not part of the event sequence):
  `stream.synced` (after buffer replay; includes `oldest_seq` and a `gap` flag when
  the requested `since_seq` predates the ring buffer), `stream.ping` (every 15 s of
  quiet), `stream.truncated` (slow-client notice, §6 above), `session.closed`
  (followed by a clean server-side close).
- All query parameters are validated (bounds-capped `limit`s); session ids are server-generated
  UUIDs; the API never accepts filesystem paths from clients.
- The Studio performs **no network I/O** except listening on its configured host/port; no
  telemetry, no external calls, no embedded third-party scripts.

## 7. Session lifecycle & retention (implemented 2026-12-16)

- `GET /api/v1/sessions` returns ids **plus** per-session lifecycle state
  (`starting → active → closing → closed | close_failed`) and manager stats
  (created/rejected/closed totals, cleanup failures with error text).
- Snapshots carry `state`, `closed_at`, `close_error`, a `retention` block
  (adapter-list windows: retained vs discarded, with the cap) and `event_retention`
  (ring-buffer: `lifetime_emitted` vs `retained` vs `dropped_from_buffer`, JSONL line
  counts). Lifetime totals and retained windows are reported separately — never
  conflated.
- Creating beyond the session cap is refused (HTTP 429) with guidance; terminal-state
  sessions are purged first. The Studio never silently evicts a live session.
- Operations on a closed session return **409**; deletion waits for in-flight work
  (per-session serial executor) so a step and a delete can never race the store.
- `session.closed` is emitted before teardown; WebSocket clients see it, then the
  socket closes cleanly.

## 8. Documented-but-not-implemented (honesty ledger, v0.1)

| Item | Status |
| --- | --- |
| `unavailable_reason` typed field | planned — missing values are `null`/absent today |
| `trial.summary` event kind | planned — trial results travel in the REST body today |
| Session replay (JSONL re-simulation UI) | proposed (GRIDWORLD_FEASIBILITY §3) — not implemented |
