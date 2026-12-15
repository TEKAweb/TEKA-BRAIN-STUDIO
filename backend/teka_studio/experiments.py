"""Experiment runner — reproducible multi-arm experiments on the real Brain.

Each (arm, seed) gets a fresh cognitive stack (its own in-memory store). The
runner drives real episodes and computes metrics from the real results using
the Brain's own statistics helpers. No pre-baked numbers are ever shown.
"""

from __future__ import annotations

import csv
import io
import json
import platform
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List

from .brain_loader import BrainHandle
from .config import StudioSettings
from .schemas import ArmConfig, ExperimentRequest, SessionConfig


def _config_for_arm(base: SessionConfig, arm: ArmConfig) -> SessionConfig:
    return base.model_copy(update={
        "wm_guard": arm.wm_guard, "plan_execution": arm.plan_execution,
        "assoc_prior": arm.assoc_prior, "fact_guidance": arm.fact_guidance,
        "meta_steering": arm.meta_steering,
        "arbitration_enabled": arm.arbitration_enabled,
        "routines_enabled": arm.routines_enabled,
        "planner_enabled": arm.planner_enabled,
        "associations_enabled": arm.associations_enabled,
        "semantic_enabled": arm.semantic_enabled,
        "consolidation_enabled": arm.consolidation_enabled,
        "agent_type": arm.agent_type,
        "seed": base.seed,
    })


def _train_arm(brain: BrainHandle, cfg: SessionConfig, episodes: int,
               eval_episodes: int = 20) -> Dict[str, Any]:
    """Train one (config, seed) silently (no event stream) — built on the same
    CognitiveSession driver so metrics are identical in kind to live sessions.

    All Brain access is confined to the session's dedicated thread (SQLite
    affinity); the greedy evaluation afterwards uses only the agent's Q table
    and a fresh eval env (runner.evaluate is store-free), so it is thread-safe.
    """
    from .session import CognitiveSession

    sess = CognitiveSession(cfg, brain, StudioSettings(data_dir=Path("/tmp")),
                            persist=False)
    try:
        sess.run_trials(episodes)
        # greedy evaluation — runner.evaluate builds its own fresh eval env
        # from the official "eval-env" seed stream and consumes no agent RNG
        runner = brain.mod("runner")
        eval_stats = runner.evaluate(sess.env, sess.agent,
                                     n_episodes=eval_episodes, base_seed=cfg.seed)
        counts = dict(sess.decision.counts) if sess.decision else {}
        return {
            "train": list(sess._episode_summaries),
            "eval": {
                "mean_return": round(float(eval_stats.mean_return), 4),
                "std_return": round(float(eval_stats.std_return), 4),
                "success_rate": round(float(eval_stats.success_rate), 4),
                "mean_steps": round(float(eval_stats.mean_steps), 2),
                "n_episodes": int(eval_stats.n_episodes),
            },
            "decision_counts": counts,
            "memory": sess.call(sess._memory_counts),
            "stage_stats": _stage_means(sess),
        }
    finally:
        sess.close()


def _gwc(brain: BrainHandle, cfg: SessionConfig):
    return brain.mod("config").GridWorldConfig(
        rows=cfg.rows, cols=cfg.cols, step_reward=cfg.step_reward,
        goal_reward=cfg.goal_reward, max_steps=cfg.max_steps,
        slip_prob=cfg.slip_prob, wall_layout=cfg.wall_layout)


def _stage_means(sess) -> Dict[str, float]:
    stats = sess.loop.stage_stats.to_dict()
    return {k: v.get("mean_ms", 0.0) for k, v in stats.items()}


def _curve(summaries: List[Dict[str, Any]]) -> Dict[str, List[float]]:
    return {
        "returns": [s["return"] for s in summaries],
        "steps": [s["steps"] for s in summaries],
        "success": [1.0 if s["success"] else 0.0 for s in summaries],
    }


def _episodes_to_threshold(summaries: List[Dict[str, Any]], threshold: float = 0.9,
                           window: int = 10) -> int | None:
    """First episode index where the trailing-window success rate reaches the
    threshold (None if never reached) — same idea as the Brain's
    experiments.common.episodes_to_threshold."""
    flags = [1.0 if s["success"] else 0.0 for s in summaries]
    for i in range(window, len(flags) + 1):
        w = flags[i - window:i]
        if sum(w) / window >= threshold:
            return i
    return None


