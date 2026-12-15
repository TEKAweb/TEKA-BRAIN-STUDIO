// Memory Explorer — inspection of the Brain's real memory subsystems.
// REAL mode: live queries against the session's store. DEMO mode: the recorded
// final memory state of the demo dataset (clearly labeled).
import { useCallback, useEffect, useState } from "react";
import { Badge, Drawer, Empty, JsonView, KvList, ModeBadge, Panel, Tabs, fmt } from "../../components/ui";
import { api } from "../../api/client";
import { useApp, useSession } from "../../state/app";

const VALIDATION_TONE: Record<string, "ok" | "amber" | "err"> = {
  verified: "ok", unverified: "amber", contradicted: "err",
};
const DATA_CLASS_LABEL = {
  stored: { tone: "blue" as const, label: "STORED MEMORY" },
  retrieved: { tone: "violet" as const, label: "RETRIEVED MEMORY" },
  inferred: { tone: "amber" as const, label: "INFERRED INFORMATION" },
  external: { tone: "err" as const, label: "EXTERNAL INFORMATION" },
};

function DataClassBadge({ exp }: { exp: Record<string, unknown> }): JSX.Element {
  const origin = String(exp.origin ?? "");
  const cls = origin.startsWith("external")
    ? "external"
    : origin === "consolidation"
      ? "inferred"
      : "stored";
  const c = DATA_CLASS_LABEL[cls as keyof typeof DATA_CLASS_LABEL];
  return <Badge tone={c.tone} title={`origin: ${origin || "—"} · source: ${String(exp.source ?? "—")}`}>{c.label}</Badge>;
}

type Resp = Record<string, unknown> | null;

