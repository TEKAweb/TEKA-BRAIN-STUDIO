# GridWorld Integration — Feasibility Report

**Verdict: feasible today, with precisely-scoped limits — no core changes required.**
The Studio's GridWorld Lab is a *real* integration: every pixel rendered, every decision shown,
every reward recorded comes from an actual `teka_brain.learning.rl.gridworld.GridWorld` driven by
an actual 14-stage `IntegratedCognitiveLoop`.

## 1. What is directly supported (verified in code + smoke test)

| Feature | Brain API used | Notes |
| --- | --- | --- |
| Adjustable grid size | `GridWorldConfig(rows, cols)` | walls are clipped to bounds (`gridworld.py:56-59`); start/goal remain layout-pinned |
| 6 wall layouts | `WALL_LAYOUTS` (classic, shifted, goalflip, mirror, open, labyrinth) | each validated solvable by BFS in the Brain itself |
| Start position / goal location | `layout["start"] / layout["goal"]` | fixed per layout — changing them requires a core change (see §3) |
| Step reward / goal reward / slip probability / max steps | `GridWorldConfig(step_reward, goal_reward, slip_prob, max_steps)` | all real, all seed-deterministic |
| Step-by-step execution | adapter drives `run_step_cycle(ctx)` per step | mirrors `run_episode` internals exactly (incl. TD-01 end-of-episode contract) |
| Pause / resume / single-step / reset | adapter-level control of the step loop | trivially supported by the driver design |
| Multiple trials | repeated episodes in one session; `runner.evaluate` for greedy eval | Wilson CI on success rates |
| Session replay (proposed, NOT implemented in v0.1) | design: Studio-recorded JSONL event log + `derive_seed` re-simulation | same-seed re-simulation is bit-identical on the same runtime (Brain-pinned tests); the replay UI does not exist yet — recorded JSONL is inspectable in the Event Timeline |
| Observations vs environment state | `CycleContext.perception` vs `env.pos/.steps` | the UI renders both separately |
| Working memory / decision / memory panels | `ctx.wm_items`, `policy.traces`, store tables | live-updating |

## 2. What the Brain cannot do (rendered as "unavailable", never faked)

1. **User-drawn obstacles** — `WALL_LAYOUTS` is a closed dictionary (`environments.py:41-61`);
   the `GridWorld` constructor accepts only its string key. Custom walls need a core-side
   extension (e.g. accepting a wall set in `GridWorldConfig`). *Proposed, not implemented — the
   Studio will not patch the core silently.*
2. **Arbitrary start/goal placement** — pinned per layout; same reason as above.
3. **Native render()/trajectory export** — the Studio builds its own from public attributes;
   the Brain itself has no visualization API.
4. **"Learned" claims** — the UI never labels behavior as learned without the attached
   measurement (e.g. success-rate curve over episodes vs. baseline). Learning-related panels
   (routines, semantic facts, consolidated knowledge) show their real provenance and only appear
   once the mechanisms actually produced records.

## 3. What the adapter adds (labeled `origin: "adapter"`)

- Per-step event envelopes (`cognitive.step`) assembled from `CycleContext` + `DecisionTrace` +
  `policy.last_arbitration_trace` — all values observed on public APIs in-process.
- Routine-step decision attribution (`derived-routine-step`) because `ActStage` executes routine
  steps before `decide()` and records no trace row.
- Proposed (not implemented): a replay index (step→`seq` map) over the recorded event stream.

## 4. Honest experiment guidance (shown in the UI)

- Cold-start episodes are exploration-dominated (`plan_explore`/`policy_fallback`); richer
  decision sources (`assoc_prior`, `fact_reward`, `arbitration`) appear after training — the
  Studio shows the source distribution so this is visible rather than surprising.
- `labyrinth` is the bump-heavy stress layout (documented in the Brain's TEK01.5.1 work);
  success-rate differences between layouts are expected and real.
- Slip probability > 0 consumes env RNG — seeds remain fully deterministic via `derive_seed`.