def run_experiment(brain: BrainHandle, settings: StudioSettings,
                   req: ExperimentRequest) -> Dict[str, Any]:
    total = req.total_episodes()
    if total > settings.max_experiment_episodes:
        raise ValueError(
            f"experiment too large: {total} episodes > cap {settings.max_experiment_episodes}; "
            "reduce arms/seeds/episodes")

    started = time.time()
    result_id = f"exp-{uuid.uuid4().hex[:10]}"
    arms_out: List[Dict[str, Any]] = []

    for arm in req.arms:
        seeds_out = []
        for seed in req.seeds:
            cfg = _config_for_arm(req.base, arm).model_copy(update={"seed": seed})
            run = _train_arm(brain, cfg, req.episodes, req.eval_episodes)
            flags = [1.0 if s["success"] else 0.0 for s in run["train"]]
            seeds_out.append({
                "seed": seed,
                "train_success_rate": round(sum(flags) / len(flags), 4) if flags else 0.0,
                "episodes_to_0.9": _episodes_to_threshold(run["train"]),
                "curve": _curve(run["train"]),
                "eval": run["eval"],
                "decision_counts": run["decision_counts"],
                "memory_final": run["memory"],
                "stage_mean_ms": run["stage_stats"],
            })
        # aggregate across seeds (real statistics only)
        rates = [s["train_success_rate"] for s in seeds_out]
        evals = [s["eval"]["success_rate"] for s in seeds_out]
        etr = [s["episodes_to_0.9"] for s in seeds_out if s["episodes_to_0.9"] is not None]
        wilson = _wilson(brain, rates)
        arms_out.append({
            "label": arm.label,
            "config": arm.model_dump(),
            "seeds": seeds_out,
            "summary": {
                "train_success_rate_mean": round(sum(rates) / len(rates), 4) if rates else 0.0,
                "eval_success_rate_mean": round(sum(evals) / len(evals), 4) if evals else 0.0,
                "episodes_to_0.9_mean": round(sum(etr) / len(etr), 1) if etr else None,
                "seeds_reached_0.9": len(etr),
                "wilson_ci_train_success": wilson,
            },
        })

    result = {
        "id": result_id,
        "name": req.name,
        "question": req.question,
        "created_at": time.time(),
        "duration_sec": round(time.time() - started, 2),
        "contract_version": "0.1.0",
        "brain_version": brain.version,
        "brain_release": brain.release,
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
        },
        "request": req.model_dump(),
        "arms": arms_out,
        "limitations": [
            "results are produced by runs executed in this backend session only; "
            "no external benchmarks are shown",
            "cross-runtime bitwise reproducibility is not guaranteed (OpenBLAS "
            "dispatch, documented in the Brain's E12 forensics)",
        ],
    }
    out_path = settings.data_dir / "experiments" / f"{result_id}.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return result


def _wilson(brain: BrainHandle, rates: List[float]) -> List[float] | None:
    """Wilson 95% CI over the SEED-LEVEL binomial: how many seeds reached a
    train success rate >= 0.9, out of the total seeds. This is intentionally
    NOT a CI over per-episode successes — the UI labels it accordingly."""
    try:
        metrics = brain.mod("metrics")
        # rates are per-seed means; treat each seed result as one observation
        successes = sum(1 for r in rates if r >= 0.9)
        lo, hi = metrics.wilson_ci(successes, len(rates))
        return [round(lo, 4), round(hi, 4)]
    except Exception:  # noqa: BLE001
        return None


def experiment_csv(result: Dict[str, Any]) -> str:
    """Flatten an experiment result into CSV (one row per arm x seed)."""
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["arm", "seed", "train_success_rate", "eval_success_rate",
                "eval_mean_return", "episodes_to_0.9"])
    for arm in result["arms"]:
        for s in arm["seeds"]:
            w.writerow([arm["label"], s["seed"], s["train_success_rate"],
                        s["eval"]["success_rate"], s["eval"]["mean_return"],
                        s["episodes_to_0.9"] if s["episodes_to_0.9"] is not None else ""])
    return buf.getvalue()


def list_experiments(settings: StudioSettings) -> List[Dict[str, Any]]:
    out = []
    exp_dir: Path = settings.data_dir / "experiments"
    if exp_dir.exists():
        for p in sorted(exp_dir.glob("exp-*.json"), reverse=True):
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
                out.append({
                    "id": d.get("id"), "name": d.get("name"),
                    "question": d.get("question"),
                    "created_at": d.get("created_at"),
                    "duration_sec": d.get("duration_sec"),
                    "arms": [a["label"] for a in d.get("arms", [])],
                })
            except Exception:  # noqa: BLE001 — a corrupt file never breaks the listing
                continue
    return out


def load_experiment(settings: StudioSettings, exp_id: str) -> Dict[str, Any] | None:
    if not exp_id.startswith("exp-") or "/" in exp_id or ".." in exp_id:
        return None
    p: Path = settings.data_dir / "experiments" / f"{exp_id}.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))
