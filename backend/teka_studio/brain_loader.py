"""Locate, import, and capability-probe the TEKA-BRAIN package.

The adapter is the only module that imports ``teka_brain``. Location order:

1. ``TEKA_BRAIN_PATH`` env var (a checkout of TEKAweb/TEKA-BRAIN),
2. an already-installed ``teka_brain`` package,
3. a sibling ``brain-src`` checkout next to the Studio repo (dev convenience).

If anything fails, ``load_brain()`` returns a result object with
``available=False`` and a per-probe failure list — the Studio then runs in
demo mode and reports exactly what is missing. It never fakes REAL mode.
"""

from __future__ import annotations

import importlib
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional


@dataclass
class BrainHandle:
    """Imported Brain modules + capability probe results."""

    available: bool = False
    version: Optional[str] = None
    release: Optional[str] = None
    source_path: Optional[str] = None
    probes: Dict[str, bool] = field(default_factory=dict)
    failures: Dict[str, str] = field(default_factory=dict)
    mods: Dict[str, Any] = field(default_factory=dict)

    def mod(self, key: str) -> Any:
        return self.mods[key]

    def require(self, key: str) -> Any:
        if key not in self.mods:
            raise RuntimeError(f"brain capability '{key}' unavailable")
        return self.mods[key]


def _candidate_paths(explicit: str) -> List[Path]:
    out: List[Path] = []
    if explicit:
        out.append(Path(explicit))
    studio_root = Path(__file__).resolve().parents[2]
    out.append(studio_root / "brain-src")
    out.append(studio_root.parent / "brain-src")
    return out


def load_brain(explicit_path: str = "") -> BrainHandle:
    handle = BrainHandle()
    last_error: Optional[str] = None

    for cand in _candidate_paths(explicit_path):
        if not (cand / "teka_brain" / "__init__.py").exists():
            continue
        sp = str(cand.resolve())
        if sp not in sys.path:
            sys.path.insert(0, sp)
        handle.source_path = sp
        break

    probes = [
        ("package", "teka_brain", "__version__"),
        ("config", "teka_brain.config", None),
        ("gridworld", "teka_brain.learning.rl.gridworld", None),
        ("agents", "teka_brain.learning.rl.agents", None),
        ("runner", "teka_brain.learning.rl.runner", None),
        ("metrics", "teka_brain.learning.rl.metrics", None),
        ("store", "teka_brain.memory.store", None),
        ("episodic", "teka_brain.memory.episodic", None),
        ("semantic", "teka_brain.memory.semantic", None),
        ("associations", "teka_brain.memory.associations", None),
        ("working", "teka_brain.memory.working", None),
        ("metacog_v2", "teka_brain.memory.metacog_v2", None),
        ("routine_registry", "teka_brain.memory.routine_registry", None),
        ("consolidation", "teka_brain.memory.consolidation", None),
        ("cognitive_loop_v2", "teka_brain.core.cognitive_loop_v2", None),
        ("decision", "teka_brain.core.decision", None),
        ("arbitration", "teka_brain.core.arbitration", None),
        ("planning", "teka_brain.core.planning", None),
        ("routine_exec", "teka_brain.core.routine_exec", None),
        ("environments", "teka_brain.learning.rl.environments", None),
    ]

    for key, modname, attr in probes:
        try:
            mod = importlib.import_module(modname)
            if attr is not None:
                handle.version = str(getattr(mod, attr))
                handle.release = str(getattr(mod, "RELEASE", None)) or None
            handle.mods[key] = mod
            handle.probes[key] = True
        except Exception as exc:  # noqa: BLE001 — probe must never crash the Studio
            handle.probes[key] = False
            handle.failures[key] = f"{type(exc).__name__}: {exc}"
            last_error = f"{modname}: {type(exc).__name__}: {exc}"

    handle.available = all(handle.probes.values())
    if not handle.available and last_error and not handle.failures.get("package"):
        handle.failures.setdefault("import", last_error)
    return handle


def wall_layouts(brain: BrainHandle) -> Dict[str, Dict[str, Any]]:
    """The real wall layouts exposed by the Brain (validated solvable by BFS)."""
    env_mod = brain.require("environments")
    layouts: Dict[str, Dict[str, Any]] = {}
    for name, spec in env_mod.WALL_LAYOUTS.items():
        layouts[name] = {
            "walls": sorted([list(w) for w in spec["walls"]]),
            "start": list(spec["start"]),
            "goal": list(spec["goal"]),
            "desc": str(spec.get("desc", "")),
        }
    return layouts
