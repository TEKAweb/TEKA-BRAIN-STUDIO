// Experiment Lab — reproducible multi-arm experiments on the real Brain.
// All numbers are computed from runs executed in the connected backend;
// nothing here is a pre-baked benchmark.
import { useEffect, useMemo, useState } from "react";
import { Badge, Empty, JsonView, Panel, Sparkline, Tabs, Toggle, fmt } from "../../components/ui";
import { api } from "../../api/client";
import { useApp } from "../../state/app";
import type { ExperimentResult } from "../../types";

interface ArmDraft {
  label: string;
  wm_guard: boolean;
  plan_execution: boolean;
  assoc_prior: boolean;
  fact_guidance: boolean;
  meta_steering: boolean;
  arbitration_enabled: boolean;
  associations_enabled: boolean;
  semantic_enabled: boolean;
  routines_enabled: boolean;
  planner_enabled: boolean;
  consolidation_enabled: boolean;
  agent_type: string;
}

const newArm = (label: string): ArmDraft => ({
  label,
  wm_guard: true, plan_execution: true, assoc_prior: true, fact_guidance: true,
  meta_steering: true, arbitration_enabled: true, associations_enabled: true,
  semantic_enabled: true, routines_enabled: true, planner_enabled: true,
  consolidation_enabled: true, agent_type: "q_learning",
});

