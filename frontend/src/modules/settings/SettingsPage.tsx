// Settings — theme, mode override, data & privacy.
import { Badge, ModeBadge, Panel, Toggle } from "../../components/ui";
import { useApp, useSession } from "../../state/app";

export default function SettingsPage(): JSX.Element {
  const { settings, setSettings, mode, caps, capsError, demo } = useApp();
  const { state, reset } = useSession();

  return (
    <div className="col" style={{ gap: 16 }}>
      <Panel title="appearance" sub="keyboard: space = play/pause in the lab views">
        <div className="row wrap" style={{ gap: 10 }}>
          <button
            className={`btn ${settings.theme === "dark" ? "primary" : ""}`}
            onClick={() => setSettings({ theme: "dark" })}>
            dark (lab default)
          </button>
          <button
            className={`btn ${settings.theme === "light" ? "primary" : ""}`}
            onClick={() => setSettings({ theme: "light" })}>
            light
          </button>
        </div>
      </Panel>

      <Panel title="execution mode" sub="REAL requires a local TEKA-BRAIN; DEMO plays the recorded dataset">
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 10 }}>
            <ModeBadge mode={mode} />
            <span className="muted" style={{ fontSize: 12.5 }}>
              brain {caps?.brain_release ?? "not detected"}
              {caps?.brain_version ? ` (v${caps.brain_version})` : ""}
            </span>
          </div>
          <Toggle
            checked={settings.preferDemo}
            label="force demo mode even when a Brain is connected"
            onChange={(v) => setSettings({ preferDemo: v })}
          />
          {caps && !caps.brain_available && (
            <div className="notice">
              <span className="ic">ⓘ</span>
              <span style={{ fontSize: 12.5 }}>
                To enable REAL mode: clone <code>TEKAweb/TEKA-BRAIN</code> and start the backend with
                <code> TEKA_BRAIN_PATH=/path/to/TEKA-BRAIN</code>. Failed probes:{" "}
                {Object.keys(caps.failures).join(", ") || "none recorded"}.
              </span>
            </div>
          )}
          {capsError && (
            <div className="notice" style={{ borderColor: "rgba(255,93,93,0.4)" }}>
              <span className="ic" style={{ color: "var(--err)" }}>✕</span>
              <span className="mono" style={{ fontSize: 11.5 }}>backend unreachable: {capsError}</span>
            </div>
          )}
        </div>
      </Panel>

      <Panel title="session data" sub="everything stays on this machine">
        <div className="kv" style={{ marginBottom: 12 }}>
          <dt>active session</dt><dd>{state.sessionId ?? "—"}{state.snapshot?.state ? ` (${state.snapshot.state})` : ""}</dd>
          <dt>buffered events</dt><dd>{state.events.length} (client window — the JSONL file keeps the complete record)</dd>
          <dt>durable record</dt><dd>data/sessions/&lt;id&gt;/events.jsonl on the backend host</dd>
          <dt>demo dataset</dt><dd>{demo?.meta ? `${demo.meta.episodes} recorded episodes · brain ${demo.meta.brain_release ?? "?"}` : "not loaded"}</dd>
        </div>
        {caps?.limits && (
          <div className="kv" style={{ marginBottom: 12 }}>
            <dt>server limits</dt>
            <dd className="mono" style={{ fontSize: 11.5 }}>
              sessions ≤ {caps.limits.max_sessions} · event ring ≤ {caps.limits.event_buffer_size} ·
              ws queue ≤ {caps.limits.ws_queue_size} · adapter list cap {caps.limits.session_list_cap} ·
              experiment ≤ {caps.limits.max_experiment_episodes} episodes ({caps.limits.max_concurrent_experiments} concurrent)
            </dd>
          </div>
        )}
        {caps?.session_stats && (
          <div className="kv" style={{ marginBottom: 12 }}>
            <dt>session manager</dt>
            <dd className="mono" style={{ fontSize: 11.5 }}>
              live {String(caps.session_stats.live ?? "—")}/{String(caps.session_stats.max_sessions ?? "—")} ·
              created {String(caps.session_stats.created_total ?? 0)} ·
              rejected {String(caps.session_stats.rejected_total ?? 0)} ·
              closed {String(caps.session_stats.closed_total ?? 0)} ·
              cleanup failures {String(caps.session_stats.close_failed_total ?? 0)}
            </dd>
          </div>
        )}
        <div className="row wrap" style={{ gap: 10 }}>
          <button className="btn" onClick={() => void reset(false)}>full reset (fresh memory)</button>
          <button className="btn" onClick={() => void reset(true)}>reset environment (keep memory)</button>
        </div>
      </Panel>

      <Panel title="privacy" sub="local-first by construction">
        <div className="col" style={{ gap: 8, fontSize: 12.5 }} >
          <p className="muted">✓ no telemetry, no analytics, no third-party requests — the frontend loads nothing from the internet</p>
          <p className="muted">✓ the backend performs no outbound network I/O and binds to loopback by default</p>
          <p className="muted">✓ no user data is ever transmitted anywhere — explicit consent is required for any future external call (the Brain's adapter layer already refuses by default)</p>
          <p className="muted">✓ provenance and timestamps of observed events are preserved verbatim</p>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Badge tone="ok">consent: nothing to consent to — nothing leaves your machine</Badge>
        </div>
      </Panel>
    </div>
  );
}
