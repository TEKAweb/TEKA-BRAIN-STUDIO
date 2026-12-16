// Live Cognition — the Cognitive Activity Map over the real 14-stage loop.
// Node activity comes from actual `stage` events; timing heat from measured
// duration_ms. Uninstalled subsystems render as "inactive (null stage)".
import { useMemo, useState } from "react";
import { Badge, Empty, JsonView, ModeBadge, Panel, Stat, StreamStatusBar, fmt, srcTone } from "../../components/ui";
import { useApp, useSession } from "../../state/app";
import type { CognitiveStepData, Envelope, StageResultData } from "../../types";

const STAGES_MAIN = [
  "perceive", "identify_context", "wm_retrieve", "associative_retrieve",
  "routine_select", "knowledge_retrieve", "plan", "act", "execute",
  "observe", "store_experience", "learn_evaluate",
] as const;
const STAGES_END = ["consolidate", "metacognition"] as const;

const NODE_W = 118;
const NODE_H = 44;
const GAP_X = 22;
const GAP_Y = 64;

function layout(count: number, perRow: number): Array<{ x: number; y: number; i: number }> {
  const out: Array<{ x: number; y: number; i: number }> = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    out.push({ x: col * (NODE_W + GAP_X), y: row * (NODE_H + GAP_Y), i });
  }
  return out;
}

