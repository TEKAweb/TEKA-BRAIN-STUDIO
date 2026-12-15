# TEKA-BRAIN Studio — Developer Guide

The in-app **Developer Docs** page renders the same content with live context; this file
is the standalone reference.

## 1. Components

| Piece | Repo path | What it is |
| --- | --- | --- |
| Cognitive engine | [TEKAweb/TEKA-BRAIN](https://github.com/TEKAweb/TEKA-BRAIN) | untouched; offline-first, NumPy-only, SQLite-backed |
| Brain adapter | `backend/teka_studio/` | the only layer importing `teka_brain`; drives `run_step_cycle` step-by-step |
| Studio backend | `backend/teka_studio/app.py` | FastAPI; REST + WebSocket; validated & bounded |
| Studio frontend | `frontend/` | React 18 + strict TS + Vite; hand-rolled SVG visuals |

## 2. Setup

```bash
git clone https://github.com/TEKAweb/TEKA-BRAIN.git brain-src
pip install -e "backend/[dev]"
export TEKA_BRAIN_PATH="$PWD/brain-src"
uvicorn teka_studio.app:app --host 127.0.0.1 --port 8741
cd frontend && npm install && npm run dev
```

Environment variables: `TEKA_BRAIN_PATH`, `TEKA_STUDIO_DATA` (default `data/`),
`TEKA_STUDIO_DIST` (built frontend dir served by the backend), `TEKA_STUDIO_HOST/PORT`,
`TEKA_STUDIO_EVENT_BUFFER` (default 20000), `TEKA_STUDIO_WS_QUEUE` (default 2000),
`TEKA_STUDIO_CORS` (dev origins).

## 3. Library integration (Python)

```python
from pathlib import Path
from teka_studio.brain_loader import load_brain
from teka_studio.config import StudioSettings
from teka_studio.schemas import SessionConfig
from teka_studio.session import CognitiveSession

brain = load_brain("/path/to/TEKA-BRAIN")
assert brain.available, brain.failures

sess = CognitiveSession(SessionConfig(wall_layout="classic", seed=11),
                        brain, StudioSettings(data_dir=Path("./data")))
out = sess.step(5)          # contract events (see docs/EVENT_CONTRACT.md)
print(out["snapshot"]["decision_counts"])
```

The same driver powers the HTTP API — so anything you script locally matches the UI.

## 4. API surface (stable) — see the in-app docs page for examples

Sessions: `POST /api/v1/sessions` · `POST …/step|episode|trials|reset` · `GET …/snapshot`
Inspection: `GET …/memory/{episodic,semantic,associations,working,routines,skills,goals,consolidation}`
 · `GET …/decisions` · `GET …/metrics` · `GET …/events` · `WS …/events/stream`
Experiments: `POST/GET /api/v1/experiments` (+ `?format=csv`)

## 5. Reproducing the demo dataset

```bash
python scripts/generate_demo_dataset.py --episodes 80 --seed 20260314
```

Records a **real** seeded run into `backend/teka_studio/demo/dataset.json`
with embedded provenance. Committed datasets are the only demo data the UI shows.

## 6. Troubleshooting

- `mode: demo` unexpectedly → check `/api/v1/system/capabilities` `failures`; the first
  failed probe names the missing Brain piece.
- Editable-install issues → run uvicorn from `backend/` (module on `sys.path`).
- Numeric differences across machines → expected (OpenBLAS dispatch); compare with the
  Brain's documented tolerance policy, not bitwise.
