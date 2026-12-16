// Event Timeline — chronological explorer over the real event stream.
import { useMemo, useState } from "react";
import { Badge, Empty, JsonView, ModeBadge, Panel, Stat, StreamStatusBar, fmt } from "../../components/ui";
import { useApp, useSession, episodeSummariesFrom } from "../../state/app";
import type { Envelope, EpisodeSummary } from "../../types";

const KINDS = [
  "cognitive.step", "stage", "brain.event", "episode.started",
  "episode.finished", "session.created", "session.reset",
] as const;

function download(name: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function toCsv(events: Envelope[]): string {
  const rows = [["seq", "ts", "kind", "origin", "episode", "step", "summary"]];
  for (const e of events) {
    let summary = "";
    if (e.kind === "cognitive.step") {
      const d = e.data as Record<string, unknown>;
      const dec = d.decision as { source?: string; action?: number } | null;
      const sr = d.step_result as { reward?: number; success?: boolean } | null;
      summary = `${dec?.source ?? "no-trace"} action=${dec?.action ?? "?"} reward=${sr?.reward ?? "?"}`;
    } else if (e.kind === "stage") {
      const d = e.data as { stage?: string; ok?: boolean; duration_ms?: number };
      summary = `${d.stage} ok=${d.ok} ${d.duration_ms}ms`;
    } else if (e.kind === "brain.event") {
      const d = e.data as { channel?: string; event_type?: string };
      summary = `${d.channel}/${d.event_type}`;
    } else if (e.kind === "episode.finished") {
      const d = e.data as unknown as EpisodeSummary;
      summary = `return=${d.return} steps=${d.steps} success=${d.success}`;
    }
    rows.push([String(e.seq), String(e.ts), e.kind, e.origin,
      String(e.episode ?? ""), String(e.step ?? ""), summary]);
  }
  return rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(",")).join("\n");
}