function ActivityMap({ activeStages, onSelect, selected, nullStages }: {
  activeStages: Map<string, { ok: boolean; ms: number }>;
  onSelect: (s: string) => void;
  selected: string | null;
  nullStages: Set<string>;
}): JSX.Element {
  const names = [...STAGES_MAIN, ...STAGES_END];
  const perRow = 6;
  const nodes = layout(names.length, perRow);
  const width = perRow * (NODE_W + GAP_X);
  const height = 2 * (NODE_H + GAP_Y) + 20;

  const edges: Array<[number, number]> = [];
  for (let i = 0; i < names.length - 1; i++) {
    if (i === STAGES_MAIN.length - 1) continue; // jump between main row end and end-stages group
    edges.push([i, i + 1]);
  }
  // main loop closes back: act→…→learn_evaluate cycles; draw return edge from learn_evaluate to perceive
  edges.push([STAGES_MAIN.length - 1, 0]);

  const pos = (i: number): { x: number; y: number } => {
    const n = nodes[i]!;
    return { x: n.x, y: n.y };
  };

  return (
    <svg viewBox={`-4 -4 ${width + 8} ${height + 8}`} style={{ width: "100%", height: "auto" }} role="img" aria-label="cognitive activity map">
      <defs>
        <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="var(--tx-3)" opacity="0.6" />
        </marker>
      </defs>
      {edges.map(([a, b], i) => {
        const pa = pos(a);
        const pb = pos(b);
        const x1 = pa.x + NODE_W, y1 = pa.y + NODE_H / 2;
        const x2 = pb.x, y2 = pb.y + NODE_H / 2;
        const loopBack = b === 0 && a === STAGES_MAIN.length - 1;
        const d = loopBack
          ? `M${x1},${y1} C${x1 + 40},${y1 + 60} ${x2 - 40},${y2 - 60} ${x2},${y2}`
          : `M${x1},${y1} C${x1 + GAP_X / 2},${y1} ${x2 - GAP_X / 2},${y2} ${x2},${y2}`;
        return <path key={i} d={d} fill="none" stroke="var(--line-2)" strokeWidth={1.2}
          markerEnd="url(#arrow)" opacity={0.8} />;
      })}
      {nodes.map((n, i) => {
        const name = names[i]!;
        const act = activeStages.get(name);
        const isNull = nullStages.has(name);
        const isActive = act !== undefined;
        const isSelected = selected === name;
        const endGroup = i >= STAGES_MAIN.length;
        const fill = isNull
          ? "var(--bg-2)"
          : act?.ok === false
            ? "var(--err-soft)"
            : isActive ? "var(--blue-soft)" : endGroup ? "var(--amber-soft)" : "var(--bg-2)";
        const stroke = isSelected
          ? "var(--blue)"
          : isNull ? "var(--line-1)"
            : act?.ok === false ? "var(--err)"
              : isActive ? "var(--blue-line)"
                : endGroup ? "var(--amber-line)" : "var(--line-2)";
        return (
          <g key={name} className="stage-node" onClick={() => onSelect(name)}
            tabIndex={0} role="button" aria-label={`stage ${name}`}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onSelect(name); }}>
            <rect className="core" x={n.x} y={n.y} width={NODE_W} height={NODE_H} rx={9}
              fill={fill} stroke={stroke} strokeWidth={isSelected ? 1.8 : 1.2} />
            {isActive && !isNull && (
              <circle cx={n.x + NODE_W - 10} cy={n.y + 10} r={3.4} fill={act?.ok === false ? "var(--err)" : "var(--blue)"}>
                <animate attributeName="opacity" values="1;0.3;1" dur="1.4s" repeatCount="indefinite" />
              </circle>
            )}
            <text x={n.x + NODE_W / 2} y={n.y + 19} textAnchor="middle" className="stage-label"
              style={{ fontWeight: 600, fill: isNull ? "var(--tx-3)" : "var(--tx-1)" }}>
              {name.length > 15 ? name.slice(0, 14) + "…" : name}
            </text>
            <text x={n.x + NODE_W / 2} y={n.y + 33} textAnchor="middle" fontSize={9}
              fill={isNull ? "var(--tx-3)" : "var(--tx-2)"} fontFamily="var(--font-mono)">
              {isNull ? "no runs yet" : isActive ? `${fmt(act?.ms)} ms` : "idle"}
            </text>
            {endGroup && (
              <text x={n.x + NODE_W / 2} y={n.y - 6} textAnchor="middle" fontSize={8.5} fill="var(--tx-3)">
                episode end
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export default function LiveCognitionPage(): JSX.Element {
  const { mode } = useApp();
  const { state } = useSession();
  const [selected, setSelected] = useState<string | null>(null);

  const stageEvents = useMemo(
    () => state.events.filter((e) => e.kind === "stage") as Array<Envelope & { data: StageResultData }>,
    [state.events],
  );
  const steps = useMemo(
    () => state.events.filter((e) => e.kind === "cognitive.step") as Array<Envelope & { data: CognitiveStepData }>,
    [state.events],
  );
  const lastStep = steps.length ? steps[steps.length - 1]! : null;

  // activity = stages executed in the most recent step (real events)
  const activeStages = useMemo(() => {
    const m = new Map<string, { ok: boolean; ms: number }>();
    if (!lastStep) return m;
    for (const [name, ms] of Object.entries(lastStep.data.stage_timings)) {
      const ev = [...stageEvents].reverse().find((e) => e.data.stage === name);
      m.set(name, { ok: ev ? ev.data.ok : true, ms });
    }
    return m;
  }, [lastStep, stageEvents]);

  const nullStages = useMemo(() => {
    const s = new Set<string>();
    if (!state.snapshot) return s;
    for (const name of [...STAGES_MAIN, ...STAGES_END]) {
      if (!(name in state.snapshot.stage_stats)) s.add(name);
    }
    return s;
  }, [state.snapshot]);

  const lastStageFor = (name: string): (Envelope & { data: StageResultData }) | null => {
    for (let i = stageEvents.length - 1; i >= 0; i--) {
      const e = stageEvents[i]!;
      if (e.data.stage === name) return e;
    }
    return null;
  };
  const detail = selected ? lastStageFor(selected) : null;

  const totalMs = lastStep
    ? Object.values(lastStep.data.stage_timings).reduce((a, b) => a + b, 0)
    : null;

  return (
    <div className="col" style={{ gap: 16 }}>
      <StreamStatusBar wsStatus={state.wsStatus} dropped={state.droppedNotice} closedNote={state.closedNote} />
      <Panel
        title="cognitive activity map"
        sub="the real 14-stage IntegratedCognitiveLoop — activity comes from actual stage events, timing from measured durations"
        right={<ModeBadge mode={mode} />}
      >
        {state.snapshot ? (
          <div className="row" style={{ gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
            <div style={{ flex: "1 1 560px", minWidth: 320 }}>
              <ActivityMap
                activeStages={activeStages}
                onSelect={setSelected}
                selected={selected}
                nullStages={nullStages}
              />
              <div className="row wrap" style={{ gap: 16, marginTop: 8, fontSize: 11 }}>
                <span><span className="legend-dot" style={{ background: "var(--blue)" }} /> active this step</span>
                <span><span className="legend-dot" style={{ background: "var(--amber)" }} /> runs at episode end</span>
                <span><span className="legend-dot" style={{ background: "var(--bg-3)" }} /> no runs yet (or stage disabled for this session)</span>
              </div>
            </div>
            <div style={{ flex: "0 1 360px", minWidth: 280 }} className="col">
              <div className="grid-2" style={{ gap: 10 }}>
                <Stat k="steps observed" v={steps.length} tone="blue" />
                <Stat k="cycle time (last step)" v={totalMs !== null ? `${fmt(totalMs, 2)} ms` : "—"} />
              </div>
              {lastStep && (
                <>
                  <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em" }}>
                    current step
                  </div>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <Badge>ep {lastStep.episode ?? "?"} · step {lastStep.step ?? "?"}</Badge>
                    {lastStep.data.decision && (
                      <Badge tone={srcTone(lastStep.data.decision.source)}>
                        {lastStep.data.decision.source}
                      </Badge>
                    )}
                    <Badge>{fmt(lastStep.data.step_result.reward)} reward</Badge>
                  </div>
                  <div className="kv" style={{ marginTop: 4 }}>
                    <dt>state</dt><dd>{lastStep.data.state} ({lastStep.data.state_rc.join(",")})</dd>
                    <dt>plan</dt><dd>{lastStep.data.plan ? lastStep.data.plan.chosen.strategy : "unavailable"}</dd>
                    <dt>routine</dt><dd>{lastStep.data.selection?.routine_id ?? "abstained"}</dd>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : (
          <Empty>waiting for session…</Empty>
        )}
      </Panel>

      <div className="grid-2" style={{ gridTemplateColumns: "1.2fr 1fr", alignItems: "start" }}>
        <Panel title="stage detail" sub={selected ? `last recorded execution of "${selected}"` : "click a stage node to inspect its real last result"}>
          {detail ? (
            <div className="col" style={{ gap: 10 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <Badge tone={detail.data.ok ? "ok" : "err"}>{detail.data.ok ? "ok" : "error"}</Badge>
                <Badge>seq {detail.seq}</Badge>
                <Badge>ep {detail.episode} · step {detail.step}</Badge>
                <span className="mono-val">{fmt(detail.data.duration_ms, 3)} ms</span>
                {detail.data.duration_ms > 0 && (
                  <span className="faint" style={{ fontSize: 11 }}>
                    mean {fmt(state.snapshot?.stage_stats[detail.data.stage]?.mean_ms, 3)} ms
                  </span>
                )}
              </div>
              {detail.data.error && (
                <div className="notice" style={{ borderColor: "rgba(255,93,93,0.4)" }}>
                  <span className="ic" style={{ color: "var(--err)" }}>✕</span>
                  <span className="mono" style={{ fontSize: 11.5 }}>{detail.data.error}</span>
                </div>
              )}
              <JsonView value={detail.data.output} max={280} />
            </div>
          ) : (
            <Empty>{selected ? `no recorded execution of "${selected}" yet` : "select a stage above"}</Empty>
          )}
        </Panel>

        <Panel title="step stream" sub="most recent cognitive steps — driven by real events">
          <div className="scroll-y" style={{ maxHeight: 380 }}>
            {steps.length === 0 && <Empty>no steps yet</Empty>}
            {[...steps].reverse().slice(0, 40).map((s) => (
              <div key={s.seq} className="row spread fade-in"
                style={{ borderBottom: "1px solid var(--line-1)", padding: "6px 2px", fontSize: 12 }}>
                <span className="mono faint" style={{ fontSize: 10.5, width: 92 }}>
                  ep{s.episode}·s{s.step}
                </span>
                {s.data.decision
                  ? <Badge tone={srcTone(s.data.decision.source)}>{s.data.decision.source}</Badge>
                  : <Badge tone="amber">no trace</Badge>}
                <span className="mono-val">{fmt(s.data.step_result.reward)}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
