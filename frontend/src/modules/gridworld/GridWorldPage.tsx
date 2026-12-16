// GridWorld Lab — a real TEKA-BRAIN agent operating in the real environment.
// Every render input comes from the live event stream (real mode) or the
// recorded demo dataset; nothing is drawn that the Brain did not report.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Badge, Bar, Empty, JsonView, KvList, ModeBadge, Panel, Sparkline, Stat, fmt, srcTone } from "../../components/ui";
import { useApp, useSession } from "../../state/app";
import type { CognitiveStepData, Envelope, EpisodeSummary, SessionConfig } from "../../types";

const WALL_LAYOUTS: Array<{ id: string; label: string }> = [
  { id: "classic", label: "classic" },
  { id: "shifted", label: "shifted" },
  { id: "goalflip", label: "goalflip" },
  { id: "mirror", label: "mirror" },
  { id: "open", label: "open" },
  { id: "labyrinth", label: "labyrinth" },
];

const ACTION_NAMES: Record<number, string> = { 0: "up", 1: "down", 2: "left", 3: "right" };

function GridCanvas({ env, trail, lastAction, cell = 34 }: {
  env: { rows: number; cols: number; walls: Array<[number, number]>; start: [number, number]; goal: [number, number]; pos: [number, number] };
  trail: Array<[number, number]>;
  lastAction: number | null;
  cell?: number;
}): JSX.Element {
  const wallSet = useMemo(() => new Set(env.walls.map(([r, c]) => `${r},${c}`)), [env.walls]);
  const w = env.cols * cell;
  const h = env.rows * cell;
  const trailPath = trail.map(([r, c]) => `${c * cell + cell / 2},${r * cell + cell / 2}`).join(" ");
  const [ar, ac] = env.pos;
  const cx = ac * cell + cell / 2;
  const cy = ar * cell + cell / 2;
  const arrow = { 0: "↑", 1: "↓", 2: "←", 3: "→" }[lastAction ?? -1] ?? "";

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      style={{ width: "100%", maxWidth: env.cols * 44, height: "auto", display: "block" }}
      role="img"
      aria-label={`GridWorld ${env.rows}x${env.cols}, agent at (${ar},${ac})`}
    >
      {/* cells */}
      {Array.from({ length: env.rows }).map((_, r) =>
        Array.from({ length: env.cols }).map((__, c) => {
          const isWall = wallSet.has(`${r},${c}`);
          return (
            <rect key={`${r}-${c}`}
              x={c * cell} y={r * cell} width={cell} height={cell}
              fill={isWall ? "var(--bg-3)" : "var(--bg-inset)"}
              stroke="var(--line-1)" strokeWidth={1} />
          );
        }),
      )}
      {/* goal */}
      <rect x={env.goal[1] * cell + 3} y={env.goal[0] * cell + 3} width={cell - 6} height={cell - 6}
        fill="none" stroke="var(--amber)" strokeWidth={2} rx={5} />
      <circle cx={env.goal[1] * cell + cell / 2} cy={env.goal[0] * cell + cell / 2} r={cell * 0.14} fill="var(--amber)" opacity={0.9} />
      {/* start */}
      <text x={env.start[1] * cell + cell / 2} y={env.start[0] * cell + cell / 2 + 4}
        textAnchor="middle" fontSize={11} fill="var(--tx-3)" fontFamily="var(--font-mono)">S</text>
      {/* trail (observed positions, this episode) */}
      {trail.length > 1 && (
        <polyline points={trailPath} fill="none" stroke="var(--blue)" strokeWidth={2}
          strokeOpacity={0.5} strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray="1 4" />
      )}
      {/* agent */}
      <circle cx={cx} cy={cy} r={cell * 0.26} fill="var(--blue)" opacity={0.28} />
      <circle cx={cx} cy={cy} r={cell * 0.16} fill="var(--blue)" />
      {arrow && (
        <text x={cx} y={cy - cell * 0.34} textAnchor="middle" fontSize={12} fill="var(--tx-1)">{arrow}</text>
      )}
    </svg>
  );
}

