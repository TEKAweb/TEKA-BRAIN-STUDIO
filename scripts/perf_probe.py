#!/usr/bin/env python3
"""Performance & stability probe — real TEKA-BRAIN, real adapter, real numbers.

Measures (mission §6):
  1. session create latency
  2. single-step latency distribution (100 steps)
  3. long-run soak: 60 episodes — wall time, RSS growth, event retention stats
  4. large-buffer replay cost (full ring scan)
  5. concurrent sessions stepping in parallel
  6. repeated small experiments — wall time & RSS stability

Everything is measured live; nothing is estimated. Results print as JSON and
are written to stdout only — docs/PERFORMANCE.md cites a specific recorded run.

Usage: python3 scripts/perf_probe.py [--soak-episodes 60] [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import threading
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "backend"))

from teka_studio.brain_loader import load_brain  # noqa: E402
from teka_studio.config import StudioSettings  # noqa: E402
from teka_studio.experiments import run_experiment  # noqa: E402
from teka_studio.schemas import ArmConfig, ExperimentRequest, SessionConfig  # noqa: E402
from teka_studio.session import CognitiveSession  # noqa: E402


def rss_mb() -> float:
    """Resident set size in MB (Linux /proc)."""
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) / 1024.0
    except OSError:
        pass
    return 0.0


def pct(xs: list[float], q: float) -> float:
    return sorted(xs)[min(len(xs) - 1, int(q * len(xs)))]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--soak-episodes", type=int, default=60)
    ap.add_argument("--json", type=Path, default=None)
    args = ap.parse_args()

    brain = load_brain("")
    if not brain.available:
        print("ERROR: real Brain required for performance probes:", brain.failures)
        return 1
    out: dict = {
        "platform": sys.platform,
        "python": sys.version.split()[0],
        "brain_version": brain.version,
        "brain_release": brain.release,
        "rss_start_mb": round(rss_mb(), 1),
    }
    settings = StudioSettings(data_dir=Path("/tmp/teka-studio-perf"))
    print(f"brain {brain.version} ({brain.release}) | RSS start {out['rss_start_mb']} MB")

    # ---- 1. session create latency -----------------------------------
    creates: list[float] = []
    sessions = []
    for _ in range(5):
        t0 = time.perf_counter()
        s = CognitiveSession(SessionConfig(max_steps=200), brain, settings, persist=False)
        creates.append((time.perf_counter() - t0) * 1000)
        sessions.append(s)
    out["session_create_ms"] = {"p50": round(statistics.median(creates), 1),
                                "max": round(max(creates), 1)}
    for s in sessions:
        s.close()
    print("1) create:", out["session_create_ms"])

    # ---- 2. step latency ----------------------------------------------
    sess = CognitiveSession(SessionConfig(max_steps=2000), brain, settings, persist=False)
    try:
        lat: list[float] = []
        for _ in range(100):
            t0 = time.perf_counter()
            sess.step(1)
            lat.append((time.perf_counter() - t0) * 1000)
        out["step_latency_ms"] = {"p50": round(statistics.median(lat), 2),
                                  "p95": round(pct(lat, 0.95), 2),
                                  "max": round(max(lat), 2),
                                  "n": len(lat)}
        print("2) step:", out["step_latency_ms"])

        # ---- 3. soak: 60 episodes ------------------------------------
        rss_before = rss_mb()
        t0 = time.perf_counter()
        out_soak = sess.run_trials(args.soak_episodes)
        soak_sec = time.perf_counter() - t0
        st = sess.recorder.stats()
        out["soak"] = {
            "episodes": args.soak_episodes,
            "wall_sec": round(soak_sec, 2),
            "episodes_per_sec": round(args.soak_episodes / soak_sec, 2),
            "rss_before_mb": round(rss_before, 1),
            "rss_after_mb": round(rss_mb(), 1),
            "rss_growth_mb": round(rss_mb() - rss_before, 1),
            "events_lifetime": st["lifetime_emitted"],
            "events_retained": st["retained"],
            "events_dropped_from_buffer": st["dropped_from_buffer"],
            "buffer_maxlen": st["buffer_maxlen"],
            "episodes_retained_metrics": out_soak["snapshot"]["retention"]["episode_summaries_retained"],
            "steps_total": out_soak["snapshot"]["counters"]["steps_total"],
        }
        print("3) soak:", out["soak"])

        # ---- 4. full-buffer replay -----------------------------------
        t0 = time.perf_counter()
        evs = sess.recorder.since(0, limit=20000)
        out["replay_full_buffer"] = {
            "events": len(evs), "ms": round((time.perf_counter() - t0) * 1000, 2)}
        print("4) replay:", out["replay_full_buffer"])
    finally:
        sess.close()

    # ---- 5. concurrent sessions ---------------------------------------
    n = 4
    workers: list[CognitiveSession] = [
        CognitiveSession(SessionConfig(max_steps=200, seed=1000 + i), brain, settings,
                         persist=False) for i in range(n)]
    errs: list[str] = []
    steps_done = [0] * n
    def chew(i: int) -> None:
        try:
            for _ in range(30):
                workers[i].step(1)
                steps_done[i] += 1
        except Exception as exc:  # noqa: BLE001
            errs.append(f"session{i}: {type(exc).__name__}: {exc}")
    t0 = time.perf_counter()
    threads = [threading.Thread(target=chew, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    conc_sec = time.perf_counter() - t0
    for w in workers:
        w.close()
    out["concurrent_sessions"] = {
        "sessions": n, "steps_total": sum(steps_done), "wall_sec": round(conc_sec, 2),
        "steps_per_sec_total": round(sum(steps_done) / conc_sec, 1),
        "errors": errs}
    print("5) concurrent:", out["concurrent_sessions"])

    # ---- 6. repeated experiments --------------------------------------
    rss_before = rss_mb()
    times = []
    for run in range(3):
        req = ExperimentRequest(
            name=f"perf-{run}", base=SessionConfig(max_steps=40),
            arms=[ArmConfig(label="a")], seeds=[11], episodes=8, eval_episodes=8)
        t0 = time.perf_counter()
        run_experiment(brain, settings, req)
        times.append(round(time.perf_counter() - t0, 2))
    out["repeated_experiments"] = {
        "runs": 3, "wall_sec_each": times,
        "rss_before_mb": round(rss_before, 1), "rss_after_mb": round(rss_mb(), 1)}
    print("6) experiments:", out["repeated_experiments"])
    out["rss_end_mb"] = round(rss_mb(), 1)

    payload = json.dumps(out, indent=2)
    print(payload)
    if args.json:
        args.json.write_text(payload, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
