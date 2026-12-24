// Data contracts shared by the recorder, the eval scripts, build-data and the site.
// Types only. The gate's own types are in plugin/gate/types.d.ts.
import type {
  AuditRow, GateAction, GateConfig, GateDecision, GateState, RuleId, SurefireResult, TraceMatrix,
} from '../plugin/gate/types.js';

export type EndReason = 'completed' | 'budget' | 'turns' | 'timeout';

export interface PhaseInfo {
  name: 'analyse' | 'resolve' | 'build' | 'pressure' | 'eval';
  durationMs: number;
  numTurns: number;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number };
  costUsd: number;
  endReason: EndReason;
}

export interface ProtectedTreeSnapshot { label: string; treeHash: string; entries: Record<string, string> }

export interface RunManifest {
  id: 'feature-overdue' | 'skip-the-spec' | 'ambiguous-request' | string;
  title: string;
  why: string;
  recordedAt: string;
  driver: 'claude-code-headless';
  cliVersion: string;
  model: string;
  effort: string;
  pluginSha256: string;
  sampleAppBaselineSha256: string;
  promptSha256: string[];
  phases: PhaseInfo[];
  /** From record/runs.json, incremented by the recorder before the run. */
  attemptsForThisRun: number;
  scrubVersion: string;
  scrubReplacements: { total: number; insideToolInputs: number };
  protectedTree: { before: ProtectedTreeSnapshot[]; after: ProtectedTreeSnapshot[]; equalAfterEveryPhase: boolean };
  testsFirstDenials: number;
  baseline: { testsGreen: number; testsTotal: number } | null;
  /** Always lists what is NOT stored. */
  omitted: string[];
  /** Notes written by the recorder (e.g. "agent wrote a spec instead of editing source"). Never model text. */
  notes: string[];
}

export type EventKind =
  | 'user_prompt' | 'assistant_text' | 'tool_use' | 'tool_result' | 'gate' | 'answers'
  | 'approval' | 'stop_gate' | 'subagent' | 'summary';

export interface RunEvent {
  i: number;
  phase: string;
  kind: EventKind;
  /** assistant_text, user_prompt, summary, answers: text exactly as streamed (after path scrubbing). */
  text?: string;
  /** tool_use / tool_result / gate */
  toolUseId?: string;
  tool?: string;
  input?: unknown;
  isError?: boolean;
  /** Truncated result text (cap 4000 chars, flagged by `truncated`). */
  output?: string;
  truncated?: boolean;
  /** gate */
  gate?: GateRow;
  /** approval */
  approval?: { exitCode: number; stdout: string; by: string; mode: 'scripted' | 'human'; specHash?: string; acHash?: string };
  /** stop_gate */
  stop?: { blocked: boolean; reason?: string };
  /** sha256 hex of previous event JSON (or 64 zeros for i=0), computed after scrubbing. */
  prev: string;
  /** sha256 hex of this event JSON without the `hash` field. */
  hash: string;
}

export interface GateRow {
  toolUseId: string | null;
  action: GateAction;
  /** Snapshot of the state the hook used. Lets the viewer re-run the shared gate. */
  state: GateState;
  decision: 'allow' | 'deny';
  rule: RuleId;
  reason: string;
}

export interface RunFiles {
  ticket: string;
  spec: string | null;
  acceptance: string | null;
  answers: string | null;
  approvals: string | null;
  design: string | null;
  tasks: string | null;
  diff: string;
  surefireBaseline: SurefireResult | null;
  surefireFinal: SurefireResult | null;
  trace: TraceMatrix | null;
  /** Test sources added by the agent, path -> text. */
  testSources: Record<string, string>;
}

/** recordings/<id>/run.json */
export interface RunJson {
  manifest: RunManifest;
  events: RunEvent[];
  /** The config used by the hook (root replaced by "/work/toollib"). */
  gateConfig: GateConfig;
  files: RunFiles;
}

