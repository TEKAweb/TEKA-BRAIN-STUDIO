"""Studio settings — safe local defaults, environment-overridable.

No network I/O is performed by the backend beyond listening on the configured
host/port. The default bind is loopback.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


@dataclass
class StudioSettings:
    """Runtime configuration with conservative, local-first defaults."""

    # Where to find the Brain package (a checkout of TEKAweb/TEKA-BRAIN, or a
    # pip-installed teka_brain). Empty string means "autodetect".
    brain_path: str = field(default_factory=lambda: os.environ.get("TEKA_BRAIN_PATH", ""))
    # Local data root for sessions/experiments (created on demand).
    data_dir: Path = field(
        default_factory=lambda: Path(os.environ.get("TEKA_STUDIO_DATA", "data"))
    )
    # Built frontend directory (served as static files when present).
    frontend_dist: Path = field(
        default_factory=lambda: Path(os.environ.get("TEKA_STUDIO_DIST", REPO_ROOT / "frontend" / "dist"))
    )
    host: str = field(default_factory=lambda: os.environ.get("TEKA_STUDIO_HOST", "127.0.0.1"))
    port: int = field(default_factory=lambda: _env_int("TEKA_STUDIO_PORT", 8741))
    # Event buffer caps (bounded by design; JSONL per session is the durable record).
    event_buffer_size: int = field(default_factory=lambda: _env_int("TEKA_STUDIO_EVENT_BUFFER", 20000))
    ws_queue_size: int = field(default_factory=lambda: _env_int("TEKA_STUDIO_WS_QUEUE", 2000))
    # Hard caps for API listing endpoints.
    max_query_limit: int = 300
    # Hard cap for total episodes in one experiment request.
    max_experiment_episodes: int = 2400
    # Session lifecycle (mission 3.1): bounded live sessions; creation is
    # refused (HTTP 429) beyond the cap instead of silently evicting.
    max_sessions: int = field(default_factory=lambda: _env_int("TEKA_STUDIO_MAX_SESSIONS", 16))
    # Transparent retention (mission 3.3): adapter-owned per-session lists are
    # capped; discards are counted and reported in the snapshot and /metrics.
    session_list_cap: int = field(default_factory=lambda: _env_int("TEKA_STUDIO_SESSION_LIST_CAP", 20000))
    # Experiments run CPU-bound on real Brain stacks; serialize them (a second
    # concurrent request gets HTTP 409) instead of oversubscribing the host.
    max_concurrent_experiments: int = field(
        default_factory=lambda: _env_int("TEKA_STUDIO_MAX_CONCURRENT_EXPERIMENTS", 1))
    cors_origins: list[str] = field(
        default_factory=lambda: [
            o for o in os.environ.get("TEKA_STUDIO_CORS", "http://localhost:5173").split(",") if o
        ]
    )

    def ensure_dirs(self) -> None:
        (self.data_dir / "sessions").mkdir(parents=True, exist_ok=True)
        (self.data_dir / "experiments").mkdir(parents=True, exist_ok=True)


settings = StudioSettings()
