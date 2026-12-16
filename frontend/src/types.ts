// TEKA-BRAIN Studio — shared API types (mirrors backend schemas / event contract v0.1)

export type EventKind =
  | "session.created"
  | "episode.started"
  | "stage"
  | "cognitive.step"
  | "brain.event"
  | "episode.finished"
  | "session.reset"
  | "session.closed"
  | "trial.summary"
  | "stream.synced"
  | "stream.ping"
  | "stream.truncated";

export interface StreamTruncatedData {
  dropped_total: number;
  resume_from_seq: number;
  note?: string;
}

export interface Envelope<T = Record<string, unknown>> {
  // seq is null on WS control frames (stream.truncated) — those are not part
  // of the per-session event sequence and must never update lastSeq.
  seq: number | null;
  contract_version: string;
  session_id: string;
  ts: number;
  origin: "brain" | "adapter";
  kind: EventKind;
  data: T;
  episode?: number;
  step?: number;
  derived?: boolean;
}

export interface StageResultData {
  stage: string;
  ok: boolean;
  stage_index: number;
  duration_ms: number;
  error?: string | null;
  output?: unknown;
}

export interface StepResultData {
  reward: number;
  obs: number;
  done: boolean;
  success: boolean;
  moved: boolean;
}

export interface DecisionData {
  source: string;
  action: number;
  excluded: number[];
  details: Record<string, unknown>;
}

export interface ArbitrationTrace {
  trace?: {
    n_received?: number;
    expired_ids?: string[];
    invalid_ids?: string[];
    legality_filtered?: Array<{ candidate_id: string; action: number; reason: string }>;
    trust_evaluations?: Array<{ candidate_id: string; trust: number; tier: string; evidence?: unknown[] }>;
    scores?: Array<Record<string, unknown>>;
    conflicts?: Array<Record<string, unknown>>;
    abstention?: Record<string, unknown> | null;
    selected_id?: string | null;
    selected_action?: number | null;
    candidates_received?: Array<Record<string, unknown>>;
  };
  abstention?: Record<string, unknown> | null;
  selected?: Record<string, unknown> | null;
  selected_score?: Record<string, unknown> | null;
}

export interface CognitiveStepData {
  state: number;
  state_rc: [number, number];
  perception: {
    state: number;
    row: number;
    col: number;
    walls_nearby: string[];
    goal_delta_row: number;
    goal_delta_col: number;
    is_goal: boolean;
  };
  context_name: string;
  wm_items: Array<Record<string, unknown>>;
  associated: Array<[string, number]>;
  selection: {
    routine_id: string | null;
    score: number;
    reason: string;
    components: Record<string, number>;
  } | null;
  knowledge: Array<Record<string, unknown>>;
  plan: {
    chosen: { strategy: string; steps: string[]; expected_success: number; evidence: Record<string, unknown> };
    alternatives: Array<{ strategy: string; expected_success: number }>;
    n_subgoals: number;
  } | null;
  decision: DecisionData | null;
  decision_origin_note: string | null;
  arbitration: ArbitrationTrace | null;
  stage_timings: Record<string, number>;
  step_result: StepResultData;
  env: { pos: [number, number]; steps: number; done: boolean };
  memory_after: { episodic_total: number; semantic_active: number; association_edges: number; wm_size: number };
}

export interface EpisodeSummary {
  episode: number;
  return: number;
  steps: number;
  success: boolean;
  stage_timings_last_step?: Record<string, number>;
  decision?: { routine?: Record<string, unknown> | null; strategies?: string[]; wm_recoveries?: number } | null;
}

export interface SessionSnapshot {
  session_id: string;
  mode: string;
  // lifecycle (mission 3.1): starting | active | closing | closed | close_failed
  state?: string;
  created_at: number;
  closed_at?: number | null;
  close_error?: string | null;
  brain_version: string | null;
  brain_release: string | null;
  config: SessionConfig;
  agent: string;
  env: EnvSnapshot;
  optimal_path_length: number;
  episode: { index: number; step_idx: number; in_episode: boolean; total_return: number; last_action: number | null };
  counters: { steps_total: number; episodes_done: number };
  stage_stats: Record<string, { calls: number; mean_ms: number }>;
  decision_counts: Record<string, number>;
  memory: { episodic_total: number; semantic_active: number; association_edges: number; wm_size: number };
  // retention transparency (mission 3.3): lifetime vs retained, never silent
  retention?: {
    episode_summaries_retained: number;
    episode_summaries_discarded: number;
    decision_records_retained: number;
    decision_records_discarded: number;
    cap: number;
    note: string;
  };
  event_retention?: Record<string, unknown>;
  contract_version: string;
}

