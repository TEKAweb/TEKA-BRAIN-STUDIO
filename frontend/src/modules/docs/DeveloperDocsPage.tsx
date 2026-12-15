// Developer Documentation — quick start, architecture, integration contract.
// This page documents the *actual* implemented contract (backend routes +
// event contract v0.1), clearly separating what is stable from what is
// experimental.
import { useState } from "react";
import { Badge, Panel, Tabs } from "../../components/ui";
import { useApp } from "../../state/app";

function Code({ children }: { children: string }): JSX.Element {
  return (
    <pre className="json-box" style={{ maxHeight: 420 }}>{children}</pre>
  );
}

const QUICKSTART = `# 1 — get the Brain (the cognitive engine, separate project)
git clone https://github.com/TEKAweb/TEKA-BRAIN.git brain-src
#    (runtime deps: NumPy only; no GPU, no network)

# 2 — run the Studio backend (from the Studio repo)
pip install -e "backend/[dev]"
export TEKA_BRAIN_PATH=/path/to/brain-src      # optional if ./brain-src exists
uvicorn teka_studio.app:app --host 127.0.0.1 --port 8741

# 3 — run the Studio frontend
cd frontend && npm install && npm run dev      # http://localhost:5173

# verify REAL mode:  GET http://127.0.0.1:8741/api/v1/system/capabilities
#                    → {"mode": "real", "brain_available": true, ...}`;

const PYTHON_EXAMPLE = `"""Drive a real cognitive session from Python (no Studio UI needed)."""
import sys
sys.path.insert(0, "/path/to/TEKA-BRAIN")       # the Brain
sys.path.insert(0, "/path/to/TEKA-BRAIN-STUDIO/backend")

from teka_studio.brain_loader import load_brain
from teka_studio.config import StudioSettings
from teka_studio.schemas import SessionConfig
from teka_studio.session import CognitiveSession
from pathlib import Path

brain = load_brain("/path/to/TEKA-BRAIN")
assert brain.available, brain.failures

cfg = SessionConfig(wall_layout="classic", seed=20260314)
sess = CognitiveSession(cfg, brain, StudioSettings(data_dir=Path("./data")))

out = sess.step(5)                      # five 14-stage cognitive cycles
for ev in out["events"]:
    d = ev["data"]
    print(ev["seq"], d["decision"]["source"], "reward", d["step_result"]["reward"])

snap = sess.snapshot()
print("memory:", snap["memory"])
print("decision sources:", snap["decision_counts"])

# every event is also persisted to data/sessions/<id>/events.jsonl
# (inspectable in the Studio Event Timeline — replay UI is proposed, not in v0.1)`;

const HTTP_EXAMPLE = `# create a session with real Brain knobs
curl -s localhost:8741/api/v1/sessions -X POST \\
  -H 'content-type: application/json' \\
  -d '{"wall_layout":"labyrinth","seed":11,"slip_prob":0.0}' | jq .session_id

# run 3 cognitive steps
curl -s localhost:8741/api/v1/sessions/$SID/step -X POST \\
  -H 'content-type: application/json' -d '{"steps":3}' | jq '.events[-1].data.decision'

# inspect memory / decisions / metrics
curl -s localhost:8741/api/v1/sessions/$SID/memory/semantic | jq '.facts[0]'
curl -s localhost:8741/api/v1/sessions/$SID/decisions    | jq '.counts'
curl -s localhost:8741/api/v1/sessions/$SID/metrics      | jq '.success_rate'

# live event stream (WebSocket)
websocat 'ws://localhost:8741/api/v1/sessions/$SID/events/stream?since_seq=0'`;

const CONTRACT = `Envelope (docs/EVENT_CONTRACT.md — EXPERIMENTAL, proposed by the Studio):

{
  "seq": 1042,                       // per-session monotonic id (resume via ?since_seq=)
  "contract_version": "0.1.0",
  "session_id": "s-…",
  "ts": 1765812345.123,              // wall clock — presentational only
  "origin": "brain" | "adapter",     // brain = native event_log row (verbatim)
                                     // adapter = assembled from public API observations
  "kind": "cognitive.step",
  "episode": 0, "step": 3,           // the Brain's own coordinates
  "derived": false,                  // true = adapter-derived attribution
  "data": { … }
}

kinds: session.created · episode.started · stage · cognitive.step · brain.event
       episode.finished · session.reset · trial.summary

cognitive.step data highlights: state, perception, wm_items, associated, selection,
knowledge, plan, decision{source,action,excluded,details}, arbitration (full trace
when the engine ran), stage_timings, step_result, env, memory_after.

Honesty rules: nothing is synthesized; missing info is null + the UI renders
"unavailable"; routine-step attributions are flagged derived=true with an
origin_note ("derived-routine-step").`;

