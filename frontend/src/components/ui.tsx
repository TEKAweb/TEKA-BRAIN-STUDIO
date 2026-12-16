// Design-system primitives for TEKA-BRAIN Studio.
import { Fragment, type ReactNode } from "react";

export function Panel({ title, right, children, className, bodyClass, sub }: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  sub?: ReactNode;
}): JSX.Element {
  return (
    <section className={`panel ${className ?? ""}`}>
      {title !== undefined && (
        <header className="panel-head">
          <div>
            <div className="panel-title">{title}</div>
            {sub !== undefined && <div className="faint" style={{ fontSize: 11 }}>{sub}</div>}
          </div>
          <div className="row" style={{ marginLeft: "auto" }}>{right}</div>
        </header>
      )}
      <div className={`panel-body ${bodyClass ?? ""}`}>{children}</div>
    </section>
  );
}

export function Badge({ tone, pulse, children, title }: {
  tone?: "blue" | "amber" | "ok" | "err" | "violet";
  pulse?: boolean;
  children: ReactNode;
  title?: string;
}): JSX.Element {
  return (
    <span className={`badge ${tone ?? ""}`} title={title}>
      <span className={`dot ${pulse ? "pulse" : ""}`} />
      {children}
    </span>
  );
}

export function ModeBadge({ mode }: { mode: "real" | "demo" }): JSX.Element {
  return mode === "real"
    ? <Badge tone="ok" pulse title="Connected to a real TEKA-BRAIN execution">REAL</Badge>
    : <Badge tone="amber" title="Recorded demonstration data — not live execution">DEMO</Badge>;
}

export function Stat({ k, v, s, tone }: {
  k: string; v: ReactNode; s?: ReactNode; tone?: "blue" | "amber";
}): JSX.Element {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {s !== undefined && <div className="s">{s}</div>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <label className={`switch ${disabled ? "faint" : ""}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="track" aria-hidden="true" />
      <span className="lbl">{label}</span>
    </label>
  );
}

export function Tabs({ tabs, active, onChange }: {
  tabs: Array<{ id: string; label: string; count?: number }>;
  active: string;
  onChange: (id: string) => void;
}): JSX.Element {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === active}
          className={`tab ${t.id === active ? "active" : ""}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.count !== undefined && <span className="faint" style={{ marginLeft: 6 }}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Unavailable({ what, why }: { what: string; why?: string }): JSX.Element {
  return (
    <div className="row" style={{ gap: 8, opacity: 0.75 }}>
      <Badge tone="amber">unavailable</Badge>
      <span className="muted" style={{ fontSize: 12.5 }}>
        {what}
        {why ? ` — ${why}` : ""}
      </span>
    </div>
  );
}

export function JsonView({ value, max = 300 }: { value: unknown; max?: number }): JSX.Element {
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "null";
  } catch {
    text = String(value);
  }
  if (text.length > 8000) text = text.slice(0, 8000) + " …";
  return <pre className="json-box" style={{ maxHeight: max }}>{text}</pre>;
}

export function KvList({ pairs }: { pairs: Array<[string, ReactNode]> }): JSX.Element {
  return (
    <dl className="kv">
      {pairs.map(([k, v], i) => (
        <Fragment key={`${k}-${i}`}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

export function Spinner({ label }: { label?: string }): JSX.Element {
  return (
    <span className="row" style={{ gap: 8, color: "var(--tx-2)", fontSize: 12.5 }}>
      <span className="spin" aria-hidden="true">◌</span>
      {label ?? "working…"}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }): JSX.Element {
  return <div className="faint" style={{ fontSize: 12.5, padding: "10px 2px" }}>{children}</div>;
}

export function Drawer({ open, onClose, title, children }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
}): JSX.Element | null {
  if (!open) return null;
  return (
    <div className="drawer-mask" onClick={onClose}>
      <aside
        className="drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : "detail"}
      >
        <div className="spread" style={{ marginBottom: 16 }}>
          <h3 style={{ fontSize: 15 }}>{title}</h3>
          <button className="btn small" onClick={onClose}>close</button>
        </div>
        <div className="col" style={{ gap: 14 }}>{children}</div>
      </aside>
    </div>
  );
}

export function fmt(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(digits);
}

export function Sparkline({ values, width = 220, height = 40, tone = "var(--blue)", fillArea = true }: {
  values: number[];
  width?: number;
  height?: number;
  tone?: string;
  fillArea?: boolean;
}): JSX.Element {
  if (values.length < 2) {
    return <svg width={width} height={height} aria-hidden="true" />;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * (width - 2) + 1;
    const y = height - 3 - ((v - min) / span) * (height - 6);
    return [x, y] as const;
  });
  const path = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${path} L${pts[pts.length - 1]![0].toFixed(1)},${height} L${pts[0]![0].toFixed(1)},${height} Z`;
  return (
    <svg width={width} height={height} role="img" aria-label="trend">
      {fillArea && <path d={area} fill={tone} opacity={0.12} />}
      <path d={path} fill="none" stroke={tone} strokeWidth="1.6" />
      <circle cx={pts[pts.length - 1]![0]} cy={pts[pts.length - 1]![1]} r="2.4" fill={tone} />
    </svg>
  );
}

export function Bar({ ratio, tone = "var(--blue)", height = 6 }: {
  ratio: number; tone?: string; height?: number;
}): JSX.Element {
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <div className="progress" style={{ height }}>
      <div className={`bar ${tone === "var(--amber)" ? "amber" : ""}`} style={{ width: `${pct}%`, background: tone }} />
    </div>
  );
}

export function srcTone(source: string): "blue" | "amber" | "ok" | "violet" | undefined {
  if (source.startsWith("plan_routine") || source.startsWith("plan_policy")) return "ok";
  if (source.includes("arbitration")) return "violet";
  if (source.includes("fact") || source.includes("assoc")) return "amber";
  if (source.includes("explore") || source.includes("fallback") || source.includes("wm_")) return "blue";
  return undefined;
}

/** Stream reliability bar (mission 3.2): live WS status, drop notices, and
 * server-initiated close — every degraded state is announced, never silent.
 * Renders null when everything is healthy. */
export function StreamStatusBar({ wsStatus, dropped, closedNote }: {
  wsStatus: "off" | "connecting" | "live" | "down";
  dropped: { dropped: number; resumeFrom: number } | null;
  closedNote: string | null;
}): JSX.Element | null {
  if (wsStatus === "live" && !dropped && !closedNote) return null;
  return (
    <div className="row wrap" style={{ gap: 8, alignItems: "center" }} role="status">
      {wsStatus !== "live" && (
        <Badge
          tone={wsStatus === "down" ? "amber" : "blue"}
          pulse={wsStatus === "connecting"}
          title="The WebSocket is best-effort; REST step/episode responses carry the same events."
        >
          {wsStatus === "connecting" ? "stream connecting…"
            : wsStatus === "down" ? "stream offline — REST sync active (reconnecting…)"
            : "stream off"}
        </Badge>
      )}
      {dropped !== null && (
        <Badge
          tone="amber"
          title={`The server dropped ${dropped.dropped} frames for this slow client. They were re-fetched via the REST events endpoint (resume_from_seq=${dropped.resumeFrom}); the session JSONL file always keeps the complete record.`}
        >
          ⚠ {dropped.dropped} events dropped for this client — recovered via REST (resume from seq {dropped.resumeFrom}); full record in session JSONL
        </Badge>
      )}
      {closedNote !== null && <Badge tone="amber">{closedNote}</Badge>}
    </div>
  );
}
