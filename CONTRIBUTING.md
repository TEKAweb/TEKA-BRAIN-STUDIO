# Contributing to TEKA-BRAIN Studio

First: read [docs/INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md). It states the
project's prime directive — **the Studio adapts to the Brain, never the reverse.**

## Ground rules

1. **Never modify `teka_brain` core files.** The adapter imports public APIs only.
   If something is impossible without a core change (see the roadmap's
   "proposed core-side collaboration points"), document it and propose it upstream —
   do not patch silently.
2. **Never fabricate data.** Every number, event, and visualization must trace to a
   recorded event (`origin: brain | adapter`). Missing information renders as
   "unavailable". If your feature is tempted to invent a value — stop.
3. **Label the modes.** Anything in demo mode must be unmistakably labeled as recorded
   demonstration data.
4. **Honest claims only.** "Learned" requires an attached, reproducible measurement.

## Development workflow

```bash
# backend
pip install -e "backend/[dev]"
export TEKA_BRAIN_PATH=/path/to/TEKAweb/TEKA-BRAIN   # enables REAL-mode tests
python -m pytest backend/tests -q

# frontend
cd frontend && npm install && npm run build          # strict TS + vite
```

## Pull requests

- Backend changes: include tests. Tests must pass **with and without** a Brain
  (both paths run in CI).
- Frontend changes: `npm run build` must pass (strict TypeScript is the linter).
- New event kinds or API surface: update [docs/EVENT_CONTRACT.md](docs/EVENT_CONTRACT.md)
  and bump its version — the contract is experimental and versioned.
- Update [docs/ROADMAP.md](docs/ROADMAP.md) status honestly; a phase is done when its
  *data path* is real, not merely its UI.

## Security

No secrets, tokens, or credentials in the repository — CI greps for common token
formats. The backend performs no outbound network I/O; keep it that way.
