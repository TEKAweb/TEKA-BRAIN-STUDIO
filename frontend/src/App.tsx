import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { HashRouter } from "react-router-dom";
import { ModeBadge, Badge } from "./components/ui";
import { useApp, useSession } from "./state/app";
import OverviewPage from "./modules/overview/OverviewPage";
import LiveCognitionPage from "./modules/live/LiveCognitionPage";
import MemoryExplorerPage from "./modules/memory/MemoryExplorerPage";
import DecisionInspectorPage from "./modules/decisions/DecisionInspectorPage";
import GridWorldPage from "./modules/gridworld/GridWorldPage";
import ExperimentLabPage from "./modules/experiments/ExperimentLabPage";
import EventTimelinePage from "./modules/timeline/EventTimelinePage";
import DeveloperDocsPage from "./modules/docs/DeveloperDocsPage";
import SettingsPage from "./modules/settings/SettingsPage";

const NAV: Array<{ to: string; label: string; ico: string; section: string }> = [
  { to: "/", label: "Overview", ico: "◈", section: "studio" },
  { to: "/live", label: "Live Cognition", ico: "◉", section: "observe" },
  { to: "/gridworld", label: "GridWorld", ico: "▦", section: "observe" },
  { to: "/memory", label: "Memory Explorer", ico: "☰", section: "inspect" },
  { to: "/decisions", label: "Decision Inspector", ico: "⚖", section: "inspect" },
  { to: "/timeline", label: "Event Timeline", ico: "⏱", section: "inspect" },
  { to: "/experiments", label: "Experiment Lab", ico: "⌬", section: "research" },
  { to: "/docs", label: "Developer Docs", ico: "⌘", section: "develop" },
  { to: "/settings", label: "Settings", ico: "⚙", section: "develop" },
];

const TITLES: Record<string, string> = Object.fromEntries(NAV.map((n) => [n.to, n.label]));

function Shell(): JSX.Element {
  const { mode, caps } = useApp();
  const { state, step, play, pause } = useSession();
  const loc = useLocation();
  const title = TITLES[loc.pathname] ?? "TEKA-BRAIN Studio";

  // keyboard shortcut: space = play/pause (single-step via the on-screen buttons)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
          tag === "BUTTON" || tag === "A" || el?.isContentEditable) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (state.playing) pause(); else void step(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.playing, step, play, pause]);

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="primary">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true" />
          <div>
            <div className="brand-name">TEKA-BRAIN Studio</div>
            <div className="brand-sub">see the cognition</div>
          </div>
        </div>
        {["studio", "observe", "inspect", "research", "develop"].map((sec) => (
          <div key={sec} style={{ width: "100%" }}>
            <div className="nav-section">{sec}</div>
            {NAV.filter((n) => n.section === sec).map((n) => (
              <NavLink key={n.to} to={n.to} end={n.to === "/"}
                className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
                <span className="ico" aria-hidden="true">{n.ico}</span>
                {n.label}
              </NavLink>
            ))}
          </div>
        ))}
        <div style={{ marginTop: "auto", padding: "14px 8px 4px" }}>
          <div className="faint" style={{ fontSize: 10.5, lineHeight: 1.6 }}>
            adapter targets teka_brain
            {caps?.brain_version ? ` ${caps.brain_version}` : ""}
            <br />event contract v0.1 (experimental)
          </div>
        </div>
      </nav>

      <div className="main">
        <header className="topbar">
          <span className="page-title">{title}</span>
          <div className="spacer" />
          <ModeBadge mode={mode} />
          {mode === "demo" && (
            <Badge tone="amber" title="Recorded demonstration dataset — a real TEKA-BRAIN run captured earlier">
              recorded dataset
            </Badge>
          )}
          {state.error && <Badge tone="err">error</Badge>}
        </header>
        <main className="content">
          <div className="content-inner">
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/live" element={<LiveCognitionPage />} />
              <Route path="/gridworld" element={<GridWorldPage />} />
              <Route path="/memory" element={<MemoryExplorerPage />} />
              <Route path="/decisions" element={<DecisionInspectorPage />} />
              <Route path="/timeline" element={<EventTimelinePage />} />
              <Route path="/experiments" element={<ExperimentLabPage />} />
              <Route path="/docs" element={<DeveloperDocsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<OverviewPage />} />
            </Routes>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App(): JSX.Element {
  return (
    <HashRouter>
      <Shell />
    </HashRouter>
  );
}
