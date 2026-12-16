// Decision Inspector — the full recorded anatomy of the Brain's decisions.
// Every field comes from DecisionTrace / ArbitrationResult.to_dict() / Plan.to_dict()
// observed in the event stream. Missing information renders as "unavailable";
// nothing is explained after the fact.
import { useMemo, useState } from "react";
import { Badge, Empty, JsonView, KvList, ModeBadge, Panel, Stat, fmt } from "../../components/ui";
import { useSession } from "../../state/app";
import type { ArbitrationTrace, CognitiveStepData, Envelope } from "../../types";

const ACTION_NAMES: Record<number, string> = { 0: "up", 1: "down", 2: "left", 3: "right" };

const SOURCE_COLORS: Record<string, string> = {
  plan_routine: "var(--ok)",
  plan_policy_step: "var(--ok)",
  plan_explore: "var(--violet)",
  policy_fallback: "var(--tx-3)",
  policy_weighted: "var(--blue)",
  wm_replan_explore: "var(--amber)",
  assoc_prior: "var(--amber)",
  fact_reward: "var(--amber)",
  fact_avoid: "var(--err)",
  arbitration: "var(--violet)",
  wm_guard_replaced: "var(--err)",
  routine_precondition_break: "var(--err)",
  legacy_agent_act: "var(--tx-3)",
};
const colorFor = (s: string): string => SOURCE_COLORS[s] ?? "var(--blue)";

export default function DecisionInspectorPage(): JSX.Element {
  const { state } = useSession();
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  const steps = useMemo(
    () => state.events.filter((e) => e.kind === "cognitive.step") as Array<Envelope & { data: CognitiveStepData }>,
    [state.events],
  );

  const episodes = useMemo(() => {
    const m = new Map<number, Array<Envelope & { data: CognitiveStepData }>>();
    for (const s of steps) {
      const ep = s.episode ?? 0;
      if (!m.has(ep)) m.set(ep, []);
      m.get(ep)!.push(s);
    }
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [steps]);

  const [episode, setEpisode] = useState<number | null>(null);
  const currentEpisode = episode ?? (episodes.length ? episodes[episodes.length - 1]![0] : 0);
  const epSteps = episodes.find(([e]) => e === currentEpisode)?.[1] ?? [];

  const idx = selectedSeq !== null
    ? Math.max(0, epSteps.findIndex((s) => s.seq === selectedSeq))
    : epSteps.length - 1;
  const selected = epSteps.length ? epSteps[Math.min(idx, epSteps.length - 1)] ?? null : null;

  const sourceCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const s of steps) {
      const src = s.data.decision?.source;
      if (src) c[src] = (c[src] ?? 0) + 1;
    }
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [steps]);

  if (steps.length === 0) {
    return (
      <Panel title="decision inspector" right={<ModeBadge mode={state.mode} />}>
        <Empty>No decisions in the buffer yet — run some steps in the GridWorld lab, then return here.</Empty>
      </Panel>
    );
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <Panel
        title="decision timeline"
        sub={`episode ${currentEpisode} · ${epSteps.length} recorded decisions · colors = decision source (observed, not inferred)`}
        right={<ModeBadge mode={state.mode} />}
      >
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          {episodes.length > 0 && (
            <select
              aria-label="episode"
              value={currentEpisode}
              onChange={(e) => { setEpisode(Number(e.target.value)); setSelectedSeq(null); }}
              style={{ background: "var(--bg-inset)", color: "var(--tx-1)", border: "1px solid var(--line-2)", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}
            >
              {episodes.map(([ep, arr]) => (
                <option key={ep} value={ep}>episode {ep} ({arr.length} steps)</option>
              ))}
            </select>
          )}
          <button className="btn small" onClick={() => setSelectedSeq(epSteps[Math.max(0, idx - 1)]?.seq ?? null)}>◀ prev</button>
          <button className="btn small" onClick={() => setSelectedSeq(epSteps[Math.min(epSteps.length - 1, idx + 1)]?.seq ?? null)}>next ▶</button>
          <span className="faint" style={{ fontSize: 11 }}>step {idx + 1}/{epSteps.length}</span>
        </div>
        {/* timeline strip */}
        <div className="row" style={{ gap: 3, flexWrap: "wrap", alignItems: "center" }}>
          {epSteps.map((s) => {
            const src = s.data.decision?.source ?? "no-trace";
            const isSel = selected?.seq === s.seq;
            return (
              <button
                key={s.seq}
                onClick={() => setSelectedSeq(s.seq)}
                title={`step ${s.step} · ${src} · ${fmt(s.data.step_result.reward)} reward`}
                aria-label={`step ${s.step}, source ${src}`}
                style={{
                  width: 14, height: 26, borderRadius: 3, border: "1px solid var(--line-1)",
                  background: colorFor(src), opacity: isSel ? 1 : 0.42, cursor: "pointer",
                  outline: isSel ? "2px solid var(--blue)" : "none", padding: 0,
                }}
              />
            );
          })}
        </div>
        <div className="row wrap" style={{ gap: 14, marginTop: 10, fontSize: 10.5 }}>
          {sourceCounts.map(([src, n]) => (
            <span key={src} className="row" style={{ gap: 5 }}>
              <span className="legend-dot" style={{ background: colorFor(src) }} />
              <span className="mono">{src}</span>
              <span className="faint">×{n}</span>
            </span>
          ))}
        </div>
      </Panel>

      {selected && <DecisionAnatomy data={selected.data} seq={selected.seq ?? 0} episode={selected.episode ?? 0} step={selected.step ?? 0} derived={selected.derived === true} />}
    </div>
  );
}

