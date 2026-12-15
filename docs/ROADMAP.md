# Roadmap — Phased Implementation Plan & Status

| Phase | Scope | Status | Evidence |
| --- | --- | --- | --- |
| **0 — Repository & integration audit** | Full audit of `TEKAweb/TEKA-BRAIN`, capability matrix, integration-point decision | **DONE** | [INTEGRATION_REPORT.md](INTEGRATION_REPORT.md) (audit grounded in file:line references; smoke test of a real 14-stage episode) |
| **1 — Architecture & event contract** | Adapter pattern, Event Contract v0.1, mode design | **DONE** | [EVENT_CONTRACT.md](EVENT_CONTRACT.md), [ARCHITECTURE.md](ARCHITECTURE.md) — contract labeled *experimental* |
| **2 — Minimal working Studio shell** | Repo scaffold, FastAPI app, React+TS shell, design system, 9 routes | **DONE** | backend tests + frontend `tsc && vite build` |
| **3 — Real Brain adapter** | `brain_loader` capability probe, `CognitiveSession` step driver, EventRecorder (ring buffer + JSONL + WS fan-out) | **DONE** | adapter runs a real cognitive episode; demo dataset generated **from a recorded real run** |
| **4 — Cognitive Activity Map** | 14 real stage nodes, live pulses from `stage` events, per-stage detail (ok/error/duration/output), unavailable-stage rendering | **DONE** (component-level; stage availability follows the real session config) |
| **5 — Memory Explorer** | episodic/semantic/associations/working/routines/skills views, provenance + confidence + validation status, memory-count growth per step | **DONE except snapshot diff** (before/after *record diff* view does not exist in v0.1 — only per-step memory counts + uncertainty panel; retrieval-cue audit & unified confidence marked unavailable honestly) |
| **6 — Decision Inspector & Timeline** | decision timeline, full anatomy panel (context/options/evidence/trust/scores/conflicts/abstention/selected/excluded/outcome), event timeline w/ filters, export | **DONE** (missing decision info rendered as "unavailable") |
| **7 — GridWorld integration** | interactive lab: layouts, params, seed, step/play/reset/trials, side panels (env vs observation vs WM vs decision) | **DONE except replay UI** (JSONL recording exists and is timeline-inspectable; the re-simulation replay view is proposed, see feasibility report; fixed layouts; custom walls = *not yet possible*) |
| **8 — Experiment Lab** | arms (mechanism + memory toggles), seeds, episodes, metrics with Wilson CI, JSON/CSV export, comparison, raw logs | **DONE** (no benchmark numbers are displayed unless produced by a run in the user's browser session/backend) |
| **9 — Documentation, testing, release prep** | README, developer guide, in-app docs, CI workflow, test suite | **DONE for v0.1** — open items listed below |

## Open items (next milestones)

1. **Backend-side experiment queue** for long runs (>1000 episodes) with progress streaming
   (current runner is synchronous with strict caps).
2. **Session persistence UI** (list/restore/delete recorded sessions) — recording already exists.
3. **Light theme** refinement pass (tokens exist; contrast audit pending).
4. **Proposed core-side collaboration points** (require Brain maintainer approval — *not* done):
   - `GridWorldConfig` accepting custom wall sets / start / goal
   - an optional observer hook on `ActStage` emitting `decision` events for routine steps
   - a native event contract replacing this Studio-proposed one
5. **Package the Studio backend** for `pip install teka-brain-studio` with an optional
   `teka-brain` extra.

## Claim discipline

A phase is only marked DONE when its data path — not merely its UI — is real. Phases 4–8 are
fed by the adapter's event stream generated from actual Brain execution; demo mode uses a
committed dataset that was **recorded from a genuine seeded run** of the real Brain through the
same adapter, and every demo view is labeled as such.
