"""Event recorder — the Studio's event stream backbone.

Contract: docs/EVENT_CONTRACT.md. Bounded by design:
- in-memory ring buffer (deque maxlen),
- per-session JSONL file is the durable record,
- WebSocket subscribers get bounded queues; slow clients receive truncation
  notices instead of blocking the cognitive loop.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Dict, Optional

from .schemas import event_envelope

log = logging.getLogger("teka_studio.events")


class EventRecorder:
    def __init__(
        self,
        session_id: str,
        *,
        buffer_size: int = 20000,
        jsonl_path: Optional[Path] = None,
        ws_queue_size: int = 2000,
    ) -> None:
        self.session_id = session_id
        self._buf: deque[Dict[str, Any]] = deque(maxlen=buffer_size)
        self._seq = 0
        self._lock = threading.Lock()
        self._jsonl_path = jsonl_path
        self._ws_queue_size = ws_queue_size
        self._subscribers: Dict[int, asyncio.Queue] = {}
        self._sub_lock = asyncio.Lock() if _running_loop() else None
        self._next_sub = 0
        self.dropped_for_clients = 0
        if jsonl_path is not None:
            jsonl_path.parent.mkdir(parents=True, exist_ok=True)
            self._jsonl = jsonl_path.open("a", encoding="utf-8")
        else:
            self._jsonl = None

    # ---------- emission ----------
    def emit(
        self,
        kind: str,
        data: Dict[str, Any],
        *,
        origin: str = "adapter",
        episode: Optional[int] = None,
        step: Optional[int] = None,
        derived: bool = False,
        ts: Optional[float] = None,
    ) -> Dict[str, Any]:
        with self._lock:
            self._seq += 1
            env = event_envelope(
                seq=self._seq,
                session_id=self.session_id,
                ts=ts if ts is not None else time.time(),
                kind=kind,
                data=data,
                origin=origin,
                episode=episode,
                step=step,
                derived=derived,
            )
            self._buf.append(env)
            if self._jsonl is not None:
                try:
                    self._jsonl.write(json.dumps(env, ensure_ascii=False) + "\n")
                except Exception:  # noqa: BLE001 — persistence must never break cognition
                    log.exception("jsonl write failed")
        self._notify(env)
        return env

    def emit_brain_event(self, row: Dict[str, Any], *, episode: Optional[int], step: Optional[int]) -> Dict[str, Any]:
        """Wrap a native Brain event_log row verbatim (origin: brain)."""
        return self.emit(
            "brain.event",
            {
                "id": row.get("id"),
                "ts_brain": row.get("ts"),
                "channel": row.get("channel"),
                "event_type": row.get("event_type"),
                "level": row.get("level", "info"),
                "data": row.get("data"),
            },
            origin="brain",
            episode=episode,
            step=step,
            ts=row.get("ts"),
        )

    # ---------- buffering ----------
    def since(self, seq: int, limit: int = 1000) -> list[Dict[str, Any]]:
        with self._lock:
            return [e for e in self._buf if e["seq"] > seq][:limit]

    def tail(self, limit: int = 200) -> list[Dict[str, Any]]:
        with self._lock:
            return list(self._buf)[-limit:]

    @property
    def last_seq(self) -> int:
        with self._lock:
            return self._seq

    # ---------- fan-out ----------
    async def subscribe(self) -> tuple[int, asyncio.Queue]:
        q: asyncio.Queue = asyncio.Queue(maxsize=self._ws_queue_size)
        async with (self._sub_lock or _null_async_ctx()):
            self._next_sub += 1
            sid = self._next_sub
            self._subscribers[sid] = q
        return sid, q

    async def unsubscribe(self, sid: int) -> None:
        async with (self._sub_lock or _null_async_ctx()):
            self._subscribers.pop(sid, None)

    def _notify(self, env: Dict[str, Any]) -> None:
        """Thread-safe push to all subscriber queues (never blocks)."""
        loop = _running_loop()
        if loop is None or not self._subscribers:
            return

        def _push() -> None:
            for q in list(self._subscribers.values()):
                try:
                    q.put_nowait(env)
                except asyncio.QueueFull:
                    self.dropped_for_clients += 1

        try:
            loop.call_soon_threadsafe(_push)
        except RuntimeError:
            pass

    def close(self) -> None:
        if self._jsonl is not None:
            try:
                self._jsonl.close()
            except Exception:  # noqa: BLE001
                pass


class _NullAsyncCtx:
    async def __aenter__(self):
        return None

    async def __aexit__(self, *exc):
        return False


def _null_async_ctx():
    return _NullAsyncCtx()


def _running_loop() -> Optional[asyncio.AbstractEventLoop]:
    try:
        return asyncio.get_running_loop()
    except RuntimeError:
        # Called from a worker thread: find the main loop captured at startup.
        loop = getattr(EventRecorder, "_main_loop", None)
        return loop


def capture_main_loop(loop: asyncio.AbstractEventLoop) -> None:
    EventRecorder._main_loop = loop  # type: ignore[attr-defined]
