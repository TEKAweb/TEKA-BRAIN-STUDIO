// App state: capabilities, theme, mode, and the active session controller
// (REAL = live Brain session, DEMO = playback of the recorded dataset).
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import { api, wsUrl } from "../api/client";
import type {
  Capabilities, DemoDataset, Envelope, EpisodeSummary, SessionConfig, SessionSnapshot,
  StreamTruncatedData,
} from "../types";

const MAX_EVENTS = 4000;

export type Mode = "real" | "demo";
export type WsStatus = "off" | "connecting" | "live" | "down";

export interface AppSettings {
  theme: "dark" | "light";
  preferDemo: boolean;
}

interface AppState {
  caps: Capabilities | null;
  capsError: string | null;
  settings: AppSettings;
  mode: Mode;
  setSettings: (patch: Partial<AppSettings>) => void;
  demo: DemoDataset | null;
}

const AppCtx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error("useApp outside provider");
  return ctx;
}

export function AppProvider({ children }: { children: ReactNode }): JSX.Element {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [capsError, setCapsError] = useState<string | null>(null);
  const [demo, setDemo] = useState<DemoDataset | null>(null);
  const [settings, setSettingsState] = useState<AppSettings>(() => {
    const saved = localStorage.getItem("teka-studio-settings");
    if (saved) {
      try { return JSON.parse(saved) as AppSettings; } catch { /* ignore */ }
    }
    return { theme: "dark", preferDemo: false };
  });

  useEffect(() => {
    api.capabilities().then(setCaps).catch((e) => setCapsError(String(e)));
    api.demoDataset().then(setDemo).catch(() => setDemo(null));
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    localStorage.setItem("teka-studio-settings", JSON.stringify(settings));
  }, [settings]);

  const setSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettingsState((s) => ({ ...s, ...patch }));
  }, []);

  const mode: Mode = caps === null
    ? "demo"
    : caps.brain_available && !settings.preferDemo ? "real" : "demo";

  const value = useMemo<AppState>(
    () => ({ caps, capsError, settings, mode, setSettings, demo }),
    [caps, capsError, settings, mode, setSettings, demo],
  );
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

// ---------------------------------------------------------------------------
// Session controller
// ---------------------------------------------------------------------------
export interface SessionState {
  mode: Mode;
  sessionId: string | null;
  snapshot: SessionSnapshot | null;
  events: Envelope[];
  lastSeq: number;
  playing: boolean;
  busy: boolean;
  error: string | null;
  // --- stream reliability (mission 3.2) ---
  wsStatus: WsStatus;
  /** non-null when the server reported dropped frames for this client */
  droppedNotice: { dropped: number; resumeFrom: number } | null;
  /** non-null after the server sent session.closed */
  closedNote: string | null;
}

interface SessionApi {
  state: SessionState;
  createSession: (cfg: Partial<SessionConfig>) => Promise<void>;
  step: (n: number) => Promise<void>;
  play: () => void;
  pause: () => void;
  runEpisode: () => Promise<void>;
  runTrials: (n: number) => Promise<void>;
  reset: (keepMemory: boolean) => Promise<void>;
  clearError: () => void;
}

const SessionCtx = createContext<SessionApi | null>(null);

export function useSession(): SessionApi {
  const ctx = useContext(SessionCtx);
  if (!ctx) throw new Error("useSession outside provider");
  return ctx;
}

/** Merge a batch of envelopes, deduplicating by seq (WS + REST double-delivery).
 * Control frames (seq: null) never enter the event list. */
function mergeEvents(prev: Envelope[], batch: Envelope[]): Envelope[] {
  const live = batch.filter((e) => typeof e.seq === "number");
  if (live.length === 0) return prev;
  const maxPrev = prev.length ? prev[prev.length - 1]!.seq! : 0;
  const fresh = live.filter((e) => (e.seq as number) > maxPrev);
  const merged = [...prev, ...fresh];
  return merged.length > MAX_EVENTS ? merged.slice(merged.length - MAX_EVENTS) : merged;
}

function defaultConfig(mode: Mode): Partial<SessionConfig> {
  return mode === "demo"
    ? {}
    : { wall_layout: "classic", seed: 20260314, max_steps: 200 };
}

