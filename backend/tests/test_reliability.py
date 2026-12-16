"""Reliability & lifecycle test suite (mission 3.1-3.3).

Covers:
- EventRecorder: truncation notices, ordering, retention counters, idempotent
  close, JSONL accounting (no Brain required),
- Session lifecycle: states, idempotent close, use-after-close, session cap,
  concurrent step/delete, observable cleanup failures (Brain required),
- WebSocket: replay+sync, live fan-out, ordering, overflow notices,
  disconnect cleanup, server-initiated close (Brain required),
- Retention transparency: capped adapter lists with visible discard counts.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]  # .../backend
sys.path.insert(0, str(REPO))

from teka_studio.brain_loader import load_brain  # noqa: E402
from teka_studio.config import StudioSettings  # noqa: E402

BRAIN = load_brain(os.environ.get("TEKA_BRAIN_PATH", ""))
SETTINGS = StudioSettings(data_dir=Path("/tmp/teka-studio-rel-tests"))

requires_brain = pytest.mark.skipif(
    not BRAIN.available, reason=f"teka_brain unavailable: {BRAIN.failures}")


async def _drain(q: asyncio.Queue, max_frames: int = 5000) -> list:
    out = []
    while len(out) < max_frames:
        try:
            ev = await asyncio.wait_for(q.get(), timeout=0.05)
        except asyncio.TimeoutError:
            break
        out.append(ev)
    return out


# ---------------------------------------------------------------------------
# EventRecorder — bounded fan-out with visible truncation
# ---------------------------------------------------------------------------
class TestRecorderReliability:
    async def test_truncation_notice_on_overflow(self):
        """A slow client must LEARN that it lost frames (mission 3.2)."""
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-t", buffer_size=1000, ws_queue_size=4)
        sid, q = await rec.subscribe()
        for i in range(50):
            rec.emit("test.k", {"i": i})
        await asyncio.sleep(0.05)  # let call_soon_threadsafe callbacks run
        frames = await _drain(q)
        assert frames, "client must receive something"
        last = frames[-1]
        assert last["kind"] == "stream.truncated", f"last frame: {last['kind']}"
        assert last["seq"] is None, "control frame must not claim an event seq"
        assert last["data"]["dropped_total"] >= 40
        # re-sync must point at the FIRST seq the client missed, not the latest
        last_live = [f for f in frames if f.get("seq") is not None][-1]
        assert last["data"]["resume_from_seq"] == last_live["seq"] + 1
        st = rec.stats()
        assert st["dropped_for_clients"] >= 40
        assert st["truncation_notices"] >= 1
        assert st["subscribers"] == 1

    async def test_ordering_no_duplicates_when_client_keeps_up(self):
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-t", buffer_size=1000, ws_queue_size=128)
        sid, q = await rec.subscribe()
        for i in range(30):
            rec.emit("test.k", {"i": i})
        await asyncio.sleep(0.05)
        frames = await _drain(q)
        seqs = [f["seq"] for f in frames]
        assert seqs == sorted(seqs), "delivery order must match emission order"
        assert len(seqs) == len(set(seqs)), "no duplicate delivery"
        assert seqs == list(range(1, 31)), "every frame delivered exactly once"

    async def test_unsubscribe_stops_delivery_and_frees_slot(self):
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-t", buffer_size=100, ws_queue_size=64)
        sid, _q = await rec.subscribe()
        assert rec.subscriber_count() == 1
        await rec.unsubscribe(sid)
        assert rec.subscriber_count() == 0
        rec.emit("after", {})
        await asyncio.sleep(0.02)

    def test_stats_lifetime_vs_retained(self):
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-t", buffer_size=10)
        for i in range(25):
            rec.emit("test.k", {"i": i})
        st = rec.stats()
        assert st["lifetime_emitted"] == 25
        assert st["retained"] == 10
        assert st["dropped_from_buffer"] == 15
        assert st["oldest_retained_seq"] == 16
        assert st["buffer_maxlen"] == 10

    def test_close_idempotent_and_emit_safe_after_close(self, tmp_path):
        import json
        from teka_studio.events import EventRecorder
        p = tmp_path / "ev.jsonl"
        rec = EventRecorder("s-t", jsonl_path=p, buffer_size=100)
        rec.emit("a", {})
        rec.close()
        rec.close()  # second close must be a no-op, not an error
        rec.emit("b", {})  # in-flight straggler: buffered, never written
        st = rec.stats()
        assert st["post_close_events"] == 1
        assert st["jsonl"]["lines_written"] == 1
        assert st["jsonl"]["write_errors"] == 0
        lines = [json.loads(l) for l in p.read_text().strip().splitlines()]
        assert [l["kind"] for l in lines] == ["a"]


# ---------------------------------------------------------------------------
# Session lifecycle (mission 3.1) — Brain required
# ---------------------------------------------------------------------------
@requires_brain
class TestSessionLifecycle:
    def _session(self, **overrides):
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        cfg = SessionConfig(**{"max_steps": 30, **overrides})
        return CognitiveSession(cfg, BRAIN, SETTINGS, persist=False)

    def test_lifecycle_states_and_idempotent_close(self):
        sess = self._session()
        assert sess.state == "active"
        r1 = sess.close()
        assert r1["state"] == "closed" and r1["error"] is None
        r2 = sess.close()  # repeated shutdown must be safe
        assert r2["state"] == "closed"
        snap_state = sess.state
        assert snap_state == "closed"

    def test_use_after_close_raises_session_closed(self):
        from teka_studio.session import SessionClosedError
        sess = self._session()
        sess.step(1)
        sess.close()
        with pytest.raises(SessionClosedError):
            sess.step(1)
        with pytest.raises(SessionClosedError):
            sess.snapshot()
        with pytest.raises(SessionClosedError):
            sess.run_episode()

    def test_close_failure_is_observable_not_silent(self):
        from teka_studio.session import SESSION_CLOSE_FAILED
        sess = self._session()
        def boom():
            raise RuntimeError("disk gone")
        sess._close_store = boom  # noqa: SLF001 — deliberate fault injection
        res = sess.close()
        assert res["state"] == SESSION_CLOSE_FAILED
        assert "store close" in (res["error"] or "")
        assert "disk gone" in (res["error"] or "")
        assert sess.close()["state"] == SESSION_CLOSE_FAILED  # idempotent

    def test_session_cap_rejects_instead_of_evicting(self):
        from teka_studio.session import SessionLimitError, SessionManager
        mgr = SessionManager(BRAIN, SETTINGS, max_sessions=2)
        s1 = mgr.create(self._cfg())
        s2 = mgr.create(self._cfg())
        with pytest.raises(SessionLimitError):
            mgr.create(self._cfg())
        assert mgr.stats()["rejected_total"] == 1
        assert mgr.get(s1.id) is s1 and mgr.get(s2.id) is s2, "no silent eviction"
        mgr.close(s1.id)
        s3 = mgr.create(self._cfg())
        assert s3.state == "active"
        mgr.close_all()

    def _cfg(self):
        from teka_studio.schemas import SessionConfig
        return SessionConfig(max_steps=30)

    def test_concurrent_step_and_delete_are_safe(self):
        """DELETE while a step is in flight: both sides get a defined outcome."""
        from concurrent.futures import ThreadPoolExecutor
        from teka_studio.session import SessionClosedError
        sess = self._session()
        sess.step(1)
        def do_step():
            try:
                sess.step(3)
                return "ok"
            except SessionClosedError:
                return "closed"
        def do_close():
            return sess.close(reason="test race")["state"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_step = pool.submit(do_step)
            f_close = pool.submit(do_close)
            step_res = f_step.result(timeout=60)
            close_res = f_close.result(timeout=60)
        assert close_res in ("closed", "close_failed")
        assert step_res in ("ok", "closed"), f"undefined outcome: {step_res}"
        sess.close()  # idempotent regardless of interleaving

    def test_snapshot_carries_lifecycle_and_retention(self):
        sess = self._session()
        sess.step(1)
        snap = sess.snapshot()
        assert snap["state"] == "active"
        assert snap["closed_at"] is None
        for key in ("episode_summaries_retained", "episode_summaries_discarded",
                    "decision_records_retained", "cap", "note"):
            assert key in snap["retention"], f"retention field missing: {key}"
        assert snap["event_retention"]["buffer_maxlen"] == SETTINGS.event_buffer_size
        sess.close()

    def test_manager_close_all_collects_every_session(self):
        from teka_studio.session import SessionManager
        mgr = SessionManager(BRAIN, SETTINGS, max_sessions=4)
        mgr.create(self._cfg())
        mgr.create(self._cfg())
        results = mgr.close_all(reason="unit test")
        assert len(results) == 2
        assert all(r["state"] == "closed" for r in results)
        st = mgr.stats()
        assert st["live"] == 0 and st["closed_total"] == 2
        assert st["cleanup_failures"] == []


# ---------------------------------------------------------------------------
# WebSocket reliability (mission 3.2) — Brain required
# ---------------------------------------------------------------------------
@requires_brain
class TestWebSocketReliability:
    def _client(self):
        from fastapi.testclient import TestClient
        from teka_studio.app import create_app
        return TestClient(create_app())

    def test_replay_sync_then_live_in_order(self):
        sess_ref = {}
        with self._client() as client:
            sid = client.post("/api/v1/sessions", json={"max_steps": 30}).json()["session_id"]
            sess = None
            client.post(f"/api/v1/sessions/{sid}/step", json={"steps": 1})
            with client.websocket_connect(
                    f"/api/v1/sessions/{sid}/events/stream?since_seq=0") as ws:
                kinds = []
                synced = None
                for _ in range(200):
                    ev = ws.receive_json()
                    kinds.append(ev.get("kind"))
                    if ev.get("kind") == "stream.synced":
                        synced = ev
                        break
                assert synced is not None, "must receive stream.synced"
                assert synced["gap"] is False
                assert "session.created" in kinds, "replay must include the backlog"
                # live frame for a new step
                client.post(f"/api/v1/sessions/{sid}/step", json={"steps": 1})
                got_step = False
                seqs = []
                for _ in range(200):
                    ev = ws.receive_json()
                    if ev.get("kind") == "cognitive.step":
                        got_step = True
                        seqs.append(ev["seq"])
                        break
                    if "seq" in ev and ev["seq"] is not None:
                        seqs.append(ev["seq"])
                assert got_step, "live cognitive.step must arrive on the stream"
            from teka_studio import app as appmod
            sess = appmod.StudioState.sessions.get(sid)
            deadline = time.time() + 2.0
            while sess and sess.recorder.subscriber_count() and time.time() < deadline:
                time.sleep(0.05)
            assert sess.recorder.subscriber_count() == 0, "disconnect must free the queue slot"
            client.delete(f"/api/v1/sessions/{sid}")

    def test_two_clients_both_receive_live_frames(self):
        with self._client() as client:
            sid = client.post("/api/v1/sessions", json={"max_steps": 30}).json()["session_id"]
            url = f"/api/v1/sessions/{sid}/events/stream?since_seq=0"
            with client.websocket_connect(url) as ws1, \
                    client.websocket_connect(url) as ws2:
                for ws in (ws1, ws2):
                    for _ in range(100):
                        if ws.receive_json().get("kind") == "stream.synced":
                            break
                client.post(f"/api/v1/sessions/{sid}/step", json={"steps": 1})
                hits = []
                for ws in (ws1, ws2):
                    for _ in range(200):
                        ev = ws.receive_json()
                        if ev.get("kind") == "cognitive.step":
                            hits.append(ev["seq"])
                            break
                assert len(hits) == 2 and hits[0] == hits[1], "both clients, same event"
            client.delete(f"/api/v1/sessions/{sid}")

    def test_unknown_session_closes_with_4404(self):
        from fastapi import WebSocketDisconnect
        with self._client() as client:
            with pytest.raises(WebSocketDisconnect):
                with client.websocket_connect(
                        "/api/v1/sessions/s-missing/events/stream?since_seq=0"):
                    pass

    def test_slow_client_gets_truncation_notice(self):
        """ws_queue_size=8 + 50 steps → overflow is guaranteed; the queue must
        end with a stream.truncated marker, never silent loss."""
        from fastapi.testclient import TestClient
        from teka_studio import app as appmod
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        tiny = StudioSettings(data_dir=Path("/tmp/teka-studio-ws-tiny"),
                              ws_queue_size=8, event_buffer_size=200000,
                              session_list_cap=1000)
        sess = CognitiveSession(SessionConfig(max_steps=400), BRAIN, tiny, persist=False)
        try:
            with TestClient(appmod.create_app()) as client:
                appmod.StudioState.sessions._sessions[sess.id] = sess  # inject
                with client.websocket_connect(
                        f"/api/v1/sessions/{sess.id}/events/stream?since_seq=0") as ws:
                    truncated = None
                    seen = 0
                    sess.step(50)  # ~650 events into an 8-slot queue
                    while seen < 3000:
                        ev = ws.receive_json()
                        seen += 1
                        if ev.get("kind") == "stream.truncated":
                            truncated = ev
                            break
                    assert truncated is not None, "overflow must surface a truncation notice"
                    assert truncated["data"]["dropped_total"] > 0
                    assert truncated["data"]["resume_from_seq"] >= sess.recorder.last_seq - 700
                    st = sess.recorder.stats()
                    assert st["dropped_for_clients"] > 0
        finally:
            sess.close()

    def test_server_initiated_close_sends_session_closed_frame(self):
        with self._client() as client:
            sid = client.post("/api/v1/sessions", json={"max_steps": 30}).json()["session_id"]
            with client.websocket_connect(
                    f"/api/v1/sessions/{sid}/events/stream?since_seq=0") as ws:
                for _ in range(100):
                    if ws.receive_json().get("kind") == "stream.synced":
                        break
                client.delete(f"/api/v1/sessions/{sid}")
                seen_closed = False
                for _ in range(50):
                    ev = ws.receive_json()
                    if ev.get("kind") == "session.closed":
                        seen_closed = True
                        break
                assert seen_closed, "stream must end with session.closed, not silence"
            from teka_studio import app as appmod
            assert appmod.StudioState.sessions.get(sid) is None


# ---------------------------------------------------------------------------
# Retention transparency (mission 3.3) — Brain required
# ---------------------------------------------------------------------------
@requires_brain
class TestRetentionTransparency:
    def test_capped_lists_count_discards(self):
        from teka_studio.memory_api import metrics
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        tiny = StudioSettings(data_dir=Path("/tmp/teka-studio-ret"),
                              session_list_cap=5)
        sess = CognitiveSession(SessionConfig(max_steps=40), BRAIN, tiny, persist=False)
        try:
            sess.run_trials(8)
            snap = sess.snapshot()
            ret = snap["retention"]
            assert ret["episode_summaries_retained"] == 5
            assert ret["episode_summaries_discarded"] == 3
            assert snap["counters"]["episodes_done"] == 8, "lifetime total preserved"
            mem = sess.call(metrics, sess)
            assert mem["retention"]["episodes_total"] == 8
            assert mem["episodes"] == 5, "metrics computed over the retained window"
            assert "note" in mem["retention"]
        finally:
            sess.close()

    def test_event_retention_in_metrics(self):
        from teka_studio.memory_api import metrics
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        sess = CognitiveSession(SessionConfig(max_steps=30), BRAIN, SETTINGS, persist=False)
        try:
            sess.run_trials(2)
            m = sess.call(metrics, sess)
            er = m["event_retention"]
            for key in ("lifetime_emitted", "retained", "dropped_from_buffer",
                        "dropped_for_clients", "jsonl"):
                assert key in er, f"event retention field missing: {key}"
        finally:
            sess.close()