export default function MemoryExplorerPage(): JSX.Element {
  const { mode, demo } = useApp();
  const { state } = useSession();
  const [tab, setTab] = useState("episodic");
  const [data, setData] = useState<Resp>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);

  const sid = state.sessionId;
  const isReal = mode === "real" && sid !== null && sid !== "demo-dataset";

  const load = useCallback(async (which: string): Promise<void> => {
    if (!isReal || !sid) {
      setData(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let r: Resp;
      switch (which) {
        case "episodic": r = await api.episodic(sid, { limit: 100 }); break;
        case "semantic": r = await api.semantic(sid, { limit: 100 }); break;
        case "associations": r = await api.associations(sid, 150); break;
        case "working": r = await api.working(sid); break;
        case "routines": r = await api.routines(sid); break;
        case "skills": r = await api.skills(sid); break;
        case "consolidation": r = await api.consolidation(sid); break;
        default: r = null;
      }
      setData(r);
    } catch (e) {
      setError(String(e));
      setData(null);
    } finally {
      setBusy(false);
    }
  }, [isReal, sid]);

  useEffect(() => {
    void load(tab);
  }, [tab, load]);

  const refresh = (): void => void load(tab);

  const memStats = state.snapshot?.memory;
  const demoMem = demo?.memory_final;

  // Uncertainty & Limitations data — real sessions fetch semantic stats + gaps;
  // demo derives from the recorded memory sample with an honest note.
  const [unc, setUnc] = useState<Resp>(null);
  useEffect(() => {
    if (isReal && sid) {
      api.semantic(sid, { limit: 1 }).then(setUnc).catch(() => setUnc(null));
    } else {
      setUnc(null);
    }
  }, [isReal, sid]);

  const nullStages = Object.entries(state.snapshot?.stage_stats ?? {}).length === 0
    ? [] as string[]
    : ["perceive", "identify_context", "wm_retrieve", "associative_retrieve", "routine_select",
       "knowledge_retrieve", "plan", "act", "execute", "observe", "store_experience",
       "learn_evaluate", "consolidate", "metacognition"]
        .filter((s) => !(s in (state.snapshot?.stage_stats ?? {})));

  const demoFacts = demoMem?.semantic_facts_sample ?? [];
  const demoUnverified = demoFacts.filter((f) => f.validation_status === "unverified").length;
  const demoContradicted = demoFacts.filter(
    (f) => f.validation_status === "contradicted" || f.superseded_by != null).length;

  return (
    <div className="col" style={{ gap: 16 }}>
      <Panel
        title="memory systems"
        sub={isReal
          ? `live session ${sid} — every record with its real provenance, confidence and validation status`
          : "demo dataset — recorded final memory state of a real run"}
        right={<div className="row" style={{ gap: 8 }}>
          <ModeBadge mode={mode} />
          {isReal && <button className="btn small" onClick={refresh}>refresh ⟳</button>}
        </div>}
      >
        <div className="grid-4">
          <div className="stat"><div className="k">episodic records</div><div className="v">{memStats?.episodic_total ?? demoMem?.counts.episodic_total ?? 0}</div></div>
          <div className="stat"><div className="k">semantic facts</div><div className="v">{memStats?.semantic_active ?? demoMem?.counts.semantic_active ?? 0}</div></div>
          <div className="stat"><div className="k">association edges</div><div className="v">{memStats?.association_edges ?? demoMem?.counts.association_edges ?? 0}</div></div>
          <div className="stat"><div className="k">working memory</div><div className="v">{memStats?.wm_size ?? demoMem?.counts.wm_size ?? 0}</div></div>
        </div>
      </Panel>

      {!isReal && (
        <div className="notice">
          <span className="ic">☰</span>
          <span>
            Showing the <strong>recorded final memory state</strong> of the demo run below.
            Live memory inspection is available in REAL mode with a connected Brain.
          </span>
        </div>
      )}

      <Panel
        title="uncertainty & limitations"
        sub="what the system knows, what it does not know, and what it cannot determine — epistemic honesty as a product feature"
      >
        {isReal && unc ? (
          <UncertaintyView
            stats={(unc.stats as Record<string, number> | null) ?? undefined}
            gaps={(unc.knowledge_gaps as Array<Record<string, unknown>>) ?? []}
            contradictions={(unc.contradictions as Array<Record<string, unknown>>) ?? []}
            nullStages={nullStages}
            wmBounded
          />
        ) : (
          <UncertaintyView
            stats={{ total: demoFacts.length, unverified: demoUnverified, contradicted: demoContradicted }}
            gaps={[]}
            contradictions={demoContradicted > 0 ? [{ note: "contradicted/superseded records exist in the sample" }] : []}
            nullStages={nullStages}
            wmBounded
            demoNote="counts derived from the recorded memory sample of the demo run"
          />
        )}
      </Panel>

      <Panel bodyClass="no-pad">
        <div style={{ padding: "12px 14px 0" }}>
          <Tabs
            active={tab}
            onChange={setTab}
            tabs={[
              { id: "episodic", label: "Episodic" },
              { id: "semantic", label: "Semantic" },
              { id: "associations", label: "Associations" },
              { id: "working", label: "Working" },
              { id: "routines", label: "Routines" },
              { id: "skills", label: "Skills" },
              { id: "consolidation", label: "Consolidation" },
            ]}
          />
        </div>
        <div style={{ padding: 14 }}>
          {error && <div className="notice" style={{ borderColor: "rgba(255,93,93,0.4)" }}><span className="mono" style={{ fontSize: 11.5 }}>{error}</span></div>}
          {busy && <Empty>loading…</Empty>}
          {!busy && !isReal && <DemoMemory tab={tab} demo={demo} onInspect={setDetail} />}
          {!busy && isReal && data === null && <Empty>no data</Empty>}
          {!busy && isReal && data !== null && <RealMemory tab={tab} data={data} onInspect={setDetail} />}
        </div>
      </Panel>

      <Drawer open={detail !== null} onClose={() => setDetail(null)} title="record detail — verbatim stored data">
        {detail && (
          <>
            <JsonView value={detail} max={420} />
            <p className="faint" style={{ fontSize: 11 }}>
              This is the stored record, byte-for-byte (payload JSON included). Provenance fields:
              origin, source, validation_status, evidence ids.
            </p>
          </>
        )}
      </Drawer>
    </div>
  );
}

