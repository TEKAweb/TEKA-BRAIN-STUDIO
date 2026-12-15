#!/usr/bin/env python3
"""Generate the demo dataset by recording a REAL TEKA-BRAIN run.

This script drives the actual cognitive stack through the Studio adapter and
writes backend/teka_studio/demo/dataset.json with embedded provenance
(brain version, release, seeds, recorded timestamp). The demo dataset is a
recorded real execution — never fabricated data.

Usage:
    python scripts/generate_demo_dataset.py [--episodes 80] [--seed 20260314]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "backend"))

from teka_studio.brain_loader import load_brain  # noqa: E402
from teka_studio.config import StudioSettings  # noqa: E402
from teka_studio.schemas import SessionConfig  # noqa: E402
from teka_studio.session import CognitiveSession  # noqa: E402


def _collect_memory_final(sess: CognitiveSession) -> dict:
    """Runs on the session thread — reads the store and memory subsystems."""
    return {
        "counts": sess._memory_counts(),
        "semantic_facts_sample": sess.store.get_facts(limit=12),
        "episodic_sample": [
            {
                "id": e.id, "tag": e.tag, "payload": e.payload,
                "state_key": e.state_key, "action": e.action,
                "reward": e.reward, "importance": e.importance,
                "confidence": e.confidence, "origin": e.origin,
                "source": e.source, "validation_status": e.validation_status,
                "temporal_state": e.temporal_state, "occurrences": e.occurrences,
                "created_at": e.created_at,
            }
            for e in sess.episodic.recent(limit=10)],
        "routines": [r.to_dict() for r in sess.registry.all()],
        "association_sample": sess.store.get_all_associations(limit=30),
        "consolidation_history": sess.store.get_consolidation_history(limit=10),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episodes", type=int, default=80)
    ap.add_argument("--seed", type=int, default=20260314)
    ap.add_argument("--layout", default="classic")
    ap.add_argument("--keep-early", type=int, default=1,
                    help="how many early episodes to keep in full detail")
    args = ap.parse_args()

    settings = StudioSettings(data_dir=Path("/tmp/teka-studio-demo-gen"))
    brain = load_brain("")
    if not brain.available:
        print("ERROR: teka_brain unavailable:", brain.failures)
        return 1
    print(f"brain {brain.version} ({brain.release}) from {brain.source_path}")

    cfg = SessionConfig(wall_layout=args.layout, seed=args.seed)
    sess = CognitiveSession(cfg, brain, settings, persist=False)
    # big ring buffer so we can keep everything for filtering
    sess.recorder._buf = __import__("collections").deque(maxlen=500000)

    t0 = time.time()
    # drive via the public API (all Brain access stays on the session thread)
    sess.run_trials(args.episodes)
    print(f"ran {args.episodes} episodes in {time.time()-t0:.1f}s")
    for s in sess.call(lambda: list(sess._episode_summaries)):
        print(f"episode {s['episode']:3d}  return={s['return']:+8.4f}  "
              f"steps={s['steps']:3d}  success={s['success']}")

    # ---- assemble dataset from recorded events (read-only, session thread) ----
    events = list(sess.recorder._buf)
    episode_summaries = sess.call(lambda: list(sess._episode_summaries))
    decision_counts = sess.call(lambda: dict(sess.decision.counts) if sess.decision else {})
    stage_stats_final = sess.call(lambda: sess.loop.stage_stats.to_dict())
    memory_final = sess.call(_collect_memory_final, sess)
    ep_ids = [s["episode"] for s in episode_summaries]
    keep = set(ep_ids[:args.keep_early]) | set(ep_ids[-2:])
    kept = [e for e in events
            if e["kind"] in ("session.created", "episode.started", "episode.finished",
                             "stream.synced", "brain.event")
            or ("episode" in e and e["episode"] in keep
                and e["kind"] in ("cognitive.step", "stage"))]
    # brain.event rows are already tagged with episode when available; keep all
    step_decision_counts: dict = {}
    for e in events:
        if e["kind"] == "cognitive.step":
            src = (e["data"].get("decision") or {}).get("source")
            if src:
                step_decision_counts[src] = step_decision_counts.get(src, 0) + 1

    dataset = {
        "meta": {
            "mode": "demo",
            "generated_by": "scripts/generate_demo_dataset.py (recorded real run)",
            "generated_at": time.time(),
            "brain_version": brain.version,
            "brain_release": brain.release,
            # No absolute build-machine paths in committed artifacts (audit fix):
            # the version/release pair is the reproducibility-relevant provenance.
            "brain_source": "external TEKAweb/TEKA-BRAIN checkout",
            "contract_version": "0.1.0",
            "config": cfg.model_dump(),
            "agent": sess.agent.name,
            "episodes": args.episodes,
            "wall_layout": cfg.wall_layout,
            "optimal_path_length": sess.env.optimal_path_length(),
            "disclaimer": "recorded demonstration data: a real TEKA-BRAIN execution "
                          "captured earlier — not live execution",
        },
        "episode_summaries": episode_summaries,
        "decision_source_counts": step_decision_counts or decision_counts,
        "stage_stats_final": stage_stats_final,
        "memory_final": memory_final,
        "events": kept,
    }

    out = REPO / "backend" / "teka_studio" / "demo" / "dataset.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dataset, ensure_ascii=False), encoding="utf-8")
    size_mb = out.stat().st_size / 1e6
    print(f"wrote {out} ({size_mb:.2f} MB, {len(kept)} events kept of {len(events)})")
    sess.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
