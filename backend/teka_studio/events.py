"""Event recorder — the Studio's event stream backbone.

Contract: docs/EVENT_CONTRACT.md. Bounded by design:
- in-memory ring buffer (deque maxlen; oldest events fall off — `stats()`
  exposes `retained` vs `lifetime_emitted` so the window is never mistaken
  for the full history),
- per-session JSONL file is the durable record,
- WebSocket subscribers get bounded queues; when a client falls behind,
  frames for that client are dropped AND a `stream.truncated` control frame
  (seq: null, `data.resume_from_seq`) tells the client exactly where to
  re-sync via `?since_seq=` on the REST endpoint. The cognitive loop is
  never blocked by a slow client.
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

TRUNCATED_KIND = "stream.truncated"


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
        # Subscriber registry. Guarded by a plain threading.Lock (loop-agnostic;
        # the old asyncio.Lock was built in whatever thread constructed the
        # recorder, i.e. usually None-bound and effectively unused).
        self._subs: Dict[int, Dict[str, Any]] = {}
        self._reg_lock = threading.Lock()
        self._next_sub = 0
        # ---- honest counters (lifetime vs retained are reported separately) --
        self.dropped_for_clients = 0          # frames not delivered to a slow client
        self.truncation_notices = 0           # stream.truncated frames enqueued
        self.jsonl_lines_written = 0
        self.jsonl_write_errors = 0
        self.post_close_events = 0            # emit() after close(): buffered only
        self._closed = False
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
            if not self._closed:
                if self._jsonl is not None:
                    try:
                        self._jsonl.write(json.dumps(env, ensure_ascii=False) + "\n")
                        self.jsonl_lines_written += 1
                    except Exception:  # noqa: BLE001 — persistence must never break cognition
                        self.jsonl_write_errors += 1
                        log.exception("jsonl write failed")
            else:
                # In-flight work finishing after close(): keep it readable in
                # the buffer, but never touch the closed file or subscribers.
                self.post_close_events += 1
        if not self._closed:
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

    @property
    def oldest_seq(self) -> Optional[int]:
        """Seq of the oldest RETAINED event (None when the buffer is empty).

        A client resuming with since_seq < oldest_seq has a gap the ring
        buffer can no longer serve — the JSONL file is then the only
        complete record. Exposed so callers can detect that honestly.
        """
        with self._lock:
            return self._buf[0]["seq"] if self._buf else None

    def stats(self) -> Dict[str, Any]:
        """Retention/transparency counters (lifetime vs retained, explicitly)."""
        with self._lock:
            return {
                "buffer_maxlen": self._buf.maxlen,
                "retained": len(self._buf),
                "lifetime_emitted": self._seq,
                "dropped_from_buffer": max(0, self._seq - len(self._buf)),
                "oldest_retained_seq": self._buf[0]["seq"] if self._buf else None,
                "dropped_for_clients": self.dropped_for_clients,
                "truncation_notices": self.truncation_notices,
                "post_close_events": self.post_close_events,
                "subscribers": len(self._subs),
                "jsonl": {
                    "enabled": self._jsonl is not None,
                    "lines_written": self.jsonl_lines_written,
                    "write_errors": self.jsonl_write_errors,
                },
            }

    # ---------- fan-out ----------
    async def subscribe(self) -> tuple[int, asyncio.Queue]:
        q: asyncio.Queue = asyncio.Queue(maxsize=self._ws_queue_size)
        with self._reg_lock:
            self._next_sub += 1
            sid = self._next_sub
            self._subs[sid] = {"q": q, "dropped": 0, "marker": None}
        return sid, q

    async def unsubscribe(self, sid: int) -> None:
        with self._reg_lock:
            self._subs.pop(sid, None)

    def subscriber_count(self) -> int:
        with self._reg_lock:
            return len(self._subs)

    def _notify(self, env: Dict[str, Any]) -> None:
        """Thread-safe push to all subscriber queues (never blocks).

        Slow-client policy: on QueueFull the new frame is dropped for that
        client (counted), the oldest queued frame is evicted, and — unless
        the queue already ends with a truncation marker — a
        `stream.truncated` control frame carrying the cumulative drop count
        and `resume_from_seq` is enqueued instead. Delivery stays bounded
        and the client always learns that it lost frames.
        """
        loop = _running_loop()
        if loop is None:
            return
        with self._reg_lock:
            subs = list(self._subs.items())

        def _push() -> None:
            for sid, st in subs:
                q: asyncio.Queue = st["q"]
                try:
                    q.put_nowait(env)
                    # a successful delivery means the client caught up; the
                    # next overflow gets a fresh notice (worst case: one
                    # duplicate notice mid-queue — re-sync is idempotent)
                    st["marker"] = None
                    continue
                except asyncio.QueueFull:
                    pass
                st["dropped"] += 1
                self.dropped_for_clients += 1
                if st["marker"] is not None:
                    # notice already queued for this client: freeze new
                    # deliveries and keep the queued notice's drop count
                    # current instead of evicting the notice itself — the
                    # marker is ALWAYS the last frame a slow client reads.
                    st["marker"]["data"]["dropped_total"] = st["dropped"]
                    continue
                # make room for the notice
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                marker = {
                    "seq": None,  # control frame — NOT part of the event sequence
                    "contract_version": "0.1.0",
                    "session_id": self.session_id,
                    "ts": time.time(),
                    "origin": "adapter",
                    "kind": TRUNCATED_KIND,
                    "data": {
                        "dropped_total": st["dropped"],
                        "resume_from_seq": env["seq"],
                        "note": "client queue overflowed; re-sync via "
                                "GET /api/v1/sessions/{id}/events?since_seq=<resume_from_seq>; "
                                "the session JSONL keeps the complete record",
                    },
                }
                try:
                    q.put_nowait(marker)
                    st["marker"] = marker
                    self.truncation_notices += 1
                except asyncio.QueueFull:
                    pass

        try:
            loop.call_soon_threadsafe(_push)
        except RuntimeError:
            pass  # loop shutting down — subscribers are being torn down anyway

    # ---------- lifecycle ----------
    def close(self) -> None:
        """Flush and close the durable record. Idempotent."""
        if self._closed:
            return
        self._closed = True
        if self._jsonl is not None:
            try:
                self._jsonl.flush()
                self._jsonl.close()
            except Exception:  # noqa: BLE001
                log.exception("jsonl close failed")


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