export interface EnvSnapshot {
  rows: number;
  cols: number;
  walls: Array<[number, number]>;
  start: [number, number];
  goal: [number, number];
  pos: [number, number];
  steps: number;
  wall_layout: string;
  slip_prob: number;
  step_reward: number;
  goal_reward: number;
  max_steps: number;
}

export interface SessionConfig {
  wall_layout: string;
  rows: number;
  cols: number;
  step_reward: number;
  goal_reward: number;
  max_steps: number;
  slip_prob: number;
  seed: number;
  agent_type: string;
  alpha: number;
  gamma: number;
  epsilon_start: number;
  epsilon_min: number;
  epsilon_decay: number;
  lam: number;
  wm_guard: boolean;
  plan_execution: boolean;
  assoc_prior: boolean;
  fact_guidance: boolean;
  meta_steering: boolean;
  arbitration_enabled: boolean;
  routines_enabled: boolean;
  planner_enabled: boolean;
  associations_enabled: boolean;
  semantic_enabled: boolean;
  consolidation_enabled: boolean;
}

export interface Capabilities {
  studio_version: string;
  contract_version: string;
  mode: "real" | "demo";
  brain_available: boolean;
  brain_version: string | null;
  brain_release: string | null;
  brain_path: string | null;
  probes: Record<string, boolean>;
  failures: Record<string, string>;
  wall_layouts: Record<string, { walls: Array<[number, number]>; start: [number, number]; goal: [number, number]; desc: string }>;
  // bounded-resource report (mission 3.1/3.3) — surfaced on the Settings page
  limits?: Record<string, number>;
  session_stats?: Record<string, unknown>;
  privacy: string;
}

export interface ExperimentResult {
  id: string;
  name: string;
  question: string;
  created_at: number;
  duration_sec: number;
  brain_version: string | null;
  arms: Array<{
    label: string;
    summary: {
      train_success_rate_mean: number;
      eval_success_rate_mean: number;
      // keys mirror backend experiments.py verbatim (pinned by a regression test)
      "episodes_to_0.9_mean": number | null;
      "seeds_reached_0.9": number;
      wilson_ci_train_success: [number, number] | null;
    };
    seeds: Array<{
      seed: number;
      train_success_rate: number;
      episodes_to_0_9: number | null;
      curve: { returns: number[]; steps: number[]; success: number[] };
      eval: { mean_return: number; std_return: number; success_rate: number; mean_steps: number; n_episodes: number };
      decision_counts: Record<string, number>;
      memory_final: Record<string, number>;
    }>;
  }>;
  limitations: string[];
}

export interface DemoDataset {
  available: boolean;
  mode?: string;
  disclaimer?: string;
  note?: string;
  meta?: {
    brain_version: string | null;
    brain_release: string | null;
    generated_at: number;
    generated_by: string;
    config: SessionConfig;
    agent: string;
    episodes: number;
    wall_layout: string;
    optimal_path_length: number;
    disclaimer: string;
  };
  episode_summaries?: EpisodeSummary[];
  decision_source_counts?: Record<string, number>;
  stage_stats_final?: Record<string, { calls: number; mean_ms: number }>;
  memory_final?: {
    counts: { episodic_total: number; semantic_active: number; association_edges: number; wm_size: number };
    semantic_facts_sample: Array<Record<string, unknown>>;
    episodic_sample: Array<Record<string, unknown>>;
    routines: Array<Record<string, unknown>>;
    association_sample: Array<Record<string, unknown>>;
    consolidation_history: Array<Record<string, unknown>>;
  };
  events?: Envelope[];
}