const STABILITY = `Stability ladder (do not publish anything above its rung):

STABLE (Studio tests cover it)
  - REST endpoints under /api/v1 (validated, bounded)
  - session lifecycle: create / step / episode / trials / reset / delete
  - memory inspection endpoints (read-only)
  - experiment runner JSON/CSV schema

EXPERIMENTAL (may change with the Brain)
  - Event contract v0.1 (the Brain has no native push events yet — the Studio
    proposes this contract; it is implemented entirely on public APIs)
  - WebSocket stream shape (stream.synced / stream.ping control frames)

NOT YET POSSIBLE (needs Brain-core changes, tracked in the roadmap)
  - custom wall layouts / start / goal
  - retrieval-cue audit ("who queried me")
  - native push subscriptions from inside teka_brain`;

const TROUBLE = `Troubleshooting:

1) /system/capabilities says mode:"demo"
   → teka_brain was not found. Set TEKA_BRAIN_PATH to a checkout of
     TEKAweb/TEKA-BRAIN (or pip install -e that repo). The failed probes are
     listed in "failures" — fix the first one.

2) 422 on POST /sessions
   → config out of bounds (see backend/teka_studio/schemas.py). The error
     detail names the offending field. extra fields are rejected (forbid).

3) WebSocket closes immediately
   → the session id must exist; the stream starts with a "stream.synced"
     control frame. Re-sync with ?since_seq=<last seen seq>.

4) numbers differ on another machine
   → expected: cross-runtime bitwise reproducibility is NOT guaranteed
     (OpenBLAS dispatch — the Brain's E12 forensics document this). Compare
     per-seed results with the documented tolerance policy instead.

5) demo dataset missing
   → run  python scripts/generate_demo_dataset.py  with a Brain available
     (it records a REAL run and embeds provenance).`;

const SECTIONS = [
  { id: "quickstart", label: "Quick Start", node: <Code>{QUICKSTART}</Code> },
  { id: "python", label: "Python integration", node: <Code>{PYTHON_EXAMPLE}</Code> },
  { id: "http", label: "HTTP & WebSocket", node: <Code>{HTTP_EXAMPLE}</Code> },
  { id: "contract", label: "Event contract", node: <Code>{CONTRACT}</Code> },
  { id: "stability", label: "Stability ladder", node: <Code>{STABILITY}</Code> },
  { id: "trouble", label: "Troubleshooting", node: <Code>{TROUBLE}</Code> },
];

export default function DeveloperDocsPage(): JSX.Element {
  const { caps } = useApp();
  const [tab, setTab] = useState("quickstart");
  const active = SECTIONS.find((s) => s.id === tab) ?? SECTIONS[0]!;

  return (
    <div className="col" style={{ gap: 16 }}>
      <Panel
        title="developer documentation"
        sub="connect a compatible application to TEKA-BRAIN and inspect its actual cognitive events"
        right={caps?.brain_version ? <Badge tone="ok">probes ok · brain {caps.brain_version}</Badge> : <Badge tone="amber">brain not connected</Badge>}
      >
        <Tabs active={tab} onChange={setTab} tabs={SECTIONS.map((s) => ({ id: s.id, label: s.label }))} />
        <div style={{ paddingTop: 12 }}>{active.node}</div>
      </Panel>

      <div className="grid-2">
        <Panel title="integration contract in one line" sub="for library consumers">
          <Code>{`Construct CognitiveSession(config, brain, settings) —
then drive it:

  sess.step(n)      # n real 14-stage cognitive cycles → contract events
  sess.run_episode()
  sess.run_trials(n)
  sess.snapshot()   # env, memory, decision counts, stage stats

The adapter reads public teka_brain APIs only; it never mutates
Brain internals and never patches core code.`}</Code>
        </Panel>
        <Panel title="where to go deeper" sub="the repo's docs folder carries the full reports">
          <div className="col" style={{ gap: 8, fontSize: 13 }}>
            <a href="https://github.com/zxcog/TEKA-BRAIN-STUDIO/blob/main/docs/EVENT_CONTRACT.md" target="_blank" rel="noreferrer">docs/EVENT_CONTRACT.md — the full proposal, labeled experimental</a>
            <a href="https://github.com/zxcog/TEKA-BRAIN-STUDIO/blob/main/docs/INTEGRATION_REPORT.md" target="_blank" rel="noreferrer">docs/INTEGRATION_REPORT.md — what the Brain really exposes</a>
            <a href="https://github.com/zxcog/TEKA-BRAIN-STUDIO/blob/main/docs/GRIDWORLD_FEASIBILITY.md" target="_blank" rel="noreferrer">docs/GRIDWORLD_FEASIBILITY.md — what is possible and what is not</a>
            <a href="https://github.com/TEKAweb/TEKA-BRAIN" target="_blank" rel="noreferrer">TEKAweb/TEKA-BRAIN — the cognitive engine itself</a>
          </div>
        </Panel>
      </div>
    </div>
  );
}