function UncertaintyView({ stats, gaps, contradictions, nullStages, wmBounded, demoNote }: {
  stats?: Record<string, number>;
  gaps: Array<Record<string, unknown>>;
  contradictions: Array<Record<string, unknown>>;
  nullStages: string[];
  wmBounded?: boolean;
  demoNote?: string;
}): JSX.Element {
  const s = stats ?? {};
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="grid-4">
        <div className="stat"><div className="k">known facts</div><div className="v">{s.total ?? 0}</div>
          <div className="s">{s.active !== undefined ? `${s.active} active` : "recorded"}</div></div>
        <div className="stat"><div className="k">unverified</div><div className="v amber" style={{ color: "var(--amber)" }}>{s.unverified ?? 0}</div>
          <div className="s">visible hypotheses — never silent guides</div></div>
        <div className="stat"><div className="k">contradicted</div><div className="v" style={{ color: "var(--err)" }}>{s.contradicted ?? 0}</div>
          <div className="s">{contradictions.length} rival claim group(s)</div></div>
        <div className="stat"><div className="k">knowledge gaps</div><div className="v">{gaps.length}</div>
          <div className="s">low-confidence states, flagged by the Brain</div></div>
      </div>
      {gaps.length > 0 && (
        <div>
          <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>
            “not enough evidence to determine this” — the Brain's own gap list
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            {gaps.slice(0, 8).map((g, i) => (
              <span key={i} className="badge amber">{String(g.subject ?? JSON.stringify(g)).slice(0, 48)}</span>
            ))}
          </div>
        </div>
      )}
      {nullStages.length > 0 && (
        <div className="row wrap" style={{ gap: 6 }}>
          <span className="faint" style={{ fontSize: 11 }}>unavailable components:</span>
          {nullStages.map((n) => <span key={n} className="badge">{n} · not installed</span>)}
        </div>
      )}
      <div className="col" style={{ gap: 4, fontSize: 11.5 }}>
        <span className="muted">✓ working memory is in-memory by design — its contents have no provenance fields and vanish at session end (shown honestly wherever it appears)</span>
        <span className="muted">✓ association edges carry weight/support only — the Brain stores no confidence on edges; bars show activation energy, not confidence</span>
        <span className="muted">✓ confidence semantics differ per store and are always displayed with their real definition — never merged into one fake scale</span>
        <span className="muted">✓ retrieval-cue audit (“who queried me”) is not recorded by the Brain — marked unavailable, not inferred</span>
        {wmBounded && <span className="muted">✓ event buffers are bounded; the JSONL per session is the durable record</span>}
        {demoNote && <span className="faint">{demoNote}</span>}
      </div>
    </div>
  );
}

function StatusRow({ exp }: { exp: Record<string, unknown> }): JSX.Element {
  return (
    <div className="row wrap" style={{ gap: 6 }}>
      <DataClassBadge exp={exp} />
      <Badge tone={VALIDATION_TONE[String(exp.validation_status)] ?? "amber"}>
        {String(exp.validation_status ?? "—")}
      </Badge>
      <Badge>conf {fmt(exp.confidence as number, 2)}</Badge>
      <Badge>imp {fmt(exp.importance as number, 2)}</Badge>
    </div>
  );
}