export default function EventTimelinePage(): JSX.Element {
  const { mode, demo } = useApp();
  const { state } = useSession();
  const [kindFilter, setKindFilter] = useState<Set<string>>(new Set());
  const [originFilter, setOriginFilter] = useState<"all" | "brain" | "adapter">("all");
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<Envelope | null>(null);
  const [compare, setCompare] = useState(false);

  const filtered = useMemo(() => {
    let evs = state.events;
    if (kindFilter.size > 0) evs = evs.filter((e) => kindFilter.has(e.kind));
    if (originFilter !== "all") evs = evs.filter((e) => e.origin === originFilter);
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      evs = evs.filter((e) => JSON.stringify(e).toLowerCase().includes(q));
    }
    return evs;
  }, [state.events, kindFilter, originFilter, query]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of state.events) c[e.kind] = (c[e.kind] ?? 0) + 1;
    return c;
  }, [state.events]);

  const summaries = episodeSummariesFrom(state.events);

  const demoSummary = demo?.episode_summaries ?? [];

  const toggleKind = (k: string): void => {
    const next = new Set(kindFilter);
    if (next.has(k)) next.delete(k); else next.add(k);
    setKindFilter(next);
  };

  return (
    <div className="col" style={{ gap: 16 }}>
      <StreamStatusBar wsStatus={state.wsStatus} dropped={state.droppedNotice} closedNote={state.closedNote} />
      <div className="grid-4">
        <Stat k="events in buffer" v={state.events.length}
              s={`seq up to ${state.lastSeq} · client window: last ${4000}, server ring: bounded, JSONL: complete`}
              tone="blue" />
        <Stat k="cognitive steps" v={counts["cognitive.step"] ?? 0} />
        <Stat k="brain-native events" v={counts["brain.event"] ?? 0} s="from the Brain's own event_log" />
        <Stat k="finished episodes" v={summaries.length} />
      </div>

      <Panel
        title="event explorer"
        sub="every row is a real event envelope (contract v0.1) — filter, inspect, export"
        right={<ModeBadge mode={mode} />}
      >
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          {KINDS.map((k) => (
            <button key={k}
              className={`badge ${kindFilter.has(k) ? "blue" : ""}`}
              style={{ cursor: "pointer" }}
              onClick={() => toggleKind(k)}
              aria-pressed={kindFilter.has(k)}>
              {k} <span className="faint">×{counts[k] ?? 0}</span>
            </button>
          ))}
          <div className="row" style={{ gap: 6, marginLeft: "auto" }}>
            {(["all", "adapter", "brain"] as const).map((o) => (
              <button key={o} className={`btn small ${originFilter === o ? "primary" : ""}`}
                onClick={() => setOriginFilter(o)}>{o}</button>
            ))}
          </div>
        </div>
        <div className="row" style={{ gap: 10, marginBottom: 10 }}>
          <input
            aria-label="search events"
            placeholder="search event JSON…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              flex: 1, background: "var(--bg-inset)", color: "var(--tx-1)",
              border: "1px solid var(--line-2)", borderRadius: 6, padding: "6px 10px", fontSize: 12.5,
            }}
          />
          <button className="btn small" onClick={() =>
            download(`teka-studio-events-${state.sessionId ?? "session"}.json`,
              JSON.stringify(state.events, null, 2), "application/json")}>
            export JSON
          </button>
          <button className="btn small" onClick={() =>
            download(`teka-studio-events-${state.sessionId ?? "session"}.csv`,
              toCsv(state.events), "text/csv")}>
            export CSV
          </button>
          <button className="btn small" onClick={() => setCompare(!compare)}>compare</button>
        </div>

        <div className="tbl-wrap scroll-y" style={{ maxHeight: 420 }}>
          <table className="tbl">
            <thead><tr>
              <th className="mono">seq</th><th>kind</th><th>origin</th><th className="mono">ep·step</th><th>summary</th>
            </tr></thead>
            <tbody>
              {[...filtered].reverse().slice(0, 300).map((e) => (
                <tr key={e.seq ?? `c-${e.ts}`} style={{ cursor: "pointer" }} onClick={() => setDetail(e)}>
                  <td className="mono faint">{e.seq}</td>
                  <td><Badge tone={e.kind === "brain.event" ? "violet" : e.kind === "cognitive.step" ? "blue" : undefined}>{e.kind}</Badge></td>
                  <td>{e.origin === "brain" ? <Badge tone="violet">brain</Badge> : <Badge>adapter</Badge>}</td>
                  <td className="mono faint">{e.episode ?? ""}{e.step !== undefined ? `·${e.step}` : ""}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{eventSummary(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && <div style={{ padding: 12 }}><Empty>no events match the filters</Empty></div>}
        </div>
      </Panel>

      {compare && (
        <Panel title="session comparison" sub="current buffer vs the recorded demo dataset — real numbers only">
          <div className="grid-3">
            <Stat k="this session — episodes" v={summaries.length}
              s={summaries.length ? `success ${((summaries.filter((s) => s.success).length / summaries.length) * 100).toFixed(0)}%` : "—"} />
            <Stat k="demo dataset — episodes" v={demoSummary.length}
              s={demoSummary.length ? `success ${((demoSummary.filter((s) => s.success).length / demoSummary.length) * 100).toFixed(0)}%` : "—"} tone="amber" />
            <Stat k="decision sources (this session)" v={Object.keys(state.snapshot?.decision_counts ?? {}).length}
              s={Object.entries(state.snapshot?.decision_counts ?? {}).map(([k, v]) => `${k}:${v}`).join(" ") || "—"} />
          </div>
          <p className="faint" style={{ fontSize: 11, marginTop: 8 }}>
            A rigorous comparison needs matched conditions (same layout, seeds, episode count) —
            use the Experiment Lab for controlled arms with real statistics.
          </p>
        </Panel>
      )}

      {detail && (
        <Panel title={`event ${detail.seq} — verbatim envelope`} right={
          <button className="btn small" onClick={() => setDetail(null)}>close</button>
        }>
          <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
            <Badge tone="blue">{detail.kind}</Badge>
            <Badge tone={detail.origin === "brain" ? "violet" : undefined}>{detail.origin}</Badge>
            <span className="mono faint" style={{ fontSize: 11 }}>
              ts {fmt(detail.ts, 3)} · session {detail.session_id}
            </span>
          </div>
          <JsonView value={detail.data} max={380} />
        </Panel>
      )}
    </div>
  );
}

function eventSummary(e: Envelope): string {
  switch (e.kind) {
    case "cognitive.step": {
      const d = e.data as Record<string, unknown>;
      const dec = d.decision as { source?: string; action?: number } | null;
      const sr = d.step_result as { reward?: number } | null;
      return `${dec?.source ?? "no-trace"} · ${dec?.action ?? "?"} · r=${sr?.reward ?? "?"}`;
    }
    case "stage": {
      const d = e.data as { stage?: string; ok?: boolean; duration_ms?: number };
      return `${d.stage} ${d.ok ? "ok" : "ERROR"} ${fmt(d.duration_ms ?? 0, 2)}ms`;
    }
    case "brain.event": {
      const d = e.data as { channel?: string; event_type?: string; level?: string };
      return `${d.channel}/${d.event_type}${d.level && d.level !== "info" ? ` [${d.level}]` : ""}`;
    }
    case "episode.finished": {
      const d = e.data as unknown as EpisodeSummary;
      return `return=${fmt(d.return)} steps=${d.steps} success=${String(d.success)}`;
    }
    case "episode.started": return "episode started";
    case "session.created": return "session created";
    case "session.reset": return "session reset";
    default: return "";
  }
}
