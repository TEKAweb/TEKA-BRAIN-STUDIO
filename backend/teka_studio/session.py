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
        # build the cognitive stack ON the session thread (SQLite affinity)
        self._exec.submit(self._init_stack).result()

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
        """Schedule ``fn(*args, **kwargs)`` on this session's Brain thread."""
        return self._exec.submit(self._guarded, fn, args, kwargs)

    def call(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        """Run ``fn(*args, **kwargs)`` on the Brain thread and wait for it."""
        return self.submit(fn, *args, **kwargs).result()

    def _guarded(self, fn: Callable[..., Any], args: tuple, kwargs: dict) -> Any:
        with self._lock:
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
            "created_at": self.created_at,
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
                         "episodes_done": len(self._episode_summaries)},
            "stage_stats": _jsonable(self.loop.stage_stats.to_dict()),
            "decision_counts": dict(self.decision.counts) if self.decision else {},
            "memory": self._memory_counts(),
            "contract_version": "0.1.0",
        }

    def close(self) -> None:
        # Close the store on the Brain thread (SQLite affinity), then stop.
        try:
            self._exec.submit(self._close_store).result(timeout=10)
        except Exception:  # noqa: BLE001
            pass
        self._exec.shutdown(wait=False)
        self.recorder.close()

    def _close_store(self) -> None:
        try:
            self.store.close()
        except Exception:  # noqa: BLE001
            pass


class SessionManager:
    """Bounded registry of live sessions (no uncontrolled growth)."""

    def __init__(self, brain: BrainHandle, settings: StudioSettings, max_sessions: int = 16):
        self.brain = brain
        self.settings = settings
        self.max_sessions = max_sessions
        self._sessions: Dict[str, CognitiveSession] = {}

    def create(self, cfg: SessionConfig) -> CognitiveSession:
        if not self.brain.available:
            raise RuntimeError("brain unavailable — real sessions require teka_brain")
        if len(self._sessions) >= self.max_sessions:
            # evict the oldest session (bounded registry)
            oldest = next(iter(self._sessions))
            self.close(oldest)
        sess = CognitiveSession(cfg, self.brain, self.settings)
        self._sessions[sess.id] = sess
        return sess

    def get(self, session_id: str) -> Optional[CognitiveSession]:
        return self._sessions.get(session_id)

    def close(self, session_id: str) -> None:
        sess = self._sessions.pop(session_id, None)
        if sess is not None:
            sess.close()

    def list_ids(self) -> List[str]:
        return list(self._sessions.keys())