export default function GridWorldPage(): JSX.Element {
  const { mode, caps } = useApp();
  const { state, createSession, step, play, pause, runEpisode, runTrials, reset } = useSession();
  const [config, setConfig] = useState<Partial<SessionConfig>>({
    wall_layout: "classic", seed: 20260314, max_steps: 200, slip_prob: 0, agent_type: "q_learning",
  });
  const [tab, setTab] = useState<"observation" | "decision" | "memory" | "episodes">("observation");
  const trailRef = useRef<Array<[number, number]>>([]);

  const steps = useMemo(
    () => state.events.filter((e) => e.kind === "cognitive.step") as Array<Envelope & { data: CognitiveStepData }>,
    [state.events],
  );
  const last = steps.length ? steps[steps.length - 1]! : null;
  const summaries = useMemo(
    () => state.events.filter((e) => e.kind === "episode.finished").map((e) => e.data as unknown as EpisodeSummary),
    [state.events],
  );

  // trail = observed positions since the last episode boundary
  useEffect(() => {
    let lastBoundary = -1;
    for (const ev of state.events) {
      if (ev.kind === "episode.started") lastBoundary = ev.seq ?? -1;
    }
    trailRef.current = steps
      .filter((s) => (s.seq ?? -1) > lastBoundary)
      .map((s) => s.data.env.pos);
  }, [steps, state.events]);

  const env = state.snapshot?.env;
  const trail = trailRef.current;

  const applyConfig = async (): Promise<void> => {
    pause();
    await createSession(config);
    trailRef.current = [];
  };

  const successRate = summaries.length
    ? summaries.filter((s) => s.success).length / summaries.length
    : null;
  const returns = summaries.map((s) => s.return);

  return (
    <div className="col" style={{ gap: 16 }}>
      {mode === "demo" && (
        <div className="notice">
          <span className="ic">◉</span>
          <span>
            <strong>Demo playback.</strong> This is a recorded TEKA-BRAIN run ({caps?.brain_release ?? "recorded dataset"}),
            played back through the same interfaces as live execution. Switch to REAL mode in <Link to="/settings">Settings</Link> when a Brain is connected.
          </span>
        </div>
      )}

      <div className="grid-2" style={{ gridTemplateColumns: "minmax(320px, 1.1fr) 1fr", alignItems: "start" }}>
        {/* ---------------- environment + controls ---------------- */}
        <div className="col" style={{ gap: 16 }}>
          <Panel
            title="environment"
            sub={`layout: ${env?.wall_layout ?? "—"} · optimal path: ${state.snapshot?.optimal_path_length ?? "—"} steps`}
            right={<ModeBadge mode={mode} />}
          >
            {env ? (
              <GridCanvas env={env} trail={trail} lastAction={state.snapshot?.episode.last_action ?? null} />
            ) : (
              <Empty>creating session…</Empty>
            )}
            <div className="row wrap" style={{ marginTop: 12, gap: 8 }}>
              <button className="btn primary" disabled={state.busy} onClick={() => void step(1)}>step ▸</button>
              <button className="btn" disabled={state.busy} onClick={() => void step(10)}>step ×10</button>
              {state.playing
                ? <button className="btn amber" onClick={pause}>pause ⏸</button>
                : <button className="btn" disabled={state.busy} onClick={play}>play ▶</button>}
              <button className="btn" disabled={state.busy} onClick={() => void runEpisode()}>finish episode ⏭</button>
              <button className="btn" disabled={state.busy} onClick={() => void runTrials(10)}>run 10 trials</button>
              <button className="btn small" disabled={state.busy} onClick={() => void reset(true)}>reset env</button>
              <button className="btn small danger" disabled={state.busy} onClick={() => void reset(false)}>full reset</button>
            </div>
            <div className="row wrap" style={{ marginTop: 10, gap: 14, fontSize: 12 }} >
              <span className="muted">episode <b className="mono-val">{state.snapshot?.episode.index ?? 0}</b></span>
              <span className="muted">step <b className="mono-val">{env?.steps ?? 0}</b>/{env?.max_steps}</span>
              <span className="muted">return <b className="mono-val">{fmt(state.snapshot?.episode.total_return)}</b></span>
              <span className="muted">episodes done <b className="mono-val">{state.snapshot?.counters.episodes_done ?? 0}</b></span>
              {successRate !== null && (
                <span className="muted">success <b className="mono-val">{(successRate * 100).toFixed(0)}%</b></span>
              )}
            </div>
          </Panel>

          <Panel title="task configuration" sub="applies a new session — real Brain parameters only">
            <div className="grid-3" style={{ gap: 10 }}>
              <div className="field">
                <label htmlFor="gw-layout">wall layout</label>
                <select id="gw-layout" value={config.wall_layout}
                  onChange={(e) => setConfig({ ...config, wall_layout: e.target.value })}>
                  {WALL_LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
                <span className="hint">
                  {caps?.wall_layouts?.[config.wall_layout ?? "classic"]?.desc?.slice(0, 90) ?? "fixed layouts of the Brain"}
                </span>
              </div>
              <div className="field">
                <label htmlFor="gw-agent">agent</label>
                <select id="gw-agent" value={config.agent_type}
                  onChange={(e) => setConfig({ ...config, agent_type: e.target.value })}>
                  <option value="q_learning">q_learning</option>
                  <option value="q_lambda">q_lambda (Watkins)</option>
                  <option value="random">random (baseline)</option>
                </select>
                <span className="hint">cognitive decision layer needs a Q-policy agent</span>
              </div>
              <div className="field">
                <label htmlFor="gw-seed">seed (reproducible)</label>
                <input id="gw-seed" type="number" value={config.seed}
                  onChange={(e) => setConfig({ ...config, seed: Number(e.target.value) })} />
                <span className="hint">official stream derivation: env:train / agent:q</span>
              </div>
              <div className="field">
                <label htmlFor="gw-slip">slip probability</label>
                <input id="gw-slip" type="number" step="0.05" min="0" max="0.5" value={config.slip_prob}
                  onChange={(e) => setConfig({ ...config, slip_prob: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label htmlFor="gw-step">step reward</label>
                <input id="gw-step" type="number" step="0.01" min="-1" max="0" value={config.step_reward}
                  onChange={(e) => setConfig({ ...config, step_reward: Number(e.target.value) })} />
              </div>
              <div className="field">
                <label htmlFor="gw-max">max steps / episode</label>
                <input id="gw-max" type="number" min="10" max="2000" value={config.max_steps}
                  onChange={(e) => setConfig({ ...config, max_steps: Number(e.target.value) })} />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <button className="btn primary" disabled={state.busy} onClick={() => void applyConfig()}>
                start new session ⟳
              </button>
            </div>
            <p className="faint" style={{ fontSize: 11, marginTop: 10 }}>
              Honest limits: wall layouts and start/goal positions are fixed by the Brain
              (user-drawn obstacles are not yet possible without core changes — see the
              feasibility report). Grid sizes beyond 9×9 clip walls to bounds.
            </p>
          </Panel>
        </div>

        {/* ---------------- inspector ---------------- */}
        <div className="col" style={{ gap: 16 }}>
          <div className="grid-4">
            <Stat k="episodic memories" v={state.snapshot?.memory.episodic_total ?? 0} tone="blue" />
            <Stat k="semantic facts" v={state.snapshot?.memory.semantic_active ?? 0} />
            <Stat k="association edges" v={state.snapshot?.memory.association_edges ?? 0} />
            <Stat k="working memory" v={state.snapshot?.memory.wm_size ?? 0} />
          </div>

          <Panel title="episode performance" sub="real recorded outcomes only — no benchmark claims">
            {returns.length > 1 ? (
              <div className="row wrap" style={{ gap: 18, alignItems: "center" }}>
                <Sparkline values={returns} width={260} height={48} />
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                    <span className="muted" style={{ fontSize: 12 }}>success rate</span>
                    <span className="mono-val">{((successRate ?? 0) * 100).toFixed(1)}%</span>
                  </div>
                  <Bar ratio={successRate ?? 0} />
                  <div className="faint" style={{ fontSize: 10.5, marginTop: 4 }}>
                    over {summaries.length} recorded episodes
                  </div>
                </div>
              </div>
            ) : (
              <Empty>finish at least two episodes to see the learning curve</Empty>
            )}
          </Panel>

          <Panel title="agent inspector" sub="environment vs observation vs decision vs memory">
            <div className="tabs" role="tablist">
              {([["observation", "observation"], ["decision", "last decision"], ["memory", "working memory"], ["episodes", "episode log"]] as const).map(
                ([id, label]) => (
                  <button key={id} role="tab" aria-selected={tab === id}
                    className={`tab ${tab === id ? "active" : ""}`}
                    onClick={() => setTab(id)}>
                    {label}
                  </button>
                ),
              )}
            </div>
            <div style={{ paddingTop: 12 }}>
              {tab === "observation" && (last ? (
                <ObsView data={last.data} />
              ) : <Empty>no step observed yet</Empty>)}
              {tab === "decision" && (last ? (
                <DecisionMini data={last.data} seq={last.seq ?? 0} derived={last.derived === true} />
              ) : <Empty>no decision observed yet</Empty>)}
              {tab === "memory" && (last ? <WmView data={last.data} /> : <Empty>—</Empty>)}
              {tab === "episodes" && <EpisodesView summaries={summaries} />}
            </div>
          </Panel>

          {state.error && (
            <div className="notice" style={{ borderColor: "rgba(255,93,93,0.4)" }}>
              <span className="ic" style={{ color: "var(--err)" }}>✕</span>
              <span className="mono" style={{ fontSize: 11.5 }}>{state.error}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ObsView({ data }: { data: CognitiveStepData }): JSX.Element {
  const p = data.perception;
  const sr = data.step_result;
  return (
    <div className="grid-2" style={{ gap: 12 }}>
      <div>
        <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>perception (agent)</div>
        <KvList pairs={[
          ["state", `${p.state} → (${p.row},${p.col})`],
          ["walls nearby", p.walls_nearby.join(", ") || "none"],
          ["goal delta", `Δr=${p.goal_delta_row}, Δc=${p.goal_delta_col}`],
          ["at goal", String(p.is_goal)],
        ]} />
      </div>
      <div>
        <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 6 }}>environment result</div>
        <KvList pairs={[
          ["reward", fmt(sr.reward)],
          ["next state", sr.obs],
          ["moved", String(sr.moved)],
          ["done / success", `${sr.done} / ${sr.success}`],
          ["context", data.context_name],
        ]} />
      </div>
    </div>
  );
}

function DecisionMini({ data, seq, derived }: { data: CognitiveStepData; seq: number; derived: boolean }): JSX.Element {
  const d = data.decision;
  const plan = data.plan;
  return (
    <div className="col" style={{ gap: 10 }}>
      {d ? (
        <>
          <div className="row wrap" style={{ gap: 8 }}>
            <Badge tone={srcTone(d.source)}>{d.source}</Badge>
            <Badge>{ACTION_NAMES[d.action] ?? d.action}</Badge>
            {derived && <Badge tone="amber" title="The Brain executes routine steps before its decision policy — the adapter derived this attribution">derived</Badge>}
            <span className="faint mono" style={{ fontSize: 10.5 }}>seq {seq}</span>
          </div>
          {plan && (
            <KvList pairs={[
              ["plan strategy", plan.chosen.strategy],
              ["expected success", fmt(plan.chosen.expected_success)],
              ["alternatives", plan.alternatives.map((a) => `${a.strategy} (${fmt(a.expected_success)})`).join(", ") || "none"],
              ["routine selection", data.selection ? `${data.selection.routine_id ?? "—"} · ${data.selection.reason}` : "—"],
            ]} />
          )}
          <details>
            <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>decision details (verbatim)</summary>
            <div style={{ marginTop: 8 }}><JsonView value={d.details} /></div>
          </details>
        </>
      ) : (
        <UnavailableInline />
      )}
    </div>
  );
}

function UnavailableInline(): JSX.Element {
  return (
    <div className="row" style={{ gap: 8, opacity: 0.75 }}>
      <Badge tone="amber">unavailable</Badge>
      <span className="muted" style={{ fontSize: 12.5 }}>the Brain recorded no decision trace for this step</span>
    </div>
  );
}

function WmView({ data }: { data: CognitiveStepData }): JSX.Element {
  return (
    <div className="col" style={{ gap: 8 }}>
      {data.wm_items.length === 0 && <Empty>working memory empty</Empty>}
      {data.wm_items.map((it, i) => (
        <div key={i} className="row spread" style={{ fontSize: 12, borderBottom: "1px solid var(--line-1)", paddingBottom: 6 }}>
          <span className="mono-val">{JSON.stringify(it)}</span>
        </div>
      ))}
      <div className="faint" style={{ fontSize: 10.5 }}>
        in-memory by design — no provenance fields (Brain limitation, shown honestly)
      </div>
      {data.associated.length > 0 && (
        <>
          <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em" }}>
            associative activation
          </div>
          {data.associated.map(([node, energy], i) => (
            <div key={i} className="row" style={{ gap: 10 }}>
              <span className="mono-val" style={{ minWidth: 150 }}>{node}</span>
              <div style={{ flex: 1 }}><Bar ratio={energy} tone="var(--amber)" /></div>
              <span className="mono-val">{fmt(energy)}</span>
            </div>
          ))}
          <div className="faint" style={{ fontSize: 10.5 }}>activation energy (spreading activation) — not confidence</div>
        </>
      )}
    </div>
  );
}

function EpisodesView({ summaries }: { summaries: EpisodeSummary[] }): JSX.Element {
  if (summaries.length === 0) return <Empty>no finished episodes yet</Empty>;
  const shown = summaries.slice(-14).reverse();
  return (
    <div className="tbl-wrap scroll-y" style={{ maxHeight: 260 }}>
      <table className="tbl">
        <thead>
          <tr><th>episode</th><th>result</th><th>steps</th><th className="mono">return</th><th>strategies used</th></tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.episode}>
              <td className="mono">{s.episode}</td>
              <td><Badge tone={s.success ? "ok" : "err"}>{s.success ? "success" : "timeout"}</Badge></td>
              <td className="mono">{s.steps}</td>
              <td className="mono">{fmt(s.return)}</td>
              <td className="muted" style={{ fontSize: 11 }}>{(s.decision?.strategies ?? []).join(", ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