function DecisionAnatomy({ data, seq, episode, step, derived }: {
  data: CognitiveStepData;
  seq: number;
  episode: number;
  step: number;
  derived: boolean;
}): JSX.Element {
  const d = data.decision;
  const arb = data.arbitration;
  const plan = data.plan;
  const sr = data.step_result;

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="grid-4">
        <Stat k="episode · step" v={`${episode}·${step}`} s={`seq ${seq}`} />
        <Stat k="selected action" v={d ? (ACTION_NAMES[d.action] ?? d.action) : "—"} tone="blue" s={d ? `source: ${d.source}` : "no trace recorded"} />
        <Stat k="reward" v={fmt(sr.reward)} tone={sr.reward >= 0 ? "blue" : "amber"} s={sr.moved ? "moved" : "bump (no move)"} />
        <Stat k="outcome" v={sr.success ? "success" : sr.done ? "timeout" : "running"} s={sr.done ? "episode ended" : `next state ${sr.obs}`} />
      </div>

      <div className="grid-2" style={{ alignItems: "start" }}>
        <Panel title="1 · context" sub="what the brain perceived before deciding">
          <KvList pairs={[
            ["state", `${data.state} → (${data.state_rc.join(", ")})`],
            ["context name", data.context_name],
            ["goal delta", `Δr=${data.perception.goal_delta_row}, Δc=${data.perception.goal_delta_col}`],
            ["walls nearby", data.perception.walls_nearby.join(", ") || "none"],
            ["working memory", `${data.wm_items.length} item(s)`],
            ["associative hits", `${data.associated.length} node(s)`],
            ["knowledge facts", `${data.knowledge.length} (≤5 retrieved)`],
          ]} />
        </Panel>

        <Panel title="2 · options considered" sub="plan strategies and routine selection — real outputs">
          {plan ? (
            <>
              <KvList pairs={[
                ["chosen strategy", `${plan.chosen.strategy}`],
                ["expected success", fmt(plan.chosen.expected_success)],
                ["plan steps", plan.chosen.steps.join(" → ") || "(simulate from policy)"],
                ["alternatives", plan.alternatives.map((a) => `${a.strategy} (${fmt(a.expected_success)})`).join(", ") || "none recorded"],
                ["routine selection", data.selection ? `${data.selection.routine_id ?? "—"} · ${data.selection.reason}` : "unavailable"],
              ]} />
              {plan.chosen.evidence && Object.keys(plan.chosen.evidence).length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>plan evidence (verbatim)</summary>
                  <div style={{ marginTop: 8 }}><JsonView value={plan.chosen.evidence} /></div>
                </details>
              )}
            </>
          ) : <Unavailable note="no plan was generated for this step" />}
        </Panel>
      </div>

      <div className="grid-2" style={{ alignItems: "start" }}>
        <Panel title="3 · evidence & arbitration" sub="structured candidates scored by the arbitration engine (trust · utility · risk · uncertainty)">
          {arb ? (
            <ArbitrationView arb={arb} />
          ) : (
            <>
              <Unavailable note="the arbitration path did not run at this step (the Brain invokes it only in the safe-fallback path)" />
              {d?.details && Object.keys(d.details).length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>decision details (verbatim)</summary>
                  <div style={{ marginTop: 8 }}><JsonView value={d.details} /></div>
                </details>
              )}
            </>
          )}
        </Panel>

        <Panel title="4 · result & rejected alternatives" sub="excluded actions and unchosen candidates, as recorded">
          <KvList pairs={[
            ["excluded actions", d && d.excluded.length > 0 ? d.excluded.map((a) => ACTION_NAMES[a] ?? a).join(", ") : "none"],
            ["env step result", `reward ${fmt(sr.reward)} · obs ${sr.obs} · moved ${sr.moved}`],
            ["plan deviation", String((data as unknown as { step_result: Record<string, unknown> }).step_result ? "see step stream" : "—")],
          ]} />
          {arb?.trace?.selected_id && (
            <p className="faint" style={{ fontSize: 11, marginTop: 6 }}>
              arbitration selected <span className="mono-val">{arb.trace.selected_id}</span> among {arb.trace.n_received ?? "?"} candidates.
            </p>
          )}
          {d?.details?.recovery === true && (
            <p className="faint" style={{ fontSize: 11, marginTop: 6 }}>
              ⚠ an action-mask recovery was used (all actions had been excluded) — recorded by the Brain's contract 1.2.
            </p>
          )}
          {derived && (
            <div className="notice" style={{ marginTop: 10 }}>
              <span className="ic">≈</span>
              <span style={{ fontSize: 12 }}>
                Attribution derived by the adapter: the Brain executes routine steps inside its act-stage
                before the decision policy, so no native trace row exists for them.
              </span>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Unavailable({ note }: { note: string }): JSX.Element {
  return (
    <div className="row" style={{ gap: 8, opacity: 0.75 }}>
      <Badge tone="amber">unavailable</Badge>
      <span className="muted" style={{ fontSize: 12.5 }}>{note}</span>
    </div>
  );
}

function ArbitrationView({ arb }: { arb: ArbitrationTrace }): JSX.Element {
  const t = arb.trace ?? {};
  return (
    <div className="col" style={{ gap: 10 }}>
      {arb.abstention ? (
        <div className="notice">
          <span className="ic">∅</span>
          <span>
            <strong>The engine abstained.</strong>{" "}
            <span className="mono-val">{String((arb.abstention as { reason?: string }).reason ?? "unknown reason")}</span>
          </span>
        </div>
      ) : (
        <div className="row wrap" style={{ gap: 8 }}>
          <Badge tone="violet">selected: {String((arb.selected as { candidate_id?: string } | null)?.candidate_id ?? arb.trace?.selected_id ?? "?")}</Badge>
          <Badge>score {fmt(arb.selected_score ? Number((arb.selected_score as { final?: number }).final) : null, 3)}</Badge>
          <Badge>{t.n_received ?? "?"} candidates</Badge>
        </div>
      )}

      {(t.trust_evaluations?.length ?? 0) > 0 && (
        <div>
          <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>trust evaluation</div>
          <table className="tbl">
            <thead><tr><th className="mono">candidate</th><th>trust</th><th>tier</th></tr></thead>
            <tbody>
              {(t.trust_evaluations ?? []).map((te, i) => (
                <tr key={i}>
                  <td className="mono">{String(te.candidate_id)}</td>
                  <td className="mono">{fmt(te.trust, 2)}</td>
                  <td><Badge tone={te.tier === "verified" ? "ok" : te.tier === "hypothesis" ? "amber" : "err"}>{te.tier}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(t.scores?.length ?? 0) > 0 && (
        <div>
          <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>score breakdown</div>
          <JsonView value={t.scores} max={180} />
        </div>
      )}

      {(t.conflicts?.length ?? 0) > 0 && (
        <div>
          <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>conflicts resolved</div>
          <JsonView value={t.conflicts} max={140} />
        </div>
      )}

      {(t.legality_filtered?.length ?? 0) > 0 && (
        <p className="faint" style={{ fontSize: 11 }}>
          legality filter removed {t.legality_filtered?.length} candidate(s) (env geometry)
        </p>
      )}
    </div>
  );
}
