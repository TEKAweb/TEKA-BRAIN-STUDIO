"""Typed API schemas (Pydantic v2) — the single source of truth for the API.

Every route input is validated here, with explicit bounds; the Studio never
accepts client-supplied filesystem paths.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

WALL_LAYOUTS = ("classic", "shifted", "goalflip", "mirror", "open", "labyrinth")
AGENT_TYPES = ("q_learning", "q_lambda", "random")


class SessionConfig(BaseModel):
    """Configuration of one cognitive session — mirrors real Brain knobs."""

    model_config = ConfigDict(extra="forbid")

    wall_layout: Literal[WALL_LAYOUTS] = "classic"  # type: ignore[assignment]
    rows: int = Field(default=9, ge=9, le=21)
    cols: int = Field(default=9, ge=9, le=21)
    step_reward: float = Field(default=-0.04, ge=-1.0, le=0.0)
    goal_reward: float = Field(default=1.0, ge=0.1, le=10.0)
    max_steps: int = Field(default=200, ge=10, le=2000)
    slip_prob: float = Field(default=0.0, ge=0.0, le=0.5)
    seed: int = Field(default=20260314, ge=0, le=2_147_483_647)

    agent_type: Literal[AGENT_TYPES] = "q_learning"  # type: ignore[assignment]
    alpha: float = Field(default=0.2, gt=0.0, le=1.0)
    gamma: float = Field(default=0.99, ge=0.0, le=0.999)
    epsilon_start: float = Field(default=1.0, ge=0.0, le=1.0)
    epsilon_min: float = Field(default=0.05, ge=0.0, le=1.0)
    epsilon_decay: float = Field(default=0.99, gt=0.0, le=1.0)
    lam: float = Field(default=0.8, ge=0.0, le=1.0)

    # Cognitive decision mechanisms (TEK01.5.1/TEK01.6 — per-mechanism toggles)
    wm_guard: bool = True
    plan_execution: bool = True
    assoc_prior: bool = True
    fact_guidance: bool = True
    meta_steering: bool = True
    arbitration_enabled: bool = True

    # Subsystem availability (loop honestly degrades via _NullStage when off)
    routines_enabled: bool = True
    planner_enabled: bool = True
    associations_enabled: bool = True
    semantic_enabled: bool = True
    consolidation_enabled: bool = True


class StepRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    steps: int = Field(default=1, ge=1, le=500)


class TrialsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    count: int = Field(default=5, ge=1, le=200)


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    keep_memory: bool = True


class ArmConfig(BaseModel):
    """One experiment arm — overrides over SessionConfig toggles."""

    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=80)
    wm_guard: bool = True
    plan_execution: bool = True
    assoc_prior: bool = True
    fact_guidance: bool = True
    meta_steering: bool = True
    arbitration_enabled: bool = True
    routines_enabled: bool = True
    planner_enabled: bool = True
    associations_enabled: bool = True
    semantic_enabled: bool = True
    consolidation_enabled: bool = True
    agent_type: Literal[AGENT_TYPES] = "q_learning"  # type: ignore[assignment]


class ExperimentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(default="untitled", min_length=1, max_length=80)
    question: str = Field(default="", max_length=300)
    base: SessionConfig = Field(default_factory=SessionConfig)
    arms: List[ArmConfig] = Field(default_factory=lambda: [ArmConfig(label="cognitive")],
                                  min_length=1, max_length=4)
    seeds: List[int] = Field(default_factory=lambda: [11, 23], min_length=1, max_length=8)
    episodes: int = Field(default=40, ge=5, le=200)
    eval_episodes: int = Field(default=20, ge=5, le=100)

    @field_validator("seeds")
    @classmethod
    def _seeds_bounded(cls, v: List[int]) -> List[int]:
        if any(s < 0 or s > 2_147_483_647 for s in v):
            raise ValueError("seeds out of range")
        return v

    def total_episodes(self) -> int:
        return len(self.arms) * len(self.seeds) * self.episodes


def event_envelope(
    *,
    seq: int,
    session_id: str,
    ts: float,
    kind: str,
    data: Dict[str, Any],
    origin: str = "adapter",
    episode: Optional[int] = None,
    step: Optional[int] = None,
    derived: bool = False,
) -> Dict[str, Any]:
    """Build one event-contract envelope (see docs/EVENT_CONTRACT.md)."""
    env: Dict[str, Any] = {
        "seq": seq,
        "contract_version": "0.1.0",
        "session_id": session_id,
        "ts": ts,
        "origin": origin,
        "kind": kind,
        "data": data,
    }
    if episode is not None:
        env["episode"] = episode
    if step is not None:
        env["step"] = step
    if derived:
        env["derived"] = True
    return env
