"""Demo mode — playback of a recorded REAL Brain run.

The dataset at ``demo/dataset.json`` is produced by ``scripts/generate_demo_dataset.py``,
which drives the actual TEKA-BRAIN through the same CognitiveSession adapter used for
live sessions and records the full event stream. Demo mode therefore contains **real,
recorded cognitive events** — clearly labeled as a recorded demonstration, never
presented as live execution.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict

_DATASET_PATH = Path(__file__).resolve().parent / "demo" / "dataset.json"


@lru_cache(maxsize=1)
def load_demo_dataset() -> Dict[str, Any]:
    if not _DATASET_PATH.exists():
        return {
            "available": False,
            "note": "demo dataset not generated yet — run scripts/generate_demo_dataset.py "
                    "with a TEKA-BRAIN checkout",
            "events": [],
            "meta": {"mode": "demo"},
        }
    data = json.loads(_DATASET_PATH.read_text(encoding="utf-8"))
    data["available"] = True
    data["mode"] = "demo"
    data["disclaimer"] = (
        "recorded demonstration data: a real TEKA-BRAIN run captured earlier, "
        "not live execution"
    )
    return data