function RealMemory({ tab, data, onInspect }: {
  tab: string;
  data: Record<string, unknown>;
  onInspect: (d: Record<string, unknown>) => void;
}): JSX.Element {
  if (tab === "episodic") {
    const records = (data.records as Array<Record<string, unknown>>) ?? [];
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr>
            <th>state</th><th>action</th><th>reward</th><th>status</th><th className="mono">created_at</th><th>tags</th>
          </tr></thead>
          <tbody>
            {records.map((r, i) => {
              const payload = typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload);
              let p: Record<string, unknown> = {};
              try { p = JSON.parse(payload) as Record<string, unknown>; } catch { /* keep empty */ }
              return (
                <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(r)}>
                  <td className="mono">{String(p.state ?? r.state_key ?? "—")}</td>
                  <td className="mono">{String(p.action ?? r.action ?? "—")}</td>
                  <td className="mono">{fmt(r.reward as number)}</td>
                  <td><StatusRow exp={r} /></td>
                  <td className="mono faint">{fmt(r.created_at as number, 1)}</td>
                  <td className="mono faint">{String(r.tag ?? "")}{Number(r.occurrences ?? 1) > 1 ? ` ×${r.occurrences}` : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="faint" style={{ padding: "8px 12px", fontSize: 11 }}>
          {String(data.count ?? 0)} shown of {String(data.total ?? "?")} stored records · click a row for full provenance
        </div>
      </div>
    );
  }
  if (tab === "semantic") {
    const facts = (data.facts as Array<Record<string, unknown>>) ?? [];
    const contradictions = (data.contradictions as Array<Record<string, unknown>>) ?? [];
    return (
      <div className="col" style={{ gap: 12 }}>
        {contradictions.length > 0 && (
          <div className="notice">
            <span className="ic">⚠</span>
            <span>{contradictions.length} contradiction group(s) detected — rival claims about the same subject+predicate</span>
          </div>
        )}
        <div className="tbl-wrap scroll-y" style={{ maxHeight: 420 }}>
          <table className="tbl">
            <thead><tr><th>subject</th><th>predicate</th><th>object</th><th>confidence</th><th>validation</th><th>evidence</th><th>origin</th></tr></thead>
            <tbody>
              {facts.map((f, i) => (
                <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(f)}>
                  <td className="mono">{String(f.subject)}</td>
                  <td className="mono">{String(f.predicate)}</td>
                  <td className="mono">{String(f.object)}</td>
                  <td className="mono">{fmt(f.confidence as number, 3)}</td>
                  <td><Badge tone={VALIDATION_TONE[String(f.validation_status)] ?? "amber"}>{String(f.validation_status)}</Badge></td>
                  <td className="mono">{String(f.evidence_count ?? 0)}</td>
                  <td className="faint">{String(f.origin ?? "—")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="faint" style={{ fontSize: 11 }}>
          Facts are created by the Brain's consolidation from verified experience only
          (β-posterior lower bound confidence). Superseded/contradicted facts stay in history —
          nothing is silently rewritten.
        </p>
      </div>
    );
  }
  if (tab === "associations") {
    const edges = (data.edges as Array<Record<string, unknown>>) ?? [];
    const maxW = Math.max(0.0001, ...edges.map((e) => Number(e.weight ?? 0)));
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th className="mono">src</th><th className="mono">dst</th><th>kind</th><th>weight</th><th>support</th></tr></thead>
          <tbody>
            {edges.map((e, i) => (
              <tr key={i}>
                <td className="mono">{String(e.src_id)}</td>
                <td className="mono">{String(e.dst_id)}</td>
                <td className="faint">{String(e.kind)}</td>
                <td style={{ minWidth: 120 }}>
                  <div className="progress"><div className="bar" style={{ width: `${(Number(e.weight) / maxW) * 100}%` }} /></div>
                </td>
                <td className="mono">{String(e.support ?? "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="faint" style={{ padding: "8px 12px", fontSize: 11 }}>
          Hebbian co-occurrence edges built by the loop (TD-17 repair: consecutive experience pairs).
          Associations carry weight/support — deliberately no confidence field in the Brain.
        </div>
      </div>
    );
  }
  if (tab === "working") {
    const items = (data.items as Array<Record<string, unknown>>) ?? [];
    return (
      <div className="col" style={{ gap: 8 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <Badge>capacity {String(data.capacity ?? "?")}</Badge>
          <Badge>pushed {String((data.stats as Record<string, number> | undefined)?.pushed ?? 0)}</Badge>
          <Badge>evicted {String((data.stats as Record<string, number> | undefined)?.evicted ?? 0)}</Badge>
        </div>
        {items.length === 0 ? <Empty>empty</Empty> : items.map((it, i) => (
          <div key={i} className="row spread" style={{ borderBottom: "1px solid var(--line-1)", paddingBottom: 6 }}>
            <span className="mono-val" style={{ fontSize: 11 }}>{JSON.stringify(it.content)}</span>
            <span className="faint mono" style={{ fontSize: 10.5 }}>salience {fmt(it.salience as number, 2)}</span>
          </div>
        ))}
      </div>
    );
  }
  if (tab === "routines") {
    const rs = (data.routines as Array<Record<string, unknown>>) ?? [];
    if (rs.length === 0) {
      return <Empty>No routines yet — the discovery pipeline needs validated multi-step behavior
        before the registry records anything (confidence-gated by the Brain).</Empty>;
    }
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th className="mono">routine</th><th>status</th><th>support</th><th>success</th><th className="mono">confidence</th></tr></thead>
          <tbody>
            {rs.map((r, i) => (
              <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(r)}>
                <td className="mono">{String(r.routine_id)}</td>
                <td><Badge tone={String(r.status) === "active" ? "ok" : "amber"}>{String(r.status)}</Badge></td>
                <td className="mono">{String(r.support)}</td>
                <td className="mono">{fmt(Number(r.success_rate ?? 0) * 100, 1)}%</td>
                <td className="mono">{fmt((r.confidence as number) ?? null, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="faint" style={{ padding: "8px 12px", fontSize: 11 }}>
          Wilson lower-bound confidence × support factor — a statistical bound, never a feeling.
        </div>
      </div>
    );
  }
  if (tab === "skills") {
    const sk = (data.skills as Array<Record<string, unknown>>) ?? [];
    if (sk.length === 0) return <Empty>No skills saved yet (procedural memory is written by explicit skill-saving runs).</Empty>;
    return (
      <div className="col" style={{ gap: 8 }}>
        {sk.map((s, i) => (
          <div key={i} className="panel" style={{ padding: 10 }}>
            <KvList pairs={[
              ["name", String(s.name)],
              ["version", String(s.version)],
              ["dependencies", JSON.stringify(s.dependencies ?? [])],
            ]} />
          </div>
        ))}
      </div>
    );
  }
  const hist = (data.history as Array<Record<string, unknown>>) ?? [];
  return (
    <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
      <table className="tbl">
        <thead><tr><th className="mono">ts</th><th>action</th><th>facts</th><th>detail</th></tr></thead>
        <tbody>
          {hist.map((h, i) => (
            <tr key={i}>
              <td className="mono faint">{fmt(h.ts as number, 1)}</td>
              <td className="mono">{String(h.action)}</td>
              <td className="mono">{Array.isArray(h.fact_ids) ? h.fact_ids.length : 0} fact(s)</td>
              <td className="faint mono" style={{ fontSize: 10.5 }}>{JSON.stringify(h.detail).slice(0, 80)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hist.length === 0 && <Empty>No consolidation cycles recorded yet.</Empty>}
    </div>
  );
}

function DemoMemory({ tab, demo, onInspect }: {
  tab: string;
  demo: ReturnType<typeof useApp>["demo"];
  onInspect: (d: Record<string, unknown>) => void;
}): JSX.Element {
  if (!demo?.memory_final) return <Empty>demo dataset without a recorded memory snapshot</Empty>;
  const mf = demo.memory_final;
  if (tab === "semantic") {
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th>subject</th><th>predicate</th><th>object</th><th>confidence</th><th>validation</th><th>evidence</th></tr></thead>
          <tbody>
            {mf.semantic_facts_sample.map((f, i) => (
              <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(f)}>
                <td className="mono">{String(f.subject)}</td>
                <td className="mono">{String(f.predicate)}</td>
                <td className="mono">{String(f.object)}</td>
                <td className="mono">{fmt(f.confidence as number, 3)}</td>
                <td><Badge tone={VALIDATION_TONE[String(f.validation_status)] ?? "amber"}>{String(f.validation_status)}</Badge></td>
                <td className="mono">{String(f.evidence_count ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {mf.semantic_facts_sample.length === 0 && <Empty>the recorded run produced no consolidated facts yet</Empty>}
      </div>
    );
  }
  if (tab === "episodic") {
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th>tag</th><th>state/action</th><th>reward</th><th>status</th><th>origin</th></tr></thead>
          <tbody>
            {mf.episodic_sample.map((r, i) => {
              let p: Record<string, unknown> = {};
              try { p = JSON.parse(String(r.payload)) as Record<string, unknown>; } catch { /* ignore */ }
              return (
                <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(r)}>
                  <td className="mono">{String(r.tag)}</td>
                  <td className="mono">{String(p.state ?? "—")}/{String(p.action ?? "—")}</td>
                  <td className="mono">{fmt(r.reward as number)}</td>
                  <td><StatusRow exp={r} /></td>
                  <td className="faint">{String(r.origin)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }
  if (tab === "associations") {
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th className="mono">src</th><th className="mono">dst</th><th>kind</th><th className="mono">weight</th></tr></thead>
          <tbody>
            {mf.association_sample.map((e, i) => (
              <tr key={i}>
                <td className="mono">{String(e.src_id)}</td>
                <td className="mono">{String(e.dst_id)}</td>
                <td className="faint">{String(e.kind)}</td>
                <td className="mono">{fmt(e.weight as number, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (tab === "routines") {
    if (mf.routines.length === 0) return <Empty>the recorded run produced no registered routines</Empty>;
    return (
      <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
        <table className="tbl">
          <thead><tr><th className="mono">routine</th><th>status</th><th>support</th><th>success</th></tr></thead>
          <tbody>
            {mf.routines.map((r, i) => (
              <tr key={i} style={{ cursor: "pointer" }} onClick={() => onInspect(r)}>
                <td className="mono">{String(r.routine_id)}</td>
                <td><Badge tone={String(r.status) === "active" ? "ok" : "amber"}>{String(r.status)}</Badge></td>
                <td className="mono">{String(r.occurrences)}</td>
                <td className="mono">{fmt(Number(r.successes ?? 0) / Math.max(1, Number(r.occurrences ?? 1)) * 100, 1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (tab === "skills") return <Empty>skills view requires a live session (REAL mode)</Empty>;
  return (
    <div className="tbl-wrap scroll-y" style={{ maxHeight: 460 }}>
      <table className="tbl">
        <thead><tr><th className="mono">ts</th><th>action</th><th>facts</th></tr></thead>
        <tbody>
          {mf.consolidation_history.map((h, i) => (
            <tr key={i}>
              <td className="mono faint">{fmt(h.ts as number, 1)}</td>
              <td className="mono">{String(h.action)}</td>
              <td className="mono">{Array.isArray(h.fact_ids) ? h.fact_ids.length : 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {mf.consolidation_history.length === 0 && <Empty>no consolidation cycles recorded</Empty>}
    </div>
  );
}
