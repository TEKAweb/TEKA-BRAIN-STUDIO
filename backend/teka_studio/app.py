"""TEKA-BRAIN Studio — FastAPI application.

All routes are validated, bounded, and local-first. The only side effects are
under the Studio data dir. The built frontend is served statically when present.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from contextlib import asynccontextmanager
from typing import Any, Dict, Optional

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import CONTRACT_VERSION, __version__
from .brain_loader import load_brain, wall_layouts
from .config import settings
from .demo import load_demo_dataset
from .events import EventRecorder, capture_main_loop
from .experiments import (experiment_csv, list_experiments, load_experiment,
                          run_experiment)
from .memory_api import (associations, brain_events, consolidation_history,
                         decisions, episodic, goals, metrics, partial_cue,
                         routines, semantic, skills, working_memory)
from .schemas import (ExperimentRequest, ResetRequest, SessionConfig,
                      StepRequest, TrialsRequest)
from .session import (CognitiveSession, SessionClosedError, SessionLimitError,
                      SessionManager)

log = logging.getLogger("teka_studio.app")


class StudioState:
    brain = None
    sessions: Optional[SessionManager] = None


# One CPU-bound experiment at a time (real Brain stacks, real episodes);
# a concurrent run gets an honest HTTP 409 instead of oversubscribing.
_experiment_slots = threading.BoundedSemaphore(settings.max_concurrent_experiments)


@asynccontextmanager
async def lifespan(app: FastAPI):
    capture_main_loop(asyncio.get_running_loop())
    settings.ensure_dirs()
    StudioState.brain = load_brain(settings.brain_path)
    StudioState.sessions = SessionManager(StudioState.brain, settings)
    yield
    # deterministic shutdown: close every session, surface cleanup failures
    for res in StudioState.sessions.close_all(reason="server shutdown"):
        if res.get("state") not in ("closed", "not_found"):
            log.warning("session %s shutdown cleanup: state=%s error=%s",
                        res.get("session_id"), res.get("state"), res.get("error"))
    log.info("session stats at shutdown: %s", StudioState.sessions.stats())


def create_app() -> FastAPI:
    app = FastAPI(
        title="TEKA-BRAIN Studio API",
        version=__version__,
        description="Inspection API for the TEKA-BRAIN cognitive architecture "
                    f"(event contract {CONTRACT_VERSION}, experimental).",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )

    @app.exception_handler(SessionClosedError)
    async def _closed_handler(_req, exc: SessionClosedError):
        return JSONResponse(status_code=409,
                            content={"detail": f"session is closed: {exc}"})

    @app.exception_handler(SessionLimitError)
    async def _limit_handler(_req, exc: SessionLimitError):
        return JSONResponse(status_code=429, content={"detail": str(exc)})

    _routes(app)
    dist = settings.frontend_dist
    if dist.exists() and (dist / "index.html").exists():
        app.mount("/", StaticFiles(directory=str(dist), html=True), name="frontend")
    return app


def _get_session(session_id: str) -> CognitiveSession:
    sess = StudioState.sessions.get(session_id)
    if sess is None:
        raise HTTPException(status_code=404, detail="session not found")
    return sess


def _routes(app: FastAPI) -> None:
    # ---------- system ----------
    @app.get("/api/v1/system/capabilities")
    def capabilities() -> Dict[str, Any]:
        brain = StudioState.brain
        return {
            "studio_version": __version__,
            "contract_version": CONTRACT_VERSION,
            "mode": "real" if brain and brain.available else "demo",
            "brain_available": bool(brain and brain.available),
            "brain_version": brain.version if brain else None,
            "brain_release": brain.release if brain else None,
            "brain_path": brain.source_path if brain else None,
            "probes": brain.probes if brain else {},
            "failures": brain.failures if brain else {},
            "wall_layouts": wall_layouts(brain) if brain and brain.available else {},
            "limits": {
                "max_sessions": settings.max_sessions,
                "event_buffer_size": settings.event_buffer_size,
                "ws_queue_size": settings.ws_queue_size,
                "session_list_cap": settings.session_list_cap,
                "max_experiment_episodes": settings.max_experiment_episodes,
                "max_concurrent_experiments": settings.max_concurrent_experiments,
            },
            "session_stats": StudioState.sessions.stats() if StudioState.sessions else {},
            "privacy": "no telemetry; no outbound network calls; local-first",
        }

    @app.get("/api/v1/system/health")
    def health() -> Dict[str, str]:
        return {"status": "ok", "mode": "real" if StudioState.brain and StudioState.brain.available else "demo"}

    # ---------- sessions ----------
    @app.post("/api/v1/sessions")
    def create_session(cfg: SessionConfig) -> Dict[str, Any]:
        try:
            sess = StudioState.sessions.create(cfg)
        except SessionLimitError:
            raise  # handled by the registered 429 handler
        except Exception as exc:  # noqa: BLE001 — an incompatible Brain must
            # degrade to an honest 503, never a raw 500 (audit fix 2026-12-16).
            raise HTTPException(
                status_code=503,
                detail=(f"session build failed — this teka_brain build is "
                        f"incompatible or broken: {type(exc).__name__}: {exc}. "
                        f"The Studio will not fake REAL mode; check "
                        f"/api/v1/system/capabilities for probe details."))
        return sess.snapshot()

    @app.get("/api/v1/sessions")
    def list_sessions() -> Dict[str, Any]:
        mgr = StudioState.sessions
        return {"sessions": mgr.list_ids(),  # ids (back-compat)
                "details": mgr.details(),
                "stats": mgr.stats()}

    @app.get("/api/v1/sessions/{session_id}")
    def session_snapshot(session_id: str) -> Dict[str, Any]:
        return _get_session(session_id).snapshot()

    @app.post("/api/v1/sessions/{session_id}/step")
    def session_step(session_id: str, req: StepRequest) -> Dict[str, Any]:
        return _get_session(session_id).step(req.steps)

    @app.post("/api/v1/sessions/{session_id}/episode")
    def session_episode(session_id: str) -> Dict[str, Any]:
        return _get_session(session_id).run_episode()

    @app.post("/api/v1/sessions/{session_id}/trials")
    def session_trials(session_id: str, req: TrialsRequest) -> Dict[str, Any]:
        return _get_session(session_id).run_trials(req.count)

    @app.post("/api/v1/sessions/{session_id}/reset")
    def session_reset(session_id: str, req: ResetRequest) -> Dict[str, Any]:
        return _get_session(session_id).reset(req.keep_memory)

    @app.delete("/api/v1/sessions/{session_id}")
    def session_delete(session_id: str) -> Dict[str, Any]:
        res = StudioState.sessions.close(session_id)
        if res.get("state") == "not_found":
            raise HTTPException(status_code=404, detail="session not found")
        return {"closed": session_id, "state": res.get("state"),
                "error": res.get("error")}

    # ---------- events ----------
    @app.get("/api/v1/sessions/{session_id}/events")
    def session_events(session_id: str, since_seq: int = 0, limit: int = Query(200, ge=1, le=2000),
                       kind: Optional[str] = None) -> Dict[str, Any]:
        sess = _get_session(session_id)
        evs = sess.recorder.since(since_seq, limit)
        if kind:
            evs = [e for e in evs if e["kind"] == kind]
        stats = sess.recorder.stats()
        return {
            "events": evs,
            "last_seq": sess.recorder.last_seq,
            # honest re-sync support: the ring buffer is a window, not the
            # full history — the JSONL file is the complete record
            "oldest_seq": stats["oldest_retained_seq"],
            "buffer_maxlen": stats["buffer_maxlen"],
            "lifetime_emitted": stats["lifetime_emitted"],
            "dropped_from_buffer": stats["dropped_from_buffer"],
        }

    @app.websocket("/api/v1/sessions/{session_id}/events/stream")
    async def session_events_stream(ws: WebSocket, session_id: str, since_seq: int = 0):
        sess = StudioState.sessions.get(session_id)
        if sess is None:
            await ws.close(code=4404)
            return
        await ws.accept()
        sid, q = await sess.recorder.subscribe()
        try:
            # replay from the ring buffer first (bounded), then live frames
            for ev in sess.recorder.since(since_seq, limit=5000):
                await ws.send_json(ev)
            stats = sess.recorder.stats()
            await ws.send_json({
                "kind": "stream.synced", "last_seq": sess.recorder.last_seq,
                "session_id": session_id,
                # honest sync: tell the client if since_seq predates the buffer
                "oldest_seq": stats["oldest_retained_seq"],
                "gap": since_seq > 0 and since_seq < (stats["oldest_retained_seq"] or 0),
            })
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    await ws.send_json({"kind": "stream.ping",
                                        "last_seq": sess.recorder.last_seq})
                    continue
                await ws.send_json(ev)
                if ev.get("kind") == "session.closed":
                    break  # server-initiated end: client sees the frame, then the close
        except WebSocketDisconnect:
            pass
        finally:
            await sess.recorder.unsubscribe(sid)
            try:
                await ws.close()
            except Exception:  # noqa: BLE001 — already closed by the client
                pass

    # ---------- memory ----------
    # All memory/decision reads touch the Brain's SQLite store, which is
    # thread-affine — they execute on the session's dedicated Brain thread.
    @app.get("/api/v1/sessions/{session_id}/memory/episodic")
    def mem_episodic(session_id: str, limit: int = Query(100, ge=1, le=300),
                     kind: Optional[str] = None,
                     validation_status: Optional[str] = None,
                     state_key: Optional[str] = None,
                     include_archived: bool = False):
        return _get_session(session_id).call(
            episodic, _get_session(session_id), limit=limit, kind=kind,
            validation_status=validation_status, state_key=state_key,
            include_archived=include_archived)

    @app.get("/api/v1/sessions/{session_id}/memory/episodic/cue")
    def mem_episodic_cue(session_id: str, state: Optional[int] = None,
                         action: Optional[int] = None,
                         reward_sign: Optional[int] = None,
                         done: Optional[bool] = None,
                         next_state: Optional[int] = None,
                         context: str = "", limit: int = Query(10, ge=1, le=50)):
        sess = _get_session(session_id)
        return sess.call(partial_cue, sess, state=state, action=action,
                         reward_sign=reward_sign, done=done, next_state=next_state,
                         context=context, limit=limit)

    @app.get("/api/v1/sessions/{session_id}/memory/semantic")
    def mem_semantic(session_id: str, subject: Optional[str] = None,
                     predicate: Optional[str] = None, object_: Optional[str] = None,
                     include_superseded: bool = False,
                     limit: int = Query(100, ge=1, le=300)):
        sess = _get_session(session_id)
        return sess.call(semantic, sess, subject=subject, predicate=predicate,
                         object_=object_, include_superseded=include_superseded,
                         limit=limit)

    @app.get("/api/v1/sessions/{session_id}/memory/associations")
    def mem_associations(session_id: str, limit: int = Query(200, ge=1, le=1000),
                         node_id: Optional[str] = None):
        sess = _get_session(session_id)
        return sess.call(associations, sess, limit=limit, node_id=node_id)

    @app.get("/api/v1/sessions/{session_id}/memory/working")
    def mem_working(session_id: str):
        sess = _get_session(session_id)
        return sess.call(working_memory, sess)

    @app.get("/api/v1/sessions/{session_id}/memory/routines")
    def mem_routines(session_id: str, status: Optional[str] = None):
        sess = _get_session(session_id)
        return sess.call(routines, sess, status=status)

    @app.get("/api/v1/sessions/{session_id}/memory/skills")
    def mem_skills(session_id: str):
        sess = _get_session(session_id)
        return sess.call(skills, sess)

    @app.get("/api/v1/sessions/{session_id}/memory/goals")
    def mem_goals(session_id: str, status: Optional[str] = None):
        sess = _get_session(session_id)
        return sess.call(goals, sess, status=status)

    @app.get("/api/v1/sessions/{session_id}/memory/consolidation")
    def mem_consolidation(session_id: str, limit: int = Query(50, ge=1, le=300)):
        sess = _get_session(session_id)
        return sess.call(consolidation_history, sess, limit=limit)

    # ---------- decisions / metrics ----------
    @app.get("/api/v1/sessions/{session_id}/decisions")
    def session_decisions(session_id: str, limit: int = Query(200, ge=1, le=1000),
                          episode: Optional[int] = None):
        sess = _get_session(session_id)
        return sess.call(decisions, sess, limit=limit, episode=episode)

    @app.get("/api/v1/sessions/{session_id}/metrics")
    def session_metrics(session_id: str):
        sess = _get_session(session_id)
        return sess.call(metrics, sess)

    @app.get("/api/v1/sessions/{session_id}/brain-events")
    def session_brain_events(session_id: str, limit: int = Query(100, ge=1, le=1000),
                             channel: Optional[str] = None,
                             level: Optional[str] = None):
        sess = _get_session(session_id)
        return sess.call(brain_events, sess, limit=limit, channel=channel, level=level)

    # ---------- experiments ----------
    @app.post("/api/v1/experiments")
    def experiments_run(req: ExperimentRequest):
        if not _experiment_slots.acquire(blocking=False):
            raise HTTPException(
                status_code=409,
                detail=("another experiment is already running (cap: "
                        f"{settings.max_concurrent_experiments} concurrent); "
                        "experiments execute real Brain episodes and are "
                        "serialized on purpose — retry when it finishes"))
        try:
            return run_experiment(StudioState.brain, settings, req)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        finally:
            _experiment_slots.release()

    @app.get("/api/v1/experiments")
    def experiments_list():
        return {"experiments": list_experiments(settings)}

    @app.get("/api/v1/experiments/{exp_id}")
    def experiment_get(exp_id: str, format: Optional[str] = None):
        result = load_experiment(settings, exp_id)
        if result is None:
            raise HTTPException(status_code=404, detail="experiment not found")
        if format == "csv":
            return PlainTextResponse(experiment_csv(result), media_type="text/csv")
        return result

    # ---------- demo ----------
    @app.get("/api/v1/demo/dataset")
    def demo_dataset():
        data = load_demo_dataset()
        if not data.get("available"):
            return JSONResponse(data, status_code=200)
        return data

    @app.get("/api/v1/demo/meta")
    def demo_meta():
        data = load_demo_dataset()
        return {k: v for k, v in data.items() if k != "events"} | {
            "event_count": len(data.get("events", []))}


app = create_app()
