// Typed REST client — no hidden network behavior; every call targets the
// configured Studio backend only.
import type {
  Capabilities, CognitiveStepData, DemoDataset, Envelope, EpisodeSummary,
  ExperimentResult, SessionConfig, SessionSnapshot,
} from "../types";

const BASE = "/api/v1";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const body = await res.json();
      if (body && typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail)) {
        detail = body.detail.map((d: { msg?: string }) => d.msg ?? JSON.stringify(d)).join("; ");
      }
    } catch { /* not json */ }
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  capabilities: () => req<Capabilities>("/system/capabilities"),

  createSession: (cfg: Partial<SessionConfig>) =>
    req<SessionSnapshot>("/sessions", { method: "POST", body: JSON.stringify(cfg) }),

  snapshot: (id: string) => req<SessionSnapshot>(`/sessions/${id}`),

  step: (id: string, steps: number) =>
    req<{ events: Envelope[]; episode_summaries: EpisodeSummary[]; snapshot: SessionSnapshot }>(
      `/sessions/${id}/step`, { method: "POST", body: JSON.stringify({ steps }) }),

  runEpisode: (id: string) =>
    req<{ episode_summary: EpisodeSummary | null; events: Envelope[]; snapshot: SessionSnapshot }>(
      `/sessions/${id}/episode`, { method: "POST" }),

  runTrials: (id: string, count: number) =>
    req<{ trials: EpisodeSummary[]; events: Envelope[]; snapshot: SessionSnapshot }>(
      `/sessions/${id}/trials`, { method: "POST", body: JSON.stringify({ count }) }),

  reset: (id: string, keepMemory: boolean) =>
    req<{ snapshot: SessionSnapshot }>(`/sessions/${id}/reset`,
      { method: "POST", body: JSON.stringify({ keep_memory: keepMemory }) }),

  closeSession: (id: string) => req<{ closed: string }>(`/sessions/${id}`, { method: "DELETE" }),

  events: (id: string, sinceSeq: number, limit = 500) =>
    req<{ events: Envelope[]; last_seq: number }>(
      `/sessions/${id}/events?since_seq=${sinceSeq}&limit=${limit}`),

  episodic: (id: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    return req<Record<string, unknown>>(`/sessions/${id}/memory/episodic?${qs}`);
  },
  semantic: (id: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    return req<Record<string, unknown>>(`/sessions/${id}/memory/semantic?${qs}`);
  },
  associations: (id: string, limit = 200) =>
    req<Record<string, unknown>>(`/sessions/${id}/memory/associations?limit=${limit}`),
  working: (id: string) =>
    req<Record<string, unknown>>(`/sessions/${id}/memory/working`),
  routines: (id: string) =>
    req<Record<string, unknown>>(`/sessions/${id}/memory/routines`),
  skills: (id: string) => req<Record<string, unknown>>(`/sessions/${id}/memory/skills`),
  goals: (id: string) => req<Record<string, unknown>>(`/sessions/${id}/memory/goals`),
  consolidation: (id: string) =>
    req<Record<string, unknown>>(`/sessions/${id}/memory/consolidation`),
  decisions: (id: string, limit = 300) =>
    req<Record<string, unknown>>(`/sessions/${id}/decisions?limit=${limit}`),
  metrics: (id: string) => req<Record<string, unknown>>(`/sessions/${id}/metrics`),

  runExperiment: (payload: Record<string, unknown>) =>
    req<ExperimentResult>("/experiments", { method: "POST", body: JSON.stringify(payload) }),
  listExperiments: () =>
    req<{ experiments: Array<Record<string, unknown>> }>("/experiments"),
  experiment: (id: string) => req<ExperimentResult>(`/experiments/${id}`),
  experimentCsvUrl: (id: string) => `${BASE}/experiments/${id}?format=csv`,

  demoDataset: () => req<DemoDataset>("/demo/dataset"),
};

export function wsUrl(sessionId: string, sinceSeq: number): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}${BASE}/sessions/${sessionId}/events/stream?since_seq=${sinceSeq}`;
}

export type { CognitiveStepData };
