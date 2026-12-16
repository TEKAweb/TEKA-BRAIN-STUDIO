"""CognitiveSession — the real Brain adapter.

Builds a full cognitive stack from public ``teka_brain`` constructors and drives
``IntegratedCognitiveLoop.run_step_cycle()`` one step at a time, exactly
mirroring the Brain's own ``run_episode`` sequence (including the TD-01
end-of-episode contract). It reads — never mutates — decision traces,
arbitration traces, stage results, and store tables, and emits contract-v0.1
events. No core code is modified; nothing shown to the user is synthesized.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, is_dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .brain_loader import BrainHandle
from .config import StudioSettings
from .events import EventRecorder
from .schemas import SessionConfig


class SessionClosedError(RuntimeError):
    """Raised when an operation targets a session that is closing/closed."""


class SessionLimitError(RuntimeError):
    """Raised when creating a session would exceed the configured cap."""


# Lifecycle states (reported verbatim in snapshots and manager details):
#   starting → active → closing → closed | close_failed
SESSION_ACTIVE = "active"
SESSION_CLOSED = "closed"
SESSION_CLOSE_FAILED = "close_failed"
SESSION_CLOSING = "closing"
SESSION_STARTING = "starting"
_TERMINAL_STATES = (SESSION_CLOSED, SESSION_CLOSE_FAILED)


def _jsonable(x: Any) -> Any:
    """Best-effort JSON-safety for observed Brain objects (no invention)."""
    if x is None or isinstance(x, (str, int, float, bool)):
        return x
    if is_dataclass(x):
        return {k: _jsonable(v) for k, v in asdict(x).items()}
    if isinstance(x, dict):
        return {str(k): _jsonable(v) for k, v in x.items()}
    if isinstance(x, (list, tuple, set)):
        return [_jsonable(v) for v in x]
    if hasattr(x, "to_dict") and callable(x.to_dict):
        return _jsonable(x.to_dict())
    if hasattr(x, "item"):
        try:
            return x.item()  # numpy scalars / 0-d arrays
        except (ValueError, TypeError, AttributeError):
            pass  # multi-element ndarray has no single item — stringify below
    return str(x)


class CognitiveSession:
    """One interactive cognitive session backed by a real TEKA-BRAIN stack."""

    def __init__(
        self,
        cfg: SessionConfig,
        brain: BrainHandle,
        settings: StudioSettings,
        *,
        persist: bool = True,
    ) -> None:
        self.id = f"s-{uuid.uuid4().hex[:12]}"
        self.cfg = cfg
        self.brain = brain
        self.settings = settings
        self.created_at = time.time()
        # --- thread confinement (audit fix, 2026-12-16) -----------------
        # The Brain's MemoryStore binds its SQLite connection to the thread
        # that created it (sqlite3 check_same_thread default). FastAPI runs
        # sync routes on any threadpool worker, so ALL Brain access for one
        # session is confined to this session's single dedicated worker
        # thread. Public methods submit work here; never call Brain objects
        # directly from a request thread.
        self._lock = threading.RLock()

        jsonl = settings.data_dir / "sessions" / self.id / "events.jsonl" if persist else None
        self.recorder = EventRecorder(
            self.id,
            buffer_size=settings.event_buffer_size,
            jsonl_path=jsonl,
            ws_queue_size=settings.ws_queue_size,
        )
        self._exec = ThreadPoolExecutor(max_workers=1,
                                        thread_name_prefix=f"cog-{self.id[2:]}")
        # --- lifecycle (mission 3.1) --------------------------------------
        # starting → active → closing → closed | close_failed. `close()` is
        # idempotent, waits for in-flight Brain work (no use-after-close),
        # and every cleanup failure is recorded, never silently swallowed.
        self._lifecycle_state = SESSION_STARTING
        self._closed_at: Optional[float] = None
        self.close_error: Optional[str] = None
        self._close_once = threading.Lock()
        # --- transparent retention for adapter-owned lists (mission 3.3) ---
        # The Brain's own policy.traces is NEVER mutated by the Studio; these
        # caps apply only to adapter-side mirrors. Discards are counted and
        # reported in the snapshot and /metrics — never silent.
        self._list_cap = settings.session_list_cap
        self.discarded_episode_summaries = 0
        self.discarded_decision_records = 0
        # build the cognitive stack ON the session thread (SQLite affinity)
        self._exec.submit(self._init_stack).result()
        self._lifecycle_state = SESSION_ACTIVE

    @property
    def state(self) -> str:
        return self._lifecycle_state

    # ------------------------------------------------------------------
    # stack construction (public constructors only)
    # ------------------------------------------------------------------
    def _build_stack(self) -> None:
        cfg, brain = self.cfg, self.brain
        GWConfig = brain.mod("config").GridWorldConfig
        GridWorld = brain.mod("gridworld").GridWorld
        agents_mod = brain.mod("agents")
        MemoryStore = brain.mod("store").MemoryStore
        EpisodicMemory = brain.mod("episodic").EpisodicMemory
        SemanticMemory = brain.mod("semantic").SemanticMemory
        AssociationEngine = brain.mod("associations").AssociationEngine
        WorkingMemory = brain.mod("working").WorkingMemory
        ExtendedMetacognition = brain.mod("metacog_v2").ExtendedMetacognition
        RoutineRegistry = brain.mod("routine_registry").RoutineRegistry
        RoutineSelector = brain.mod("routine_registry").RoutineSelector
        RoutineExecutor = brain.mod("routine_exec").RoutineExecutor
        LightweightPlanner = brain.mod("planning").LightweightPlanner
        CognitiveDecisionPolicy = brain.mod("decision").CognitiveDecisionPolicy
        CognitiveDecisionConfig = brain.mod("decision").CognitiveDecisionConfig
        ArbitrationEngine = brain.mod("arbitration").ArbitrationEngine
        IntegratedCognitiveLoop = brain.mod("cognitive_loop_v2").IntegratedCognitiveLoop
        Consolidator = brain.mod("consolidation").Consolidator
        derive_seed = brain.mod("config").derive_seed

        self.store = MemoryStore(":memory:")
        self.env = GridWorld(
            GWConfig(
                rows=cfg.rows,
                cols=cfg.cols,
                step_reward=cfg.step_reward,
                goal_reward=cfg.goal_reward,
                max_steps=cfg.max_steps,
                slip_prob=cfg.slip_prob,
                wall_layout=cfg.wall_layout,
            ),
            seed=derive_seed(cfg.seed, "env:train"),
        )
        if cfg.agent_type == "q_learning":
            self.agent = agents_mod.QLearningAgent(
                self.env.n_states, self.env.n_actions, seed=derive_seed(cfg.seed, "agent:q"),
                alpha=cfg.alpha, gamma=cfg.gamma, epsilon_start=cfg.epsilon_start,
                epsilon_min=cfg.epsilon_min, epsilon_decay=cfg.epsilon_decay)
        elif cfg.agent_type == "q_lambda":
            self.agent = agents_mod.WatkinsQLambdaAgent(
                self.env.n_states, self.env.n_actions, seed=derive_seed(cfg.seed, "agent:q"),
                alpha=cfg.alpha, gamma=cfg.gamma, lam=cfg.lam,
                epsilon_start=cfg.epsilon_start, epsilon_min=cfg.epsilon_min,
                epsilon_decay=cfg.epsilon_decay)
        else:
            self.agent = agents_mod.RandomAgent(
                self.env.n_states, self.env.n_actions, seed=derive_seed(cfg.seed, "agent:q"))

        self.episodic = EpisodicMemory(self.store, tag="episodic")
        self.semantic = SemanticMemory(self.store) if cfg.semantic_enabled else None
        self.associations = AssociationEngine(self.store) if cfg.associations_enabled else None
        self.working = WorkingMemory()
        self.metacog = ExtendedMetacognition(self.store)
        self.registry = RoutineRegistry(self.store)
        self.executor = (
            RoutineExecutor(self.registry, RoutineSelector(), working=self.working)
            if cfg.routines_enabled else None
        )
        self.planner = (
            LightweightPlanner(self.registry, RoutineSelector(), metacog=self.metacog)
            if cfg.planner_enabled else None
        )
        self.consolidator = Consolidator(self.store) if cfg.consolidation_enabled else None
        self.decision = None
        if cfg.agent_type != "random":
            dcfg = CognitiveDecisionConfig(
                wm_guard=cfg.wm_guard, plan_execution=cfg.plan_execution,
                assoc_prior=cfg.assoc_prior, fact_guidance=cfg.fact_guidance,
                meta_steering=cfg.meta_steering)
            arbitration = None
            if cfg.arbitration_enabled:
                legal = self._legal_action_fn()
                arbitration = ArbitrationEngine(n_actions=self.env.n_actions,
                                                legal_action_fn=legal, deterministic=True)
            self.decision = CognitiveDecisionPolicy(
                cfg=dcfg, working=self.working, episodic=self.episodic, store=self.store,
                associations=self.associations, semantic=self.semantic, metacog=self.metacog,
                registry=self.registry, arbitration=arbitration)
        self.loop = IntegratedCognitiveLoop(
            self.env, self.agent, working=self.working, episodic=self.episodic,
            metacog=self.metacog, associations=self.associations, semantic=self.semantic,
            executor=self.executor, planner=self.planner,
            consolidate_fn=(self.consolidator.consolidate_once if self.consolidator else None),
            store=self.store, decision=self.decision)

        # driver state
        self._in_episode = False
        self._episode_idx = 0
        self._step_idx = 0
        self._state = 0
        self._total_return = 0.0
        self._last_action: Optional[int] = None
        self._steps_total = 0
        self._episode_summaries: List[Dict[str, Any]] = []
        self._decision_records: List[Dict[str, Any]] = []
        self._last_brain_event_id = 0

    def _legal_action_fn(self):
        env = self.env
        deltas = self.brain.mod("gridworld").ACTION_DELTAS

        def legal(action: int) -> bool:
            try:
                r, c = env.pos
            except Exception:  # noqa: BLE001
                return True
            dr, dc = deltas[int(action)]
            nr, nc = r + dr, c + dc
            return 0 <= nr < env.rows and 0 <= nc < env.cols and (nr, nc) not in env.walls

        return legal

    # ------------------------------------------------------------------
    # thread confinement
    # ------------------------------------------------------------------
    def _init_stack(self) -> None:
        """Runs on the session thread: build the stack, emit session.created."""
        self._build_stack()
        self._emit_created()

    def submit(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Future:
        """Schedule ``fn(*args, **kwargs)`` on this session's Brain thread.

        Raises SessionClosedError once close() has begun — never silently
        queues work against a torn-down stack.
        """
        if self._lifecycle_state in (SESSION_CLOSING, *_TERMINAL_STATES):
            raise SessionClosedError(
                f"session {self.id} is {self._lifecycle_state}"
                + (f" ({self.close_error})" if self.close_error else ""))
        return self._exec.submit(self._guarded, fn, args, kwargs)

    def call(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        """Run ``fn(*args, **kwargs)`` on the Brain thread and wait for it."""
        return self.submit(fn, *args, **kwargs).result()

    def _guarded(self, fn: Callable[..., Any], args: tuple, kwargs: dict) -> Any:
        with self._lock:
            if self._lifecycle_state in (SESSION_CLOSING, *_TERMINAL_STATES):
                # close() raced a queued task: fail loudly, do not touch the
                # closed store.
                raise SessionClosedError(f"session {self.id} is {self._lifecycle_state}")
            return fn(*args, **kwargs)

    # ------------------------------------------------------------------
    # event helpers
    # ------------------------------------------------------------------
    def _emit_created(self) -> None:
        self.recorder.emit("session.created", {
            "config": self.cfg.model_dump(),
            "brain_version": self.brain.version,
            "brain_release": self.brain.release,
            "brain_path": self.brain.source_path,
            "env": self._env_dict(),
            "agent": self.agent.name,
            "n_states": self.env.n_states,
            "n_actions": self.env.n_actions,
            "optimal_path_length": self.env.optimal_path_length(),
        })

    def _env_dict(self) -> Dict[str, Any]:
        env = self.env
        return {
            "rows": env.rows, "cols": env.cols,
            "walls": sorted([list(w) for w in env.walls]),
            "start": list(env.start), "goal": list(env.goal),
            "pos": list(env.pos), "steps": env.steps,
            "wall_layout": env.cfg.wall_layout,
            "slip_prob": env.cfg.slip_prob,
            "step_reward": env.cfg.step_reward,
            "goal_reward": env.cfg.goal_reward,
            "max_steps": env.cfg.max_steps,
        }

    def _memory_counts(self) -> Dict[str, int]:
        store = self.store
        cur = store.conn.execute("SELECT COUNT(*) FROM experience")
        episodic_total = int(cur.fetchone()[0])
        cur = store.conn.execute("SELECT COUNT(*) FROM association")
        edges = int(cur.fetchone()[0])
        cur = store.conn.execute(
            "SELECT COUNT(*) FROM semantic_fact WHERE superseded_by IS NULL")
        semantic_active = int(cur.fetchone()[0])
        return {
            "episodic_total": episodic_total,
            "semantic_active": semantic_active,
            "association_edges": edges,
            "wm_size": len(self.working),
        }

    def _poll_brain_events(self, episode: int, step: Optional[int]) -> None:
        rows = self.store.get_events(limit=1000)
        new = sorted([r for r in rows if int(r.get("id", 0)) > self._last_brain_event_id],
                     key=lambda r: int(r.get("id", 0)))
        for row in new:
            self._last_brain_event_id = int(row.get("id", 0))
            self.recorder.emit_brain_event(row, episode=episode, step=step)

    def _routine_path_taken(self, ctx) -> bool:
        plan = ctx.plan
        rec = ctx.routine_record
        if plan is None or plan.chosen.strategy != "routine" or rec is None:
            return False
        seq = rec.sequence
        i = ctx.step_idx
        if i >= len(seq):
            return False
        a = self.brain.mod("routine_exec").SYMBOL_TO_ACTION.get(seq[i])
        if a is None:
            return False
        env = self.env
        r, c = env._to_rc(int(ctx.state))
        dr, dc = self.brain.mod("gridworld").ACTION_DELTAS[a]
        nr, nc = r + dr, c + dc
        return 0 <= nr < env.rows and 0 <= nc < env.cols and (nr, nc) not in env.walls

    # ------------------------------------------------------------------
    # episode/step driver
    # ------------------------------------------------------------------
    def _start_episode(self) -> None:
        self.agent.start_episode()
        if self.decision is not None:
            self.decision.begin_episode()
        self._state = self.env.reset()
        self._step_idx = 0
        self._total_return = 0.0
        self._in_episode = True
        # honest Q-based episode prediction (same rule as run_episode)
        meta_stage = next((s for s in self.loop.stages if s.name == "metacognition"), None)
        if meta_stage is not None and hasattr(self.agent, "Q"):
            try:
                meta_stage.episode_prediction = float(self.agent.Q[self._state].max())
            except Exception:  # noqa: BLE001
                meta_stage.episode_prediction = None
        self.recorder.emit("episode.started", {
            "episode": self._episode_idx,
            "start_state": self._state,
            "prediction": getattr(meta_stage, "episode_prediction", None),
        }, episode=self._episode_idx)
        self._poll_brain_events(self._episode_idx, None)

    def _finish_episode(self, step, ctx) -> Dict[str, Any]:
        end_ctx = self.brain.mod("cognitive_loop_v2").CycleContext(
            env=self.env, agent=self.agent, state=int(step.obs),
            episode_idx=self._episode_idx, step_idx=self._step_idx)
        end_ctx.step_result = step
        results = self.loop.run_step_cycle(end_ctx, episode_end=True)
        for idx, res in enumerate(results):
            self.recorder.emit("stage", {
                "stage": res.stage, "ok": res.ok, "stage_index": idx,
                "duration_ms": res.duration_ms, "error": res.error,
                "output": _jsonable(res.output),
            }, episode=self._episode_idx, step=self._step_idx)
        self._poll_brain_events(self._episode_idx, self._step_idx)
        decision_record = None
        if self.decision is not None:
            decision_record = _jsonable(self.decision.after_episode(
                episode_idx=self._episode_idx,
                context=f"gridworld:{self.env.cfg.wall_layout}",
                episode_success=bool(step.success),
                episode_return=self._total_return))
            if decision_record is not None:
                self._decision_records.append({
                    "episode": self._episode_idx, **decision_record})
                if len(self._decision_records) > self._list_cap:
                    self._decision_records.pop(0)
                    self.discarded_decision_records += 1
        summary = {
            "episode": self._episode_idx,
            "return": round(self._total_return, 4),
            "steps": self._step_idx,
            "success": bool(step.success),
            "stage_timings_last_step": _jsonable(ctx.stage_timings)
            if ctx is not None else {},
            "decision": decision_record,
        }
        self._episode_summaries.append(summary)
        if len(self._episode_summaries) > self._list_cap:
            # transparent retention: drop the OLDEST, count the discard
            self._episode_summaries.pop(0)
            self.discarded_episode_summaries += 1
        self.recorder.emit("episode.finished", summary, episode=self._episode_idx)
        self.loop.episodes_done += 1
        self.agent.end_episode()
        self._episode_idx += 1
        self._in_episode = False
        return summary

    def _run_one_step(self) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """One action step (and, if it ends the episode, stages 13-14).

        Returns (step_event, episode_summary_or_None).
        """
        if not self._in_episode:
            self._start_episode()
        CLv2 = self.brain.mod("cognitive_loop_v2")
        ctx = CLv2.CycleContext(
            env=self.env, agent=self.agent, state=int(self._state),
            episode_idx=self._episode_idx, step_idx=self._step_idx)
        policy = self.decision
        n_traces_before = len(policy.traces) if policy else 0
        arb_before = policy.last_arbitration_trace if policy else None

        results = self.loop.run_step_cycle(ctx)
        for idx, res in enumerate(results):
            self.recorder.emit("stage", {
                "stage": res.stage, "ok": res.ok, "stage_index": idx,
                "duration_ms": res.duration_ms, "error": res.error,
                "output": _jsonable(res.output),
            }, episode=self._episode_idx, step=self._step_idx)

        step = ctx.step_result
        if step is None:
            # controlled stage error → honest cut (same rule as run_episode)
            self._in_episode = False
            return None, None

        decision_ev: Optional[Dict[str, Any]] = None
        origin_note = None
        if policy is not None and len(policy.traces) > n_traces_before:
            decision_ev = dict(policy.traces[-1])
            arbitration = (policy.last_arbitration_trace
                           if policy.last_arbitration_trace is not arb_before else None)
        elif policy is not None and self._routine_path_taken(ctx):
            decision_ev = {
                "source": "plan_routine", "action": int(ctx.action),
                "excluded": [], "details": {
                    "routine_id": ctx.routine_record.routine_id,
                    "seq_len": len(ctx.routine_record.sequence),
                },
            }
            origin_note = "derived-routine-step"
            arbitration = None
        else:
            arbitration = None
            if self.decision is None:
                decision_ev = {
                    "source": "legacy_agent_act", "action": int(ctx.action)
                    if ctx.action is not None else -1,
                    "excluded": [], "details": {},
                }
                origin_note = "derived-no-decision-policy"

        step_event_data: Dict[str, Any] = {
            "state": int(ctx.state),
            "state_rc": list(self.env._to_rc(int(ctx.state))),
            "perception": _jsonable(ctx.perception),
            "context_name": ctx.context_name,
            "wm_items": _jsonable(ctx.wm_items),
            "associated": _jsonable(ctx.associated),
            "selection": _jsonable(ctx.selection),
            "knowledge": _jsonable(ctx.knowledge),
            "plan": _jsonable(ctx.plan) if ctx.plan is not None else None,
            "decision": (_jsonable(decision_ev) if decision_ev else None),
            "decision_origin_note": origin_note,
            "arbitration": _jsonable(arbitration) if arbitration else None,
            "stage_timings": {r.stage: r.duration_ms for r in results},
            "step_result": {
                "reward": float(step.reward), "obs": int(step.obs),
                "done": bool(step.done), "success": bool(step.success),
                "moved": int(step.obs) != int(ctx.state),
            },
            "env": {"pos": list(self.env.pos), "steps": self.env.steps,
                    "done": bool(step.done)},
            "memory_after": self._memory_counts(),
        }
        ev = self.recorder.emit(
            "cognitive.step", step_event_data,
            episode=self._episode_idx, step=self._step_idx,
            derived=origin_note is not None)
        self._poll_brain_events(self._episode_idx, self._step_idx)

        self._total_return += float(step.reward)
        self._state = int(step.obs)
        self._last_action = int(ctx.action) if ctx.action is not None else None
        self._steps_total += 1
        self._step_idx += 1

        summary: Optional[Dict[str, Any]] = None
        if step.done:
            summary = self._finish_episode(step, ctx)
        return dict(ev), summary

    # ------------------------------------------------------------------
    # public control API
    # ------------------------------------------------------------------
    def step(self, n: int = 1) -> Dict[str, Any]:
        return self.call(self._step_impl, n)

    def _step_impl(self, n: int) -> Dict[str, Any]:
        seq0 = self.recorder.last_seq
        summaries: List[Dict[str, Any]] = []
        for _ in range(max(1, n)):
            _, summary = self._run_one_step()
            if summary is not None:
                summaries.append(summary)
        events = self.recorder.since(seq0, limit=5000)
        return {"events": events, "episode_summaries": summaries,
                "snapshot": self._snapshot_locked()}

    def run_episode(self) -> Dict[str, Any]:
        return self.call(self._run_episode_impl)

    def _run_episode_impl(self) -> Dict[str, Any]:
        seq0 = self.recorder.last_seq
        if not self._in_episode:
            self._start_episode()
        summary: Optional[Dict[str, Any]] = None
        guard = 0
        while self._in_episode and guard < self.env.cfg.max_steps + 5:
            _, summary = self._run_one_step()
            guard += 1
        return {"episode_summary": summary,
                "events": self.recorder.since(seq0, limit=20000),
                "snapshot": self._snapshot_locked()}

    def run_trials(self, count: int) -> Dict[str, Any]:
        return self.call(self._run_trials_impl, count)

    def _run_trials_impl(self, count: int) -> Dict[str, Any]:
        seq0 = self.recorder.last_seq
        summaries = []
        for _ in range(max(1, count)):
            if not self._in_episode:
                self._start_episode()
            guard = 0
            while self._in_episode and guard < self.env.cfg.max_steps + 5:
                _, summary = self._run_one_step()
                guard += 1
            if self._episode_summaries:
                summaries.append(self._episode_summaries[-1])
        return {"trials": summaries, "events": self.recorder.since(seq0, limit=20000),
                "snapshot": self._snapshot_locked()}

    def reset(self, keep_memory: bool = True) -> Dict[str, Any]:
        return self.call(self._reset_impl, keep_memory)

    def _reset_impl(self, keep_memory: bool) -> Dict[str, Any]:
        if keep_memory:
            self._in_episode = False
            self.recorder.emit("session.reset", {"keep_memory": True})
            return {"snapshot": self._snapshot_locked()}
        self._build_stack()
        self.recorder.emit("session.reset", {"keep_memory": False})
        return {"snapshot": self._snapshot_locked()}

    # ------------------------------------------------------------------
    # snapshot
    # ------------------------------------------------------------------
    def snapshot(self) -> Dict[str, Any]:
        """Session snapshot — safe from any thread (confined to Brain thread)."""
        return self.call(self._snapshot_locked)

    def _snapshot_locked(self) -> Dict[str, Any]:
        return {
            "session_id": self.id,
            "mode": "real",
            "state": self._lifecycle_state,
            "created_at": self.created_at,
            "closed_at": self._closed_at,
            "close_error": self.close_error,
            "brain_version": self.brain.version,
            "brain_release": self.brain.release,
            "config": self.cfg.model_dump(),
            "agent": self.agent.name,
            "env": self._env_dict(),
            "optimal_path_length": self.env.optimal_path_length(),
            "episode": {
                "index": self._episode_idx,
                "step_idx": self._step_idx,
                "in_episode": self._in_episode,
                "total_return": round(self._total_return, 4),
                "last_action": self._last_action,
            },
            "counters": {"steps_total": self._steps_total,
                         "episodes_done": len(self._episode_summaries)
                         + self.discarded_episode_summaries},
            # transparent retention (mission 3.3): lifetime vs retained, never silent
            "retention": {
                "episode_summaries_retained": len(self._episode_summaries),
                "episode_summaries_discarded": self.discarded_episode_summaries,
                "decision_records_retained": len(self._decision_records),
                "decision_records_discarded": self.discarded_decision_records,
                "cap": self._list_cap,
                "note": "adapter-side lists are capped; Brain-owned policy.traces "
                        "is never mutated by the Studio",
            },
            "event_retention": self.recorder.stats(),
            "stage_stats": _jsonable(self.loop.stage_stats.to_dict()),
            "decision_counts": dict(self.decision.counts) if self.decision else {},
            "memory": self._memory_counts(),
            "contract_version": "0.1.0",
        }

    def close(self, *, reason: str = "explicit") -> Dict[str, Any]:
        """Deterministic, idempotent teardown.

        Emits ``session.closed`` (so live WS clients learn the stream has
        ended), waits for in-flight Brain work on the session thread, closes
        the store on that same thread (SQLite affinity), then closes the
        recorder. Cleanup failures are recorded in ``close_error`` and the
        state becomes ``close_failed`` — they are never silently swallowed.
        """
        with self._close_once:
            if self._lifecycle_state in _TERMINAL_STATES:
                return {"session_id": self.id, "state": self._lifecycle_state,
                        "error": self.close_error}
            self._lifecycle_state = SESSION_CLOSING
        try:
            self.recorder.emit("session.closed", {"reason": reason})
        except Exception:  # noqa: BLE001 — teardown continues regardless
            pass
        err: Optional[str] = None
        try:
            self._exec.submit(self._close_store).result(timeout=30)
        except Exception as exc:  # noqa: BLE001 — observable cleanup failure
            err = f"store close: {type(exc).__name__}: {exc}"
        self._exec.shutdown(wait=True)  # no use-after-close: join stragglers
        try:
            self.recorder.close()
        except Exception as exc:  # noqa: BLE001
            err = err or f"recorder close: {type(exc).__name__}: {exc}"
        with self._close_once:
            self._closed_at = time.time()
            if err is None:
                self._lifecycle_state = SESSION_CLOSED
            else:
                self.close_error = err
                self._lifecycle_state = SESSION_CLOSE_FAILED
        return {"session_id": self.id, "state": self._lifecycle_state, "error": self.close_error}

    def _close_store(self) -> None:
        self.store.close()


class SessionManager:
    """Thread-safe, bounded registry of live sessions.

    Policy (mission 3.1): the registry never exceeds ``max_sessions`` live
    sessions. Terminal-state sessions are purged first; when the cap is
    still reached, creation is REFUSED (HTTP 429) — the Studio never
    silently evicts a session a client may be watching. Deletion waits for
    in-flight work (the session executor is serial), so a concurrent step
    and delete can never race the store. Every cleanup failure is counted
    and observable via ``stats()``.
    """

    def __init__(self, brain: BrainHandle, settings: StudioSettings,
                 max_sessions: Optional[int] = None):
        import time as _time
        self._time = _time
        self.brain = brain
        self.settings = settings
        self.max_sessions = max_sessions if max_sessions is not None else settings.max_sessions
        self._sessions: Dict[str, CognitiveSession] = {}
        self._mu = threading.Lock()
        self.created_total = 0
        self.rejected_total = 0
        self.closed_total = 0
        self.close_failed_total = 0
        self.cleanup_failures: List[Dict[str, Any]] = []

    def create(self, cfg: SessionConfig) -> CognitiveSession:
        if not self.brain.available:
            raise RuntimeError("brain unavailable — real sessions require teka_brain")
        with self._mu:
            self._purge_terminal_locked()
            if len(self._sessions) >= self.max_sessions:
                self.rejected_total += 1
                raise SessionLimitError(
                    f"session limit reached ({self.max_sessions} live sessions); "
                    "DELETE /api/v1/sessions/{id} for one you no longer need — "
                    "the Studio refuses instead of silently evicting a session "
                    "you may be watching")
            sess = CognitiveSession(cfg, self.brain, self.settings)
            self._sessions[sess.id] = sess
            self.created_total += 1
            return sess

    def _purge_terminal_locked(self) -> None:
        for sid in [sid for sid, s in self._sessions.items()
                    if s.state in _TERMINAL_STATES]:
            del self._sessions[sid]

    def get(self, session_id: str) -> Optional[CognitiveSession]:
        with self._mu:
            return self._sessions.get(session_id)

    def close(self, session_id: str, *, reason: str = "explicit") -> Dict[str, Any]:
        """Pop + close one session. Deterministic under concurrency: the pop
        is atomic, the close waits for in-flight Brain work."""
        with self._mu:
            sess = self._sessions.pop(session_id, None)
        if sess is None:
            return {"session_id": session_id, "state": "not_found", "error": None}
        return self._close_popped(session_id, sess, reason)

    def close_all(self, *, reason: str = "server shutdown") -> List[Dict[str, Any]]:
        with self._mu:
            items = list(self._sessions.items())
            self._sessions.clear()
        return [self._close_popped(sid, sess, reason) for sid, sess in items]

    def _close_popped(self, sid: str, sess: CognitiveSession,
                      reason: str) -> Dict[str, Any]:
        res = sess.close(reason=reason)
        with self._mu:
            if res["state"] in (SESSION_CLOSED, SESSION_CLOSE_FAILED):
                self.closed_total += 1
            if res["state"] == SESSION_CLOSE_FAILED:
                self.close_failed_total += 1
                self.cleanup_failures.append({
                    "session_id": sid, "at": self._time.time(),
                    "error": res["error"]})
        return {"session_id": sid, **res}

    def list_ids(self) -> List[str]:
        with self._mu:
            return list(self._sessions.keys())

    def details(self) -> List[Dict[str, Any]]:
        with self._mu:
            return [{"id": s.id, "state": s.state, "created_at": s.created_at}
                    for s in self._sessions.values()]

    def stats(self) -> Dict[str, Any]:
        with self._mu:
            return {
                "live": len(self._sessions),
                "max_sessions": self.max_sessions,
                "created_total": self.created_total,
                "rejected_total": self.rejected_total,
                "closed_total": self.closed_total,
                "close_failed_total": self.close_failed_total,
                "cleanup_failures": list(self.cleanup_failures),
            }