export function SessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const { mode, demo } = useApp();
  const [state, setState] = useState<SessionState>({
    mode, sessionId: null, snapshot: null, events: [], lastSeq: 0,
    playing: false, busy: false, error: null,
    wsStatus: "off", droppedNotice: null, closedNote: null,
  });
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const reconnectTimer = useRef<number | null>(null);
  const serverClosedRef = useRef(false);
  const playTimer = useRef<number | null>(null);
  const demoCursor = useRef(0);
  const demoReturn = useRef(0);
  const demoSteps = useRef(0);
  const demoEpisodes = useRef(0);
  const demoEpisodeIdx = useRef(0);
  const demoLastAction = useRef<number | null>(null);
  const demoLastEnv = useRef<{ pos: [number, number]; steps: number } | null>(null);

  // reset everything when the mode changes
  useEffect(() => {
    setState({
      mode, sessionId: null, snapshot: null, events: [], lastSeq: 0,
      playing: false, busy: false, error: null,
      wsStatus: "off", droppedNotice: null, closedNote: null,
    });
    lastSeqRef.current = 0;
    serverClosedRef.current = false;
    if (reconnectTimer.current !== null) {
      window.clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    demoCursor.current = 0;
    demoReturn.current = 0;
    demoSteps.current = 0;
    demoEpisodes.current = 0;
    demoEpisodeIdx.current = 0;
    demoLastAction.current = null;
    demoLastEnv.current = null;
    if (playTimer.current !== null) {
      window.clearInterval(playTimer.current);
      playTimer.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null; // null FIRST so onclose never schedules a reconnect
    ws?.close();
  }, [mode]);

  // unmount: stop timers, close the socket (no reconnect from a dead page)
  useEffect(() => () => {
    if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current);
    const ws = wsRef.current;
    wsRef.current = null;
    ws?.close();
  }, []);

  const patch = useCallback((p: Partial<SessionState>) => {
    setState((s) => ({ ...s, ...p }));
  }, []);

  const stopPlay = useCallback(() => {
    if (playTimer.current !== null) {
      window.clearInterval(playTimer.current);
      playTimer.current = null;
    }
    patch({ playing: false });
  }, [patch]);

  // ------------------------------ DEMO controller ------------------------------
  const demoSnapshot = useCallback((): SessionSnapshot | null => {
    if (!demo?.meta) return null;
    const created = demo.events?.find((e) => e.kind === "session.created");
    const envCreated = (created?.data as { env?: Record<string, unknown> } | undefined)?.env;
    const lastStep = [...(demo.events ?? [])]
      .slice(0, demoCursor.current)
      .reverse()
      .find((e) => e.kind === "cognitive.step");
    const mem = (lastStep?.data as { memory_after?: Record<string, number> } | undefined)
      ?.memory_after ?? demo.memory_final?.counts;
    const cfg = demo.meta.config;
    const pos = (demoLastEnv.current?.pos ?? envCreated?.start ?? [0, 0]) as [number, number];
    const memoryCounts = mem as
      | { episodic_total: number; semantic_active: number; association_edges: number; wm_size: number }
      | undefined;
    return {
      session_id: "demo-dataset",
      mode: "demo",
      created_at: demo.meta.generated_at,
      brain_version: demo.meta.brain_version,
      brain_release: demo.meta.brain_release,
      config: cfg,
      agent: demo.meta.agent,
      env: {
        rows: envCreated?.rows as number ?? 9,
        cols: envCreated?.cols as number ?? 9,
        walls: envCreated?.walls as Array<[number, number]> ?? [],
        start: envCreated?.start as [number, number] ?? [0, 0],
        goal: envCreated?.goal as [number, number] ?? [8, 8],
        pos,
        steps: demoLastEnv.current?.steps ?? 0,
        wall_layout: demo.meta.wall_layout,
        slip_prob: cfg.slip_prob,
        step_reward: cfg.step_reward,
        goal_reward: cfg.goal_reward,
        max_steps: cfg.max_steps,
      },
      optimal_path_length: demo.meta.optimal_path_length,
      episode: {
        index: demoEpisodeIdx.current,
        step_idx: demoLastEnv.current?.steps ?? 0,
        in_episode: true,
        total_return: Math.round(demoReturn.current * 1000) / 1000,
        last_action: demoLastAction.current,
      },
      counters: { steps_total: demoSteps.current, episodes_done: demoEpisodes.current },
      stage_stats: demo.stage_stats_final ?? {},
      decision_counts: demo.decision_source_counts ?? {},
      memory: memoryCounts ?? { episodic_total: 0, semantic_active: 0, association_edges: 0, wm_size: 0 },
      contract_version: "0.1.0",
    };
  }, [demo]);

  const demoStep = useCallback(async (n: number): Promise<void> => {
    if (!demo?.events) return;
    const evs = demo.events;
    const accepted: Envelope[] = [];
    let acceptedSteps = 0;
    let i = demoCursor.current;
    while (i < evs.length && acceptedSteps < n) {
      const ev = evs[i]!;
      accepted.push(ev);
      if (ev.kind === "cognitive.step") {
        acceptedSteps++;
        const d = ev.data as { step_result: { reward: number }; decision?: { action: number } | null; env?: { pos: [number, number]; steps: number } };
        demoReturn.current += d.step_result.reward;
        demoSteps.current++;
        demoLastAction.current = d.decision ? d.decision.action : null;
        if (d.env) demoLastEnv.current = { pos: d.env.pos, steps: d.env.steps };
      } else if (ev.kind === "episode.started") {
        demoEpisodeIdx.current = ev.episode ?? demoEpisodeIdx.current;
      } else if (ev.kind === "episode.finished") {
        demoEpisodes.current++;
      }
      i++;
    }
    demoCursor.current = i;
    patch({ events: mergeEvents(state.events, accepted), lastSeq: demoCursor.current });
  }, [demo, patch, state.events]);

  // ------------------------------ REAL controller ------------------------------
  const MAX_WS_ATTEMPTS = 5;

  const openWs = useCallback((sessionId: string, sinceSeq: number, attempt = 0) => {
    if (reconnectTimer.current !== null) {
      window.clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    const prev = wsRef.current;
    wsRef.current = null;
    prev?.close();
    patch({ wsStatus: attempt === 0 ? "connecting" : "down" });
    try {
      const ws = new WebSocket(wsUrl(sessionId, sinceSeq));
      ws.onopen = () => {
        if (wsRef.current === ws) patch({ wsStatus: "live" });
      };
      ws.onmessage = (m) => {
        try {
          const ev = JSON.parse(m.data as string) as Envelope;
          if (ev.kind === "stream.synced" || ev.kind === "stream.ping") return;
          if (ev.kind === "stream.truncated") {
            const d = ev.data as unknown as StreamTruncatedData;
            // honest recovery: backfill everything we missed via REST, then
            // show the notice so the drop is never invisible
            void (async () => {
              let maxSeq = 0;
              try {
                const res = await api.events(sessionId, Math.max(0, d.resume_from_seq - 1), 2000);
                const lastEv = res.events[res.events.length - 1];
                maxSeq = lastEv && typeof lastEv.seq === "number" ? lastEv.seq : 0;
                setState((s) => ({ ...s, events: mergeEvents(s.events, res.events) }));
              } catch { /* re-sync failed; the notice still surfaces */ }
              if (maxSeq > lastSeqRef.current) lastSeqRef.current = maxSeq;
              setState((s) => ({
                ...s,
                droppedNotice: { dropped: d.dropped_total, resumeFrom: d.resume_from_seq },
              }));
            })();
            return;
          }
          if (ev.kind === "session.closed") {
            serverClosedRef.current = true;
            setState((s) => ({ ...s, closedNote: "session closed by server — stream ended" }));
            return;
          }
          if (ev.seq !== null) {
            const seq = ev.seq; // narrowed copy (TS loses narrowing in closures)
            lastSeqRef.current = seq;
            setState((s) => ({ ...s, events: mergeEvents(s.events, [ev]), lastSeq: seq }));
          }
        } catch { /* ignore malformed frame */ }
      };
      ws.onclose = () => {
        if (wsRef.current !== ws) return; // superseded or manual close
        wsRef.current = null;
        if (serverClosedRef.current) {
          patch({ wsStatus: "off" });
          return;
        }
        if (attempt < MAX_WS_ATTEMPTS) {
          patch({ wsStatus: "down" });
          const delay = Math.min(500 * 2 ** attempt, 8000);
          reconnectTimer.current = window.setTimeout(
            () => openWs(sessionId, lastSeqRef.current, attempt + 1), delay);
        } else {
          // WS is best-effort: REST step/episode responses carry the same
          // events, so degradation is announced, not silent.
          patch({
            wsStatus: "down",
            error: "live stream unavailable after 5 attempts — data still flows via REST; actions will re-sync events",
          });
        }
      };
      wsRef.current = ws;
    } catch { /* WS optional — REST responses carry the same events */ }
  }, [patch]);

  const createSession = useCallback(async (cfg: Partial<SessionConfig>) => {
    patch({ busy: true, error: null, playing: false });
    try {
      if (mode === "demo") {
        demoCursor.current = 0;
        demoReturn.current = 0;
        demoSteps.current = 0;
        demoEpisodes.current = 0;
        demoEpisodeIdx.current = 0;
        demoLastAction.current = null;
        demoLastEnv.current = null;
        patch({
          sessionId: "demo-dataset",
          snapshot: null,
          events: [],
          lastSeq: 0,
          busy: false,
        });
        const snap = demoSnapshot();
        patch({ snapshot: snap });
        if (demo?.events) await demoStep(1);
      } else {
        const merged = { ...defaultConfig(mode), ...cfg };
        const snap = await api.createSession(merged);
        serverClosedRef.current = false;
        lastSeqRef.current = 0;
        setState((s) => ({
          ...s,
          sessionId: snap.session_id, snapshot: snap, events: [], lastSeq: 0,
          busy: false, droppedNotice: null, closedNote: null, wsStatus: "connecting",
        }));
        openWs(snap.session_id, 0);
      }
    } catch (e) {
      patch({ busy: false, error: String(e) });
    }
  }, [mode, openWs, patch, demo, demoSnapshot, demoStep]);

  const step = useCallback(async (n: number) => {
    if (mode === "demo") {
      await demoStep(n);
      patch({ snapshot: demoSnapshot() });
      return;
    }
    if (!state.sessionId) return;
    patch({ busy: true });
    try {
      const out = await api.step(state.sessionId, n);
      setState((s) => ({
        ...s,
        events: mergeEvents(s.events, out.events),
        snapshot: out.snapshot,
        busy: false,
        lastSeq: out.snapshot ? s.lastSeq : s.lastSeq,
      }));
    } catch (e) {
      patch({ busy: false, error: String(e) });
    }
  }, [mode, state.sessionId, patch, demoStep, demoSnapshot]);

  const runEpisode = useCallback(async () => {
    if (mode === "demo") {
      // advance through the next episode boundary in 200-step chunks
      for (let i = 0; i < 400; i++) {
        const before = demoEpisodes.current;
        await demoStep(1);
        if (demoEpisodes.current > before) break;
        if (demoCursor.current >= (demo?.events?.length ?? 0)) break;
      }
      patch({ snapshot: demoSnapshot() });
      return;
    }
    if (!state.sessionId) return;
    patch({ busy: true });
    try {
      const out = await api.runEpisode(state.sessionId);
      setState((s) => ({
        ...s,
        events: mergeEvents(s.events, out.events ?? []),
        snapshot: out.snapshot, busy: false,
      }));
    } catch (e) {
      patch({ busy: false, error: String(e) });
    }
  }, [mode, state.sessionId, patch, demoStep, demo, demoSnapshot]);

  const runTrials = useCallback(async (n: number) => {
    if (!state.sessionId || mode !== "real") return;
    patch({ busy: true });
    try {
      const out = await api.runTrials(state.sessionId, n);
      setState((s) => ({
        ...s,
        events: mergeEvents(s.events, out.events ?? []),
        snapshot: out.snapshot, busy: false,
      }));
    } catch (e) {
      patch({ busy: false, error: String(e) });
    }
  }, [mode, state.sessionId, patch]);

  const reset = useCallback(async (keepMemory: boolean) => {
    stopPlay();
    if (mode === "demo") {
      demoCursor.current = 0;
      demoReturn.current = 0;
      demoSteps.current = 0;
      demoEpisodes.current = 0;
      demoEpisodeIdx.current = 0;
      demoLastAction.current = null;
      demoLastEnv.current = null;
      patch({ events: [], lastSeq: 0, snapshot: null });
      await demoStep(1);
      patch({ snapshot: demoSnapshot() });
      return;
    }
    if (!state.sessionId) return;
    patch({ busy: true });
    try {
      const out = await api.reset(state.sessionId, keepMemory);
      patch({ snapshot: out.snapshot, busy: false });
    } catch (e) {
      patch({ busy: false, error: String(e) });
    }
  }, [mode, state.sessionId, patch, stopPlay, demoStep, demoSnapshot]);

  const play = useCallback(() => {
    if (playTimer.current !== null) return;
    patch({ playing: true });
    playTimer.current = window.setInterval(() => {
      void step(1);
    }, 160);
  }, [patch, step]);

  const pause = useCallback(() => stopPlay(), [stopPlay]);

  // auto-create the demo session on first load / mode change
  useEffect(() => {
    if (state.sessionId === null && !state.busy) {
      void createSession(defaultConfig(mode));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, demo]);

  const clearError = useCallback(() => patch({ error: null }), [patch]);

  const apiValue = useMemo<SessionApi>(
    () => ({ state, createSession, step, play, pause, runEpisode, runTrials, reset, clearError }),
    [state, createSession, step, play, pause, runEpisode, runTrials, reset, clearError],
  );

  return <SessionCtx.Provider value={apiValue}>{children}</SessionCtx.Provider>;
}

/** Convenience selectors. */
export function useSteps(): Array<Envelope & { data: Record<string, unknown> }> {
  const { state } = useSession();
  return state.events.filter((e) => e.kind === "cognitive.step") as Array<Envelope & { data: Record<string, unknown> }>;
}

export function lastStepEvent(events: Envelope[]): (Envelope & { data: Record<string, unknown> }) | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "cognitive.step") return e as Envelope & { data: Record<string, unknown> };
  }
  return null;
}

export function episodeSummariesFrom(events: Envelope[]): EpisodeSummary[] {
  return events
    .filter((e) => e.kind === "episode.finished")
    .map((e) => e.data as unknown as EpisodeSummary);
}
