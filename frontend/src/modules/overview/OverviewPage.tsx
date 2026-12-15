// Overview — understand the project in one minute.
import { Link } from "react-router-dom";
import { Badge, ModeBadge, Panel, Stat } from "../../components/ui";
import { useApp, useSession } from "../../state/app";

const FEATURES = [
  {
    ico: "◉", title: "Live Cognition",
    body: "Watch the real 14-stage cognitive loop execute — perceive, remember, associate, plan, act, learn — with per-stage timing from measured durations, not animations.",
    to: "/live",
  },
  {
    ico: "▦", title: "GridWorld Lab",
    body: "Run a real TEKA-BRAIN agent in the real environment. Step, play, run trials, finish episodes. Environment state, agent observation, working memory and decisions shown side by side.",
    to: "/gridworld",
  },
  {
    ico: "☰", title: "Memory Explorer",
    body: "Episodic records with provenance and validation status, semantic facts with contradiction history, Hebbian associations, working memory — all as the Brain actually stores them.",
    to: "/memory",
  },
  {
    ico: "⚖", title: "Decision Inspector",
    body: "The full recorded anatomy of each decision: context, options, evidence, trust tiers, scores, conflicts, abstentions, the selected action and the rejected alternatives.",
    to: "/decisions",
  },
  {
    ico: "⏱", title: "Event Timeline",
    body: "Every observable behavior is a typed event (contract v0.1). Filter, search, export JSON/CSV, and compare the current buffer against the demo session — driven by actual events, never by a script.",
    to: "/timeline",
  },
  {
    ico: "⌬", title: "Experiment Lab",
    body: "Reproducible multi-arm experiments with per-mechanism ablation toggles and official seed streams. Metrics come with Wilson confidence intervals computed from your own runs.",
    to: "/experiments",
  },
];

export default function OverviewPage(): JSX.Element {
  const { mode, caps, capsError } = useApp();
  const { state } = useSession();

  return (
    <div className="col" style={{ gap: 18 }}>
      <section className="hero-glow">
        <div className="row wrap" style={{ gap: 12, marginBottom: 10 }}>
          <ModeBadge mode={mode} />
          <Badge tone="blue">offline-first</Badge>
          <Badge tone="violet">no LLM required</Badge>
          <Badge tone="amber">no GPU</Badge>
          {caps?.brain_version && <Badge>teka_brain {caps.brain_version}</Badge>}
        </div>
        <h1 style={{ fontSize: "clamp(1.6rem, 4.4vw, 2.6rem)", letterSpacing: "-0.02em", lineHeight: 1.15 }}>
          This is not an AI pretending to think.
        </h1>
        <p style={{ fontSize: "clamp(1rem, 2.2vw, 1.15rem)", color: "var(--tx-2)", marginTop: 10, maxWidth: 820 }}>
          It is a cognitive architecture whose internal mechanisms can be
          <strong style={{ color: "var(--tx-1)" }}> inspected, tested, and questioned</strong>.
          TEKA-BRAIN Studio connects to a real TEKA-BRAIN — a Q(λ)-learning core wrapped in a
          14-stage cognitive loop with four memory systems, an arbitration engine, and
          metacognition — and makes every observable event inspectable.
        </p>
        <div className="row wrap" style={{ gap: 10, marginTop: 18 }}>
          <Link to="/gridworld" className="btn primary">start a GridWorld experiment ▸</Link>
          <Link to="/live" className="btn">watch live cognition ◉</Link>
          <Link to="/docs" className="btn">integrate your app ⌘</Link>
        </div>
        {capsError && (
          <p className="faint" style={{ fontSize: 11.5, marginTop: 12 }}>
            backend unreachable ({capsError}) — you are seeing the demo dataset
          </p>
        )}
        {caps && !caps.brain_available && (
          <p className="faint" style={{ fontSize: 11.5, marginTop: 12 }}>
            no TEKA-BRAIN detected ({Object.keys(caps.failures).length} failed probe(s)) —
            running in demo mode with a recorded real run. Set <code>TEKA_BRAIN_PATH</code> to enable REAL mode.
          </p>
        )}
      </section>

      <div className="grid-3">
        {FEATURES.map((f) => (
          <Link key={f.title} to={f.to} style={{ color: "inherit", textDecoration: "none" }}>
            <div className="panel" style={{ height: "100%", transition: "border-color .15s" }}>
              <div style={{ padding: 16 }}>
                <div className="row" style={{ gap: 10, marginBottom: 8 }}>
                  <span style={{ fontSize: 18, color: "var(--blue)" }} aria-hidden="true">{f.ico}</span>
                  <h3 style={{ fontSize: 14.5 }}>{f.title}</h3>
                </div>
                <p className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>{f.body}</p>
              </div>
            </div>
          </Link>
        ))}
      </div>

      <div className="grid-2" style={{ alignItems: "start" }}>
        <Panel title="two modes, always labeled" sub="the distinction is mandatory — and enforced in every view">
          <div className="col" style={{ gap: 12 }}>
            <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
              <Badge tone="ok" pulse>REAL</Badge>
              <p className="muted" style={{ fontSize: 12.5 }}>
                Connected to an actual TEKA-BRAIN instance. Displays actual events and state,
                reports connection and capability status, and never invents unavailable information.
              </p>
            </div>
            <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
              <Badge tone="amber">DEMO</Badge>
              <p className="muted" style={{ fontSize: 12.5 }}>
                A deterministic, clearly labeled demonstration dataset — recorded from a genuine
                seeded Brain run through this same adapter. Explore everything without installing
                the Brain; it is never presented as live execution.
              </p>
            </div>
            <p className="faint" style={{ fontSize: 11 }}>
              Every visualization indicates its data source. Observed events carry
              <code> origin: brain</code>; adapter-derived attributions are flagged
              <code> derived</code>.
            </p>
          </div>
        </Panel>

        <Panel title="system status" sub="honest capability report from the backend probe">
          <div className="grid-2" style={{ gap: 10 }}>
            <Stat k="mode" v={mode === "real" ? "REAL" : "DEMO"} tone={mode === "real" ? "blue" : "amber"} />
            <Stat k="brain" v={caps?.brain_release ?? "not connected"} s={caps?.brain_version ?? undefined} />
            <Stat k="event contract" v={caps?.contract_version ?? "v0.1"} s="experimental" />
            <Stat k="buffered events" v={state.events.length} s="bounded ring buffer" />
          </div>
          {caps && (
            <details style={{ marginTop: 10 }}>
              <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>
                capability probes ({Object.values(caps.probes).filter(Boolean).length}/{Object.keys(caps.probes).length} ok)
              </summary>
              <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                {Object.entries(caps.probes).map(([k, ok]) => (
                  <Badge key={k} tone={ok ? "ok" : "err"}>{k}</Badge>
                ))}
              </div>
            </details>
          )}
        </Panel>
      </div>

      <Panel title="what this studio will never do" sub="scientific honesty is a feature, not a disclaimer">
        <div className="grid-2" style={{ gap: 8, fontSize: 12.5 }}>
          <p className="muted">✕ fabricate neural activity, arbitrary percentages or fake confidence</p>
          <p className="muted">✕ substitute a conventional pathfinding algorithm and call it cognition</p>
          <p className="muted">✕ claim learning without a reproducible baseline attached</p>
          <p className="muted">✕ invent explanations after the fact — missing data shows as “unavailable”</p>
          <p className="muted">✓ show real events, real provenance, real timestamps</p>
          <p className="muted">✓ let the system say “I don't have enough evidence to determine this”</p>
        </div>
      </Panel>
    </div>
  );
}
