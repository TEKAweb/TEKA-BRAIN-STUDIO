"""Read-only memory inspection serializers over public MemoryStore getters.

All limits are capped; nothing here mutates Brain state (the only side effect
observed reads can have in the Brain is `access_count` bumps via explicit
`touch()` calls, which the adapter never issues).
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from .brain_loader import BrainHandle
from .config import StudioSettings
from .session import CognitiveSession


def _cap(settings: StudioSettings, limit: Optional[int]) -> int:
    if limit is None or limit <= 0:
        return 50
    return min(int(limit), settings.max_query_limit)


def _exp_to_dict(exp: Any) -> Dict[str, Any]:
    return {
        "id": exp.id, "tag": exp.tag, "created_at": exp.created_at,
        "payload": _safe_json(exp.payload), "payload_hash": exp.payload_hash,
        "state_key": exp.state_key, "action": exp.action,
        "reward": exp.reward, "next_state": exp.next_state,
        "done": exp.done, "importance": exp.importance,
        "confidence": exp.confidence, "temporal_state": exp.temporal_state,
        "origin": exp.origin, "source": exp.source,
        "validation_status": exp.validation_status,
        "evidence": exp.evidence, "access_count": exp.access_count,
        "last_access": exp.last_access, "occurrences": exp.occurrences,
        "archived": bool(exp.archived), "kind": exp.kind,
    }


def _safe_json(payload: str) -> Any:
    import json
    try:
        return json.loads(payload) if payload else None
    except Exception:  # noqa: BLE001 — payload is data, never trusted
        return payload


def episodic(sess: CognitiveSession, *, limit: Optional[int] = None,
             kind: Optional[str] = None, validation_status: Optional[str] = None,
             state_key: Optional[str] = None, include_archived: bool = False,
             order: str = "created_at DESC") -> Dict[str, Any]:
    rows = sess.store.query_experiences(
        limit=_cap(sess.settings, limit), kind=kind,
        validation_status=validation_status, state_key=state_key,
        include_archived=include_archived, order=order)
    return {"records": [_exp_to_dict(r) for r in rows], "count": len(rows),
            "total": sess.store.count_experiences(include_archived=True)}


def partial_cue(sess: CognitiveSession, *, state: Optional[int] = None,
                action: Optional[int] = None, reward_sign: Optional[int] = None,
                done: Optional[bool] = None, next_state: Optional[int] = None,
                context: str = "", limit: Optional[int] = None) -> Dict[str, Any]:
    cues = {k: v for k, v in dict(state=state, action=action, reward_sign=reward_sign,
                                  done=done, next_state=next_state).items() if v is not None}
    if not cues:
        return {"results": [], "note": "at least one cue field is required"}
    hits = sess.episodic.partial_cue_search(
        state=state, action=action, reward_sign=reward_sign, done=done,
        next_state=next_state, context=context, limit=_cap(sess.settings, limit or 10))
    return {"results": [{"experience": _exp_to_dict(e), "match_score": s} for e, s in hits]}


def semantic(sess: CognitiveSession, *, subject: Optional[str] = None,
             predicate: Optional[str] = None, object_: Optional[str] = None,
             include_superseded: bool = False, limit: Optional[int] = None) -> Dict[str, Any]:
    facts = sess.store.get_facts(
        subject=subject, predicate=predicate, object_=object_,
        include_superseded=include_superseded, limit=_cap(sess.settings, limit))
    contradictions = (sess.semantic.detect_contradictions() if sess.semantic else [])
    gaps = (sess.semantic.knowledge_gaps() if sess.semantic else [])
    return {"facts": facts, "count": len(facts),
            "contradictions": contradictions,
            "knowledge_gaps": gaps,
            "stats": sess.semantic.stats() if sess.semantic else None}


def associations(sess: CognitiveSession, *, limit: Optional[int] = None,
                 node_id: Optional[str] = None) -> Dict[str, Any]:
    if node_id:
        edges = sess.store.get_associations_from(node_id, limit=_cap(sess.settings, limit))
    else:
        edges = sess.store.get_all_associations(limit=_cap(sess.settings, limit))
    return {"edges": edges, "count": len(edges)}


def working_memory(sess: CognitiveSession) -> Dict[str, Any]:
    items = sess.working.items()
    return {
        "capacity": sess.working.capacity,
        "items": [{
            "id": it.id, "content": _jsonable(it.content),
            "salience": it.salience, "created_at": it.created_at,
            "last_touched": it.last_touched,
        } for it in items],
        "stats": dict(sess.working.stats),
        "note": "working memory is in-memory by design; contents have no provenance fields",
    }


def routines(sess: CognitiveSession, *, status: Optional[str] = None) -> Dict[str, Any]:
    records = sess.registry.all(status=status)
    return {"routines": [r.to_dict() for r in records], "count": len(records),
            "stats": sess.registry.stats()}


def skills(sess: CognitiveSession) -> Dict[str, Any]:
    """Skill names + latest version (read-only SQL over the public connection).

    The Brain's store exposes no list-skills API; the CLI does the same kind of
    read. Strictly read-only.
    """
    cur = sess.store.conn.execute(
        "SELECT name, MAX(version) AS v FROM skill GROUP BY name ORDER BY name")
    names = [{"name": r["name"], "version": r["v"]} for r in cur.fetchall()]
    out = []
    for entry in names:
        sk = sess.store.load_skill(entry["name"])
        if sk:
            out.append(sk)
    return {"skills": out, "count": len(out)}


def goals(sess: CognitiveSession, *, status: Optional[str] = None) -> Dict[str, Any]:
    rows = sess.store.get_goals(status=status)
    return {"goals": rows, "count": len(rows)}


def consolidation_history(sess: CognitiveSession, *, limit: Optional[int] = None) -> Dict[str, Any]:
    rows = sess.store.get_consolidation_history(limit=_cap(sess.settings, limit))
    return {"history": rows, "count": len(rows)}


def decisions(sess: CognitiveSession, *, limit: Optional[int] = None,
              episode: Optional[int] = None) -> Dict[str, Any]:
    """Decision traces (in-memory policy rows) + aggregated source counts."""
    cap = _cap(sess.settings, limit)
    if sess.decision is None:
        return {"traces": [], "counts": {}, "arbitration_last": None,
                "episode_records": sess._decision_records[-cap:],
                "note": "decision policy not installed for this session (random agent)"}
    traces = sess.decision.traces[-cap:]
    if episode is not None:
        traces = [t for t in traces if t.get("episode") == int(episode)]
    return {
        "traces": traces,
        "counts": dict(sess.decision.counts),
        "arbitration_last": sess.decision.last_arbitration_trace,
        "episode_records": sess._decision_records[-cap:],
    }


def _jsonable(x: Any) -> Any:
    from .session import _jsonable as _j
    return _j(x)


def brain_events(sess: CognitiveSession, *, limit: Optional[int] = None,
                 channel: Optional[str] = None,
                 level: Optional[str] = None) -> Dict[str, Any]:
    rows = sess.store.get_events(limit=_cap(sess.settings, limit),
                                 channel=channel, level=level)
    return {"events": rows, "count": len(rows)}


def metrics(sess: CognitiveSession) -> Dict[str, Any]:
    """Per-session aggregate metrics computed from real recorded summaries.

    Retention transparency (mission 3.3): metrics are computed over the
    RETAINED summaries; `retention` reports lifetime vs retained so a capped
    window is never mistaken for the full history.
    """
    retention = {
        "episode_summaries_retained": len(sess._episode_summaries),
        "episode_summaries_discarded": sess.discarded_episode_summaries,
        "episodes_total": len(sess._episode_summaries) + sess.discarded_episode_summaries,
        "decision_records_retained": len(sess._decision_records),
        "decision_records_discarded": sess.discarded_decision_records,
        "cap": sess._list_cap,
        "note": "episode metrics cover the retained window; discarded counts "
                "are lifetime totals; Brain-owned policy.traces is never "
                "mutated by the Studio",
    }
    event_retention = sess.recorder.stats()
    sums = sess._episode_summaries
    n = len(sums)
    if n == 0:
        return {"episodes": 0, "note": "no finished episodes yet",
                "retention": retention, "event_retention": event_retention}
    successes = [s for s in sums if s["success"]]
    returns = [s["return"] for s in sums]
    steps = [s["steps"] for s in sums]
    mean = lambda xs: sum(xs) / len(xs)  # noqa: E731
    ci = None
    try:
        from teka_brain.learning.rl.metrics import wilson_ci  # type: ignore
        lo, hi = wilson_ci(len(successes), n)
        ci = [round(lo, 4), round(hi, 4)]
    except Exception:  # noqa: BLE001 — metric optional
        ci = None
    return {
        "episodes": n,
        "success_rate": round(len(successes) / n, 4),
        "success_rate_wilson_ci": ci,
        "mean_return": round(mean(returns), 4),
        "mean_steps": round(mean(steps), 2),
        "episode_summaries": sums,
        "stage_stats": _jsonable(sess.loop.stage_stats.to_dict()),
        "decision_counts": dict(sess.decision.counts) if sess.decision else {},
        "memory": sess._memory_counts(),
        "retention": retention,
        "event_retention": event_retention,
    }