export default function ExperimentLabPage(): JSX.Element {
  const { mode } = useApp();
  const [arms, setArms] = useState<ArmDraft[]>([newArm("cognitive"), { ...newArm("no wm_guard"), wm_guard: false }]);
  const [layout, setLayout] = useState("classic");
  const [agent, setAgent] = useState("q_learning");
  const [seeds, setSeeds] = useState("11, 23");
  const [episodes, setEpisodes] = useState(40);
  const [name, setName] = useState("mechanism ablation");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ExperimentResult | null>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState("summary");

  const refreshHistory = useMemo(() => async (): Promise<void> => {
    try {
      const r = await api.listExperiments();
      setHistory(r.experiments);
    } catch { /* listing optional */ }
  }, []);

  useEffect(() => { void refreshHistory(); }, [refreshHistory]);

  const totalEpisodes = arms.length * seeds.split(",").filter((s) => s.trim()).length * episodes;

  const run = async (): Promise<void> => {
    setRunning(true);
    setError(null);
    try {
      const payload = {
        name,
        question: "configured in the Studio UI — compare arms under matched seeds",
        base: { wall_layout: layout, seed: 20260314 },
        arms: arms.map((a) => ({ ...a, agent_type: agent })),
        seeds: seeds.split(",").map((s) => Number(s.trim())).filter((s) => !Number.isNaN(s) && s >= 0),
        episodes,
        eval_episodes: 20,
      };
      const r = await api.runExperiment(payload);
      setResult(r);
      setTab("summary");
      void refreshHistory();
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="col" style={{ gap: 16 }}>
      {mode === "demo" && (
        <div className="notice">
          <span className="ic">⌬</span>
          <span>Experiments execute on the connected backend and require REAL mode (a local Brain).
            In demo mode you can still browse past results stored by the backend.</span>
        </div>
      )}

      <div className="grid-2" style={{ alignItems: "start", gridTemplateColumns: "minmax(340px,1fr) 1.4fr" }}>
        <Panel title="design" sub="arms × seeds × episodes — every arm runs on a fresh Brain stack">
          <div className="field">
            <label htmlFor="exp-name">name</label>
            <input id="exp-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid-3" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label htmlFor="exp-layout">layout</label>
              <select id="exp-layout" value={layout} onChange={(e) => setLayout(e.target.value)}>
                {["classic", "shifted", "goalflip", "mirror", "open", "labyrinth"].map((l) =>
                  <option key={l}>{l}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="exp-agent">agent</label>
              <select id="exp-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
                <option value="q_learning">q_learning</option>
                <option value="q_lambda">q_lambda</option>
                <option value="random">random</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="exp-eps">episodes / run</label>
              <input id="exp-eps" type="number" min={5} max={200} value={episodes}
                onChange={(e) => setEpisodes(Number(e.target.value))} />
            </div>
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="exp-seeds">seeds (comma separated)</label>
            <input id="exp-seeds" value={seeds} onChange={(e) => setSeeds(e.target.value)} />
            <span className="hint">official stream derivation makes every run reproducible</span>
          </div>

          <hr className="divider" />
          <div className="spread" style={{ marginBottom: 8 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>arms ({arms.length})</span>
            <button className="btn small" disabled={arms.length >= 4}
              onClick={() => setArms([...arms, newArm(`arm ${arms.length + 1}`)])}>+ add arm</button>
          </div>
          {arms.map((a, i) => (
            <div key={i} className="panel" style={{ padding: 12, marginBottom: 10 }}>
              <div className="spread" style={{ marginBottom: 8 }}>
                <input
                  aria-label={`arm ${i + 1} label`}
                  value={a.label}
                  onChange={(e) => setArms(arms.map((x, j) => j === i ? { ...x, label: e.target.value } : x))}
                  style={{ background: "var(--bg-inset)", color: "var(--tx-1)", border: "1px solid var(--line-2)", borderRadius: 6, padding: "4px 8px", fontSize: 12.5, width: 180 }}
                />
                {arms.length > 1 && (
                  <button className="btn small danger" onClick={() => setArms(arms.filter((_, j) => j !== i))}>remove</button>
                )}
              </div>
              <div className="grid-2" style={{ gap: 4 }}>
                <Toggle checked={a.wm_guard} label="wm_guard"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, wm_guard: v } : x))} />
                <Toggle checked={a.plan_execution} label="plan_execution"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, plan_execution: v } : x))} />
                <Toggle checked={a.assoc_prior} label="assoc_prior"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, assoc_prior: v } : x))} />
                <Toggle checked={a.fact_guidance} label="fact_guidance"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, fact_guidance: v } : x))} />
                <Toggle checked={a.meta_steering} label="meta_steering"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, meta_steering: v } : x))} />
                <Toggle checked={a.arbitration_enabled} label="arbitration"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, arbitration_enabled: v } : x))} />
                <Toggle checked={a.associations_enabled} label="associations"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, associations_enabled: v } : x))} />
                <Toggle checked={a.semantic_enabled} label="semantic"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, semantic_enabled: v } : x))} />
                <Toggle checked={a.routines_enabled} label="routines"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, routines_enabled: v } : x))} />
                <Toggle checked={a.planner_enabled} label="planner"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, planner_enabled: v } : x))} />
                <Toggle checked={a.consolidation_enabled} label="consolidation"
                  onChange={(v) => setArms(arms.map((x, j) => j === i ? { ...x, consolidation_enabled: v } : x))} />
              </div>
            </div>
          ))}

          <div className="row wrap" style={{ gap: 10, marginTop: 8 }}>
            <button className="btn primary" disabled={running || mode !== "real"} onClick={() => void run()}>
              {running ? "running…" : `run experiment (${totalEpisodes} episodes)`}
            </button>
            {running && <span className="spin" aria-hidden="true">◌</span>}
            {totalEpisodes > 2400 && <Badge tone="err">over backend cap (2400)</Badge>}
          </div>
          {error && (
            <div className="notice" style={{ marginTop: 10, borderColor: "rgba(255,93,93,0.4)" }}>
              <span className="mono" style={{ fontSize: 11.5 }}>{error}</span>
            </div>
          )}
        </Panel>

        <div className="col" style={{ gap: 16 }}>
          <Panel title="results" sub="computed from the runs you just executed — Wilson CI where applicable"
            right={result && (
              <a className="btn small" href={api.experimentCsvUrl(result.id)} download={`${result.id}.csv`}>export CSV</a>
            )}>
            {result ? (
              <>
                <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
                  <Badge tone="blue">{result.id}</Badge>
                  <Badge>{result.duration_sec}s</Badge>
                  {result.brain_version && <Badge>brain {result.brain_version}</Badge>}
                </div>
                <Tabs active={tab} onChange={setTab} tabs={[
                  { id: "summary", label: "Summary" },
                  { id: "curves", label: "Curves" },
                  { id: "sources", label: "Decision sources" },
                  { id: "raw", label: "Raw JSON" },
                ]} />
                <div style={{ paddingTop: 12 }}>
                  {tab === "summary" && (
                    <div className="tbl-wrap">
                      <table className="tbl">
                        <thead><tr>
                          <th>arm</th><th>train success</th><th>eval success</th><th>eps→90%</th><th>seeds ≥90%</th><th>Wilson 95% (seed-level)</th>
                        </tr></thead>
                        <tbody>
                          {result.arms.map((a) => (
                            <tr key={a.label}>
                              <td><Badge tone="blue">{a.label}</Badge></td>
                              <td className="mono">{fmt(a.summary.train_success_rate_mean * 100, 1)}%</td>
                              <td className="mono">{fmt(a.summary.eval_success_rate_mean * 100, 1)}%</td>
                              <td className="mono">{a.summary["episodes_to_0.9_mean"] ?? "—"}</td>
                              <td className="mono">{a.summary["seeds_reached_0.9"]}/{a.seeds.length}</td>
                              <td className="mono faint">
                                {a.summary.wilson_ci_train_success
                                  ? `[${fmt(a.summary.wilson_ci_train_success[0], 2)}, ${fmt(a.summary.wilson_ci_train_success[1], 2)}]`
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {tab === "curves" && result.arms.map((a) => (
                    <div key={a.label} style={{ marginBottom: 14 }}>
                      <div className="row wrap" style={{ gap: 8, marginBottom: 4 }}>
                        <Badge tone="blue">{a.label}</Badge>
                        {a.seeds.map((s) => <span key={s.seed} className="faint" style={{ fontSize: 11 }}>seed {s.seed}</span>)}
                      </div>
                      <div className="row wrap" style={{ gap: 12 }}>
                        {a.seeds.map((s) => (
                          <div key={s.seed} style={{ background: "var(--bg-2)", border: "1px solid var(--line-1)", borderRadius: 8, padding: 8 }}>
                            <div className="faint" style={{ fontSize: 10.5, marginBottom: 2 }}>
                              seed {s.seed} · success curve
                            </div>
                            <Sparkline values={s.curve.success} width={220} height={42} />
                            <div className="faint" style={{ fontSize: 10.5 }}>
                              eval {fmt(s.eval.success_rate * 100, 0)}% · {fmt(s.eval.mean_steps, 1)} steps
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  {tab === "sources" && result.arms.map((a) => (
                    <div key={a.label} style={{ marginBottom: 12 }}>
                      <Badge tone="blue">{a.label}</Badge>
                      <div className="row wrap" style={{ gap: 10, marginTop: 6 }}>
                        {Object.entries(a.seeds[0]?.decision_counts ?? {}).length === 0
                          ? <Empty>no decision traffic recorded</Empty>
                          : Object.entries(a.seeds[0]?.decision_counts ?? {}).sort((x, y) => y[1] - x[1]).map(([k, v]) => (
                            <span key={k} className="badge">{k} <span className="faint">×{v}</span></span>
                          ))}
                      </div>
                    </div>
                  ))}
                  {tab === "raw" && <JsonView value={result} max={320} />}
                </div>
                <div className="notice" style={{ marginTop: 12 }}>
                  <span className="ic">⚠</span>
                  <span style={{ fontSize: 12 }}>
                    {result.limitations.join(" · ")}
                  </span>
                </div>
              </>
            ) : (
              <Empty>No experiment run in this browser session yet — design an experiment on the left.</Empty>
            )}
          </Panel>

          <Panel title="experiment history" sub="persisted by the backend with full reproducibility info">
            {history.length === 0 ? <Empty>no persisted experiments yet</Empty> : (
              <div className="tbl-wrap scroll-y" style={{ maxHeight: 220 }}>
                <table className="tbl">
                  <thead><tr><th>id</th><th>name</th><th>arms</th><th className="mono">created</th><th className="mono">duration</th></tr></thead>
                  <tbody>
                    {history.map((h, i) => (
                      <tr key={i} style={{ cursor: "pointer" }}
                        onClick={() => { void api.experiment(String(h.id)).then(setResult); }}>
                        <td className="mono faint">{String(h.id)}</td>
                        <td>{String(h.name)}</td>
                        <td>{(h.arms as string[]).join(", ")}</td>
                        <td className="mono faint">{fmt(h.created_at as number, 0)}</td>
                        <td className="mono faint">{fmt(h.duration_sec as number, 1)}s</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
