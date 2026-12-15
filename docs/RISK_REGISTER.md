# Risk Register

| # | Risk | Likelihood | Impact | Mitigation (implemented) |
| --- | --- | --- | --- | --- |
| R1 | **Brain API drift** — `teka_brain` evolves and breaks adapter assumptions | Medium | High | Capability probe at import (`brain_loader`) with per-component results; missing capability → explicit degradation to demo mode with the failed probe named; Brain version surfaced in UI + every session snapshot |
| R2 | **Presenting simulated data as real** | Low | Critical (credibility) | Two-origin event contract (`origin: brain/adapter`); derived fields flagged (`derived`, `origin_note`); demo dataset carries embedded provenance (brain version, seeds, recorded timestamp) and is labeled in every view; mode badge always visible |
| R3 | **Unbounded memory growth** (long sessions, WS floods) | Medium | Medium | Bounded ring buffers; JSONL is the durable store; WS slow clients get bounded queues (silent drop + counter + REST `since_seq` re-sync — no truncation notice in v0.1); API `limit` caps everywhere; session files are the only unbounded artifact and are user-deletable |
| R4 | **Fabricated-looking metrics in Experiment Lab** | Medium | High | Metrics are computed only from runs actually executed by the user/backend (real `EpisodeRecord`s, Wilson CI from the Brain's own `metrics.py`); no pre-baked benchmark numbers ship in the UI |
| R5 | **Cross-machine non-reproducibility** | High (documented by Brain E12) | Medium | Studio states same-runtime determinism only; replay = recorded event stream by default, re-simulation labeled as such; environment fingerprint included in experiment exports |
| R6 | **Users over-trust "confidence"** | Medium | Medium | Confidence shown with its real, per-store definition (episodic float, semantic Wilson/beta lower bound, routine Wilson×support) and never mixed; associations have *activation energy*, labeled as such |
| R7 | **Security** — local server abuse | Low | Medium | Bind localhost by default; strict Pydantic validation; server-generated ids; no client-supplied paths; CORS disabled except dev; no outbound network I/O |
| R8 | **Frontend complexity outruns honesty** (fake-looking animations) | Medium | Medium | Design rule: every animation maps to a real event (stage pulse = a `stage` envelope); no decorative data; "unavailable" is a first-class visual state |
| R9 | **Long runs block the backend** (synchronous experiments) | Medium | Low | Strict run caps (arms×seeds×episodes) with clear errors; queue/streaming runner is roadmap item #1 |
| R10 | **Token/credential hygiene during release** | — | Critical | No credentials, tokens, or secrets in the repository (CI greps); the release push uses a user-supplied credential out-of-band, never committed |
| R11 | **Routine-step decisions invisible** (Brain records no trace for them) | Certain | Low | Adapter derives `plan_routine` attribution from observed context, marks `derived: true` + `origin_note`, UI labels it "derived by adapter" |
| R12 | **License/attribution** | Low | Low | Studio is MIT like the Brain; the Brain remains a separate project; docs credit TEKAweb/TEKA-BRAIN and state the adapter targets 0.4.1 |