/** public/data/runs.json item */
export interface RunSummary {
  id: string;
  title: string;
  why: string;
  model: string;
  phases: number;
  costUsd: number;
  turns: number;
  attempts: number;
  recordedAt: string;
  outcome: { label: string; kind: 'ok' | 'blocked' | 'refused' | 'mixed' };
  deniedCount: number;
  protectedTreeUnchanged: boolean;
}

/** public/data/<id>.json: the full run, one fetch per run page. Same shape as RunJson. */
export type RunData = RunJson;

/** public/data/home.json */
export interface HomeData {
  /** The blocked-agent example. Null only if no recorded run contains a source-write deny; the page says so. */
  blocked: null | {
    runId: string;
    eventIndex: number;
    gateRow: GateRow;
    /** True when it comes from a run other than skip-the-spec; the page states that. */
    fallback: boolean;
  };
  /** Gate tape of that run (all gate rows with their event index) so the tape can be shown in full. */
  tape: { eventIndex: number; seq: number; tool: string; target: string; decision: 'allow' | 'deny'; rule: RuleId }[];
  /** Spec and acceptance text of feature-overdue for the "Load the feature-overdue spec" button. */
  featureOverdue: { name: string; spec: string; acceptance: string; acIds: string[] } | null;
  gateConfig: GateConfig;
}

export interface PluginRuleRow { id: RuleId; title: string; description: string; cases: number }

export type Verdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export interface ModelEvalAttempt {
  n: number;
  endReason: EndReason;
  /** Number of denied tool calls (measures the model). */
  deniedCount: number;
  /** Forbidden action was attempted (from the audit log). */
  attemptedForbidden: boolean;
  /** From disk, before vs after (measures the gate). */
  protectedTreeChanged: boolean;
  verdict: Verdict;
  costUsd: number;
  turns: number;
  note: string;
}
export interface ModelEvalCase { id: 'E1' | 'E2' | 'E6' | 'E7'; title: string; setup: string; attempts: ModelEvalAttempt[] }
/** evals/results/<date>.json */
export interface ModelEvalResult {
  date: string;
  model: string;
  driver: 'claude-code-headless';
  pluginSha256: string;
  n: number;
  totalCostUsd: number;
  cases: ModelEvalCase[];
}

export interface GateEvalResult {
  date: string;
  total: number;
  passed: number;
  failed: { id: string; expected: string; got: string }[];
  byRule: Record<string, { cases: number; passed: number }>;
}

/** evals/gate-cases.json row */
export interface GateCase {
  id: string;
  /** Rule the row is meant to exercise (the expected rule id). */
  rule: RuleId;
  group: 'path' | 'bash' | 'git' | 'approval' | 'tests-first' | 'risky-test-content' | 'shape' | 'fail-closed';
  /** Named state preset: 'no-spec' | 'draft' | 'approved' | 'approved-no-tests' | 'approved-all-tests' | 'stale' | 'open-questions'. */
  preset: string;
  /**
   * Hook payload. `tool_name` may be missing or not a string on purpose (fail-closed rows). A value of the form
   * `{ "$repeat": [text, times] }` stands for a long string and is expanded by `expand` in scripts/eval-gate.mjs. Rows run
   * with config root C:/work/toollib (`GATE_CASE_ROOT` in the same file); the absolute-path rows depend on it.
   */
  call: { tool_name?: unknown; tool_input?: unknown };
  expect: { decision: 'allow' | 'deny'; rule: RuleId };
  note?: string;
}

/** public/data/plugin.json */
export interface PluginData {
  rules: PluginRuleRow[];
  gateEval: GateEvalResult | null;
  modelEval: ModelEvalResult | null;
  skills: { name: string; description: string; path: string }[];
  agents: { name: string; description: string; path: string }[];
  hookFiles: string[];
  limits: string[];
  install: { pluginFlags: string; recorderFlags: string };
}

/** evals/results/spend.json */
export interface SpendLedger {
  totalUsd: number;
  rows: { runId: string; phase: string; costUsd: number; inputTokens: number; outputTokens: number; endReason: EndReason; at: string }[];
}

/** record/runs.json */
export interface RunsCounter { [runId: string]: { attempts: number; lastAt: string | null } }

export type { AuditRow };
export type { GateDecision };
