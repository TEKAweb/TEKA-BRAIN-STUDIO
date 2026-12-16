"""Backend test suite.

Tests use the real Brain when available (TEKA_BRAIN_PATH or adjacent checkout);
tests that require the Brain are skipped with a clear message otherwise — the
Studio's own code is still exercised in demo/absence paths.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]  # .../backend  (suite must run from a
sys.path.insert(0, str(REPO))               # bare checkout, no pip install needed)

from teka_studio.brain_loader import load_brain  # noqa: E402
from teka_studio.config import StudioSettings  # noqa: E402

BRAIN = load_brain(os.environ.get("TEKA_BRAIN_PATH", ""))
SETTINGS = StudioSettings(data_dir=Path("/tmp/teka-studio-tests"))

requires_brain = pytest.mark.skipif(
    not BRAIN.available, reason=f"teka_brain unavailable: {BRAIN.failures}")


# ---------------------------------------------------------------------------
# brain loader
# ---------------------------------------------------------------------------
class TestBrainLoader:
    def test_handle_shape(self):
        assert hasattr(BRAIN, "available")
        assert isinstance(BRAIN.probes, dict)

    @requires_brain
    def test_all_probes_pass(self):
        failed = {k: v for k, v in BRAIN.probes.items() if not v}
        assert not failed, f"failing probes: {failed} {BRAIN.failures}"

    @requires_brain
    def test_version_reported(self):
        assert BRAIN.version and BRAIN.release


# ---------------------------------------------------------------------------
# schemas — validation bounds
# ---------------------------------------------------------------------------
class TestSchemas:
    def test_session_config_defaults(self):
        from teka_studio.schemas import SessionConfig
        c = SessionConfig()
        assert c.wall_layout == "classic" and c.rows == 9 and c.max_steps == 200

    def test_rejects_bad_layout(self):
        from pydantic import ValidationError
        from teka_studio.schemas import SessionConfig
        with pytest.raises(ValidationError):
            SessionConfig(wall_layout="made-up")

    def test_rejects_out_of_bounds(self):
        from pydantic import ValidationError
        from teka_studio.schemas import SessionConfig
        with pytest.raises(ValidationError):
            SessionConfig(rows=4)
        with pytest.raises(ValidationError):
            SessionConfig(slip_prob=0.9)

    def test_experiment_cap_helper(self):
        from teka_studio.schemas import ArmConfig, ExperimentRequest
        req = ExperimentRequest(arms=[ArmConfig(label="a"), ArmConfig(label="b")],
                                seeds=[1, 2, 3], episodes=10)
        assert req.total_episodes() == 60

    def test_no_extra_fields(self):
        from pydantic import ValidationError
        from teka_studio.schemas import SessionConfig
        with pytest.raises(ValidationError):
            SessionConfig(hacker_field="x")


# ---------------------------------------------------------------------------
# event recorder — bounded, monotonic, fan-out
# ---------------------------------------------------------------------------
class TestEventRecorder:
    def test_monotonic_seq_and_buffer(self):
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-test", buffer_size=10, jsonl_path=None)
        for i in range(25):
            rec.emit("test.k", {"i": i})
        assert rec.last_seq == 25
        tail = rec.tail(5)
        assert [e["data"]["i"] for e in tail] == [20, 21, 22, 23, 24]
        assert len(rec.since(0, limit=5)) == 5

    def test_jsonl_persistence(self, tmp_path):
        import json
        from teka_studio.events import EventRecorder
        p = tmp_path / "events.jsonl"
        rec = EventRecorder("s-test", jsonl_path=p)
        rec.emit("a", {"x": 1})
        rec.emit("b", {"x": 2})
        rec.close()
        lines = [json.loads(l) for l in p.read_text().strip().splitlines()]
        assert [l["kind"] for l in lines] == ["a", "b"]
        assert all("seq" in l and "ts" in l for l in lines)

    def test_brain_event_wraps_verbatim(self):
        from teka_studio.events import EventRecorder
        rec = EventRecorder("s-test", jsonl_path=None)
        ev = rec.emit_brain_event(
            {"id": 7, "ts": 123.0, "channel": "episodic", "event_type": "store",
             "level": "info", "data": {"x": 1}}, episode=0, step=2)
        assert ev["origin"] == "brain"
        assert ev["data"]["channel"] == "episodic"
        assert ev["data"]["ts_brain"] == 123.0


# ---------------------------------------------------------------------------
# cognitive session — the real adapter (requires Brain)
# ---------------------------------------------------------------------------
@requires_brain
class TestCognitiveSession:
    def _session(self, **overrides) -> "CognitiveSession":  # noqa: F821
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        cfg = SessionConfig(**{"max_steps": 30, **overrides})
        return CognitiveSession(cfg, BRAIN, SETTINGS, persist=False)

    def test_session_builds_and_emits_created(self):
        sess = self._session()
        kinds = [e["kind"] for e in sess.recorder.tail(10)]
        assert "session.created" in kinds
        snap = sess.snapshot()
        assert snap["mode"] == "real"
        assert snap["env"]["rows"] == 9
        assert snap["optimal_path_length"] == 16  # classic layout reference
        sess.close()

    def test_step_produces_contract_events(self):
        sess = self._session()
        out = sess.step(3)
        kinds = [e["kind"] for e in sess.recorder.tail(200)]
        assert "episode.started" in kinds
        assert kinds.count("cognitive.step") >= 3
        assert "brain.event" in kinds  # episodic store events from the real store
        step_ev = [e for e in out["events"] if e["kind"] == "cognitive.step"][-1]
        d = step_ev["data"]
        for key in ("state", "perception", "wm_items", "associated", "selection",
                    "knowledge", "plan", "decision", "stage_timings", "step_result",
                    "env", "memory_after"):
            assert key in d, f"missing contract field {key}"
        assert d["decision"]["source"]
        assert "reward" in d["step_result"]
        sess.close()

    def test_full_episode_finishes_with_summary(self):
        sess = self._session()
        out = sess.run_episode()
        s = out["episode_summary"]
        assert s is not None and s["episode"] == 0
        assert s["steps"] <= 30
        kinds = [e["kind"] for e in sess.recorder.tail(2000)]
        assert "episode.finished" in kinds
        # 14 real stage names must appear in stage events
        stages = {e["data"]["stage"] for e in sess.recorder.tail(4000)
                  if e["kind"] == "stage"}
        expected = {"perceive", "identify_context", "wm_retrieve", "associative_retrieve",
                    "routine_select", "knowledge_retrieve", "plan", "act", "execute",
                    "observe", "store_experience", "learn_evaluate", "consolidate",
                    "metacognition"}
        assert expected.issubset(stages)
        sess.close()

    def test_training_runs_and_memory_grows(self):
        sess = self._session(max_steps=60)
        sess.run_trials(8)
        snap = sess.snapshot()
        assert snap["counters"]["episodes_done"] == 8
        mem = snap["memory"]
        assert mem["episodic_total"] > 0
        assert mem["association_edges"] >= 0
        sess.close()

    def test_memory_inspection_endpoints(self):
        from teka_studio import memory_api
        sess = self._session()
        sess.run_trials(2)
        epi = sess.call(memory_api.episodic, sess, limit=20)
        assert epi["count"] > 0 and "origin" in epi["records"][0]
        sem = sess.call(memory_api.semantic, sess)
        assert "facts" in sem and "contradictions" in sem
        assoc = sess.call(memory_api.associations, sess)
        assert "edges" in assoc
        wm = sess.call(memory_api.working_memory, sess)
        assert wm["capacity"] == 12
        dec = sess.call(memory_api.decisions, sess)
        assert "traces" in dec
        met = sess.call(memory_api.metrics, sess)
        assert met["episodes"] == 2
        sess.close()

    def test_disabled_subsystems_degrade_honestly(self):
        from teka_studio import memory_api
        sess = self._session(associations_enabled=False, semantic_enabled=False,
                             planner_enabled=False, routines_enabled=False)
        out = sess.step(2)
        step_ev = [e for e in out["events"] if e["kind"] == "cognitive.step"][-1]
        d = step_ev["data"]
        assert d["associated"] == [] and d["knowledge"] == []
        sem = sess.call(memory_api.semantic, sess)
        assert sem["stats"] is None
        sess.close()

    def test_random_agent_has_no_decision_policy(self):
        from teka_studio import memory_api
        sess = self._session(agent_type="random")
        sess.step(2)
        dec = sess.call(memory_api.decisions, sess)
        assert dec["traces"] == []
        assert "not installed" in dec.get("note", "")
        sess.close()

    def test_q_lambda_agent(self):
        sess = self._session(agent_type="q_lambda", max_steps=30)
        out = sess.run_episode()
        assert out["episode_summary"] is not None
        sess.close()

    def test_events_endpoint_resume_by_seq(self):
        sess = self._session()
        sess.step(2)
        last = sess.recorder.last_seq
        evs = sess.recorder.since(last - 3, limit=100)
        assert all(e["seq"] > last - 3 for e in evs)
        sess.close()


# ---------------------------------------------------------------------------
# experiments (requires Brain) — small but real
# ---------------------------------------------------------------------------
@requires_brain
class TestExperiments:
    def test_small_experiment_runs(self):
        from teka_studio.experiments import experiment_csv, run_experiment
        from teka_studio.schemas import ArmConfig, ExperimentRequest, SessionConfig
        req = ExperimentRequest(
            name="t",
            base=SessionConfig(max_steps=40),
            arms=[ArmConfig(label="full"), ArmConfig(label="no-wm-guard", wm_guard=False)],
            seeds=[11], episodes=5, eval_episodes=5)
        result = run_experiment(BRAIN, SETTINGS, req)
        assert len(result["arms"]) == 2
        a0 = result["arms"][0]
        assert a0["seeds"][0]["eval"]["n_episodes"] == 5
        assert a0["summary"]["train_success_rate_mean"] >= 0.0
        csv = experiment_csv(result)
        assert csv.startswith("arm,seed,train_success_rate")

    def test_experiment_cap_enforced(self):
        from teka_studio.experiments import run_experiment
        from teka_studio.schemas import ArmConfig, ExperimentRequest
        req = ExperimentRequest(
            arms=[ArmConfig(label="a") for _ in range(4)],
            seeds=[1] * 8, episodes=200)
        with pytest.raises(ValueError):
            run_experiment(BRAIN, SETTINGS, req)


# ---------------------------------------------------------------------------
# API layer (httpx ASGI client)
# ---------------------------------------------------------------------------
class TestApi:
    @requires_brain
    def test_capabilities_and_flow(self):
        from fastapi.testclient import TestClient
        from teka_studio.app import create_app
        app = create_app()
        with TestClient(app) as client:
            caps = client.get("/api/v1/system/capabilities").json()
            assert caps["brain_available"] is True
            assert caps["mode"] == "real"
            sid = client.post("/api/v1/sessions", json={"max_steps": 30}).json()["session_id"]
            r = client.post(f"/api/v1/sessions/{sid}/step", json={"steps": 2})
            assert r.status_code == 200
            data = r.json()
            assert len(data["events"]) >= 2
            assert "snapshot" in data
            mem = client.get(f"/api/v1/sessions/{sid}/memory/working").json()
            assert mem["capacity"] == 12
            dec = client.get(f"/api/v1/sessions/{sid}/decisions").json()
            assert "traces" in dec
            ev = client.get(f"/api/v1/sessions/{sid}/events?since_seq=0").json()
            assert ev["last_seq"] > 0
            met = client.get(f"/api/v1/sessions/{sid}/metrics").json()
            assert "episodes" in met
            client.delete(f"/api/v1/sessions/{sid}")

    def test_capabilities_without_brain_reports_demo(self, monkeypatch):
        from fastapi.testclient import TestClient
        import teka_studio.app as appmod
        from teka_studio.brain_loader import BrainHandle

        handle = BrainHandle()
        handle.probes = {"package": False}
        handle.failures = {"package": "simulated absence"}
        monkeypatch.setattr(appmod, "load_brain", lambda path: handle)
        app = appmod.create_app()
        with TestClient(app) as client:
            caps = client.get("/api/v1/system/capabilities").json()
            assert caps["mode"] == "demo"
            assert caps["brain_available"] is False

    @requires_brain
    def test_validation_rejects_bad_input(self):
        from fastapi.testclient import TestClient
        from teka_studio.app import create_app
        app = create_app()
        with TestClient(app) as client:
            r = client.post("/api/v1/sessions", json={"wall_layout": "nope"})
            assert r.status_code == 422
            r = client.post("/api/v1/sessions", json={"seed": -5})
            assert r.status_code == 422
            r = client.post("/api/v1/sessions", json={"max_steps": 99999})
            assert r.status_code == 422
            r404 = client.post("/api/v1/sessions/does-not-exist/step", json={"steps": 1})
            assert r404.status_code == 404

    @requires_brain
    def test_experiment_route(self):
        from fastapi.testclient import TestClient
        from teka_studio.app import create_app
        app = create_app()
        with TestClient(app) as client:
            payload = {
                "name": "route-test",
                "base": {"max_steps": 30},
                "arms": [{"label": "cognitive"}],
                "seeds": [11], "episodes": 5, "eval_episodes": 5,
            }
            r = client.post("/api/v1/experiments", json=payload)
            assert r.status_code == 200
            exp_id = r.json()["id"]
            assert client.get("/api/v1/experiments").status_code == 200
            assert client.get(f"/api/v1/experiments/{exp_id}").status_code == 200
            csv = client.get(f"/api/v1/experiments/{exp_id}?format=csv").text
            assert csv.startswith("arm,seed")


# ---------------------------------------------------------------------------
# demo dataset (committed artifact)
# ---------------------------------------------------------------------------
class TestDemoDataset:
    def test_demo_loader_never_crashes(self):
        from teka_studio.demo import load_demo_dataset
        data = load_demo_dataset()
        assert "available" in data and "events" in data

    def test_demo_dataset_is_real_recorded_data(self):
        from teka_studio.demo import load_demo_dataset
        data = load_demo_dataset()
        if not data.get("available"):
            pytest.skip("demo dataset not generated")
        meta = data["meta"]
        assert meta.get("brain_version")
        assert meta.get("generated_by", "").startswith("scripts/")
        steps = [e for e in data["events"] if e["kind"] == "cognitive.step"]
        assert steps, "demo dataset must contain real step events"
        for s in steps[:5]:
            assert s["origin"] == "adapter"
            assert "decision" in s["data"] and "memory_after" in s["data"]
        assert data["episode_summaries"], "must contain real episode summaries"


# ---------------------------------------------------------------------------
# audit regression tests (2026-12-16 independent audit)
# ---------------------------------------------------------------------------
class TestAuditRegressions:
    @requires_brain
    def test_load_brain_honors_env_var(self, monkeypatch):
        """TEKA_BRAIN_PATH must be honored wherever load_brain is called —
        not only by the app lifespan (audit finding: tests silently skipped)."""
        monkeypatch.setenv("TEKA_BRAIN_PATH", BRAIN.source_path or "")
        handle = load_brain(os.environ["TEKA_BRAIN_PATH"])
        assert handle.available, f"explicit path failed: {handle.failures}"
        assert handle.source_path == BRAIN.source_path

    def test_jsonable_numpy_values(self):
        """_jsonable must survive numpy scalars AND multi-element arrays."""
        np = pytest.importorskip("numpy")
        from teka_studio.session import _jsonable
        assert _jsonable(np.float64(0.25)) == 0.25
        assert _jsonable(np.int64(7)) == 7
        arr = _jsonable(np.array([1.0, 2.0]))
        assert isinstance(arr, (list, str)), f"multi-element array must not raise: got {arr!r}"

    @requires_brain
    def test_concurrent_steps_are_serialized(self):
        """Concurrent POST /step-equivalent calls must never interleave the
        episode driver (audit finding: sync routes run in a threadpool)."""
        from concurrent.futures import ThreadPoolExecutor
        from teka_studio.schemas import SessionConfig
        from teka_studio.session import CognitiveSession
        sess = CognitiveSession(SessionConfig(max_steps=40), BRAIN, SETTINGS, persist=False)
        try:
            with ThreadPoolExecutor(max_workers=6) as pool:
                outs = list(pool.map(lambda _: sess.step(1), range(8)))
        finally:
            n = sess.snapshot()["counters"]["steps_total"]
            sess.close()
        seqs = [ev["seq"] for out in outs for ev in out["events"]]
        assert len(seqs) == len(set(seqs)), "duplicate event seqs under concurrency"
        assert seqs == sorted(seqs), "event seqs must be monotonic"
        assert n >= 8, f"all concurrent steps must land: got {n}/8"

    @requires_brain
    def test_experiment_summary_keys_are_contract_stable(self):
        """Frontend reads summary keys verbatim — this pins them (audit finding:
        episodes_to_0.9_mean vs episodes_to_0_9_mean mismatch)."""
        from teka_studio.experiments import run_experiment
        from teka_studio.schemas import ArmConfig, ExperimentRequest, SessionConfig
        req = ExperimentRequest(
            name="key-contract", base=SessionConfig(max_steps=30),
            arms=[ArmConfig(label="a")], seeds=[11], episodes=5, eval_episodes=5)
        result = run_experiment(BRAIN, SETTINGS, req)
        summary = result["arms"][0]["summary"]
        for key in ("train_success_rate_mean", "eval_success_rate_mean",
                    "episodes_to_0.9_mean", "seeds_reached_0.9",
                    "wilson_ci_train_success"):
            assert key in summary, f"contract key missing: {key}"

    @requires_brain
    def test_broken_brain_build_returns_503(self, monkeypatch):
        """An incompatible Brain must degrade to an honest 503, not a raw 500."""
        from fastapi.testclient import TestClient
        import teka_studio.app as appmod
        app = appmod.create_app()
        with TestClient(app) as client:
            def boom(cfg):
                raise RuntimeError("simulated incompatible teka_brain: missing kwarg")
            monkeypatch.setattr(appmod.StudioState.sessions, "create", boom)
            r = client.post("/api/v1/sessions", json={"max_steps": 30})
            assert r.status_code == 503
            assert "incompatible" in r.json()["detail"].lower()
