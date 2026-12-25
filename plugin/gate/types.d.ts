// Shared contracts for the gate. Types only, no runtime code.
// Everything under plugin/gate/ except hash.mjs and state.mjs must run in Node and in a browser:
// no `fs`, no `crypto`, no `path`, no `process`.

export type Decision = 'allow' | 'deny';

/** Stable rule ids. Used in tests, traces, gate cases and the UI. Order = evaluation order (see rules.mjs). */
export type RuleId =
  | 'bad-input'
  | 'path-escape'
  | 'protected-path'
  | 'bash-git-write'
  | 'bash-not-allowlisted'
  | 'no-spec'
  | 'not-approved'
  | 'approval-stale'
  | 'risky-test-content'
  | 'tests-first'
  | 'allowed';

export interface RuleInfo {
  id: RuleId;
  title: string;
  /** What the rule blocks, one or two plain sentences. Shown on the Plugin page. */
  description: string;
  /** Position in the evaluation order, 1-based. `not-approved` and `approval-stale` share position 7. */
  order: number;
}

export interface GateConfig {
  /**
   * Absolute project root. May be a Windows path (C:/x/y), a POSIX path, or the virtual root "/work/toollib" used by the
   * bench and by recordings: the recorder rewrites the real workspace dir to "/work/toollib" in every stored action path
   * and in the stored config, so a stored action re-evaluates against the same root.
   * Not stored in config.json: the loader adds it (hook: CLAUDE_PROJECT_DIR or hook cwd). */
  root: string;
  /** Globs relative to root. `**` crosses directories, `*` does not cross `/`. Case-insensitive. */
  planGlobs: string[];
  testGlobs: string[];
  srcGlobs: string[];
  testsFirstGlobs: string[];
  /** Globs. A write tool on a match is denied (`protected-path`). */
  protected: string[];
  /** Regex source. Matched against new content written to a path in testGlobs. */
  riskyTestPattern: string;
  /** Hook stdin larger than this is a deny (`bad-input`). Default 262144. */
  maxInputBytes: number;
  /** 'all' = every approved AC has a tagged test. 'task' = the ACs of the first unchecked task (Feature.nextTaskAcIds). */
  testsFirstMode: 'all' | 'task';
}

export interface Approval {
  specHash: string;
  acHash: string;
  by: string;
  mode: 'scripted' | 'human';
  /** ISO time. Not part of the hash binding. */
  at?: string;
}

export interface FeatureState {
  name: string;
  /** sha256 hex of normalised spec.md text. Empty string if the file is missing. */
  specHash: string;
  /** sha256 hex of normalised acceptance.md text. Empty string if the file is missing. */
  acHash: string;
  lint: { errors: number; openQuestions: number };
  /** AC ids found in acceptance.md. */
  acIds: string[];
  approval: Approval | null;
  /** Only for testsFirstMode 'task': AC ids of the first unchecked task in tasks.md. */
  nextTaskAcIds?: string[];
}

export interface GateState {
  features: FeatureState[];
  /** AC id -> number of tagged test methods found in src/test. */
  testsByAc: Record<string, number>;
}

export type ToolClass = 'read' | 'write' | 'bash' | 'other';

/** Normalised view of one tool call. Built by shapes.mjs. Paths are RAW (not yet normalised). */
export interface GateAction {
  tool: string;
  cls: ToolClass;
  /** Every path-like field: file_path, path, notebook_path, edits[].file_path. Empty for Bash and Skill. */
  paths: string[];
  /** Glob `pattern` and Grep `glob` when they are strings. The gate checks their literal part against the root and .git. */
  patterns?: string[];
  /** Glob and Grep with no `path` field: true means "the root". */
  implicitRoot?: boolean;
  /** Bash command string. */
  command?: string;
  /** All new content of a write call concatenated (Write.content, Edit.new_string, MultiEdit edits[].new_string). */
  content?: string;
  /** Set by shapes.mjs when the input cannot be understood. gate.mjs turns it into `bad-input`. */
  badInput?: string;
}

export interface GateDecision {
  decision: Decision;
  rule: RuleId;
  /** Human reason. For a deny it is what the agent sees, so it must say what to do (e.g. "write the spec first"). */
  reason: string;
}

export interface EvalOptions {
  /** What-if simulation only: rule ids to skip. Never set by the hooks. */
  disabledRules?: RuleId[];
  /**
   * Node hook only. Called with the full absolute normalised path (it need not exist), and once with the root. The
   * callback finds the nearest existing ancestor and returns the full real path (ancestor real path plus the missing
   * tail), or null when it cannot. It must not throw; a throw or a non-string result is a deny (path-escape). The gate
   * compares against the real root and re-checks the real path against the protected, test and src globs. The browser
   * does not pass it.
   */
  realpath?: (absPath: string) => string | null;
  /**
   * Node hook only. For an Edit or MultiEdit of a test file: the file text after the edit, for the root-relative path it is
   * given, or null when it cannot tell (not an edit, or the file is missing, too big or unreadable). risky-test-content scans
   * it as well as the inserted text. Rechecks of recorded rows and the browser do not pass it.
   */
  resultOf?: (rel: string) => string | null;
}

/** Result of path normalisation (paths.mjs). */
export type PathResult = { ok: true; rel: string } | { ok: false; reason: string };

/** Result of Bash classification (bash.mjs). */
export type BashVerdict =
  | { kind: 'allowed'; shape: 'mvnw' | 'git-status' | 'ls' | 'pwd' }
  | { kind: 'git-write'; subcommand: string; reason: string }
  | { kind: 'not-allowlisted'; reason: string };

/** shapes.mjs result. */
export type ShapeResult = { ok: true; action: GateAction } | { ok: false; reason: string; action: GateAction };

/** One row appended to .specgate/audit.jsonl by the PreToolUse hook. */
export interface AuditRow {
  ts: string;
  toolUseId: string | null;
  tool: string;
  action: GateAction;
  /** Full state the hook used. Needed to re-run the gate over a recording (AC-20a). */
  state: GateState;
  stateSummary: { features: { name: string; approval: 'held' | 'clear' | 'stale'; acCount: number }[]; testsByAc: Record<string, number> };
  decision: Decision;
  rule: RuleId;
  reason: string;
}

export interface Requirement { id: string; kind: string; text: string }
export interface Assumption { id: string; text: string }
export interface Question { id: string; status: 'OPEN' | 'RESOLVED'; text: string; proposed?: string; answer?: string }
export interface ParsedSpec { title: string; ticket: string | null; requirements: Requirement[]; assumptions: Assumption[]; questions: Question[] }
export interface Criterion { id: string; covers: string[]; given: string[]; when: string[]; then: string[]; hasGwt: boolean }
export interface ParsedAcceptance { title: string; criteria: Criterion[] }

export type LintCode =
  | 'requirement-without-ac'
  | 'ac-unknown-requirement'
  | 'ac-missing-gwt'
  | 'duplicate-id'
  | 'no-requirements'
  | 'no-criteria'
  | 'malformed-line';
export interface LintIssue { code: LintCode; message: string; id?: string }
export interface LintResult {
  errors: LintIssue[];
  /** Ids of [OPEN] questions. Reported, not errors. */
  openQuestions: string[];
  warnings: LintIssue[];
}

/** Approval state of one feature against current text. */
export type ApprovalStatus = 'clear' | 'held' | 'stale';

/** One test method as seen in surefire XML. */
export interface SurefireTest {
  class: string;
  method: string;
  tags: string[];
  status: 'passed' | 'failed' | 'error' | 'skipped';
  ms: number;
}
export interface SurefireResult {
  tests: SurefireTest[];
  totals: { tests: number; failures: number; errors: number; skipped: number };
  /** True when the build failed before tests could run (e.g. new tests reference classes that do not exist yet). */
  compileError?: boolean;
}

export type BaselineLabel = 'red' | 'compile-error' | 'green' | 'not-run';
export interface TraceTest {
  class: string;
  method: string;
  /** Baseline: test failed or did not compile against baseline src/main. */
  redBefore: boolean;
  baselineLabel: BaselineLabel;
  greenAfter: boolean;
  /** No `assert`, `verify`, `andExpect` or `fail(` token in the method body. Heuristic. */
  noAssertion: boolean;
}
export interface TraceAc { ac: string; tests: TraceTest[]; }
export interface TraceRow {
  req: string;
  kind: string;
  text: string;
  acs: TraceAc[];
  /** Heuristic: changed main files whose name or content mentions the feature. Labelled as a heuristic in the UI. */
  codeFiles: string[];
}
export interface TraceGap { kind: 'requirement-without-ac' | 'ac-without-test' | 'ac-unknown-requirement' | 'test-red-after' | 'test-not-red-before' | 'no-assertion' | 'tag-unknown-ac'; id: string; message: string }
export interface TraceMatrix {
  feature: string;
  rows: TraceRow[];
  gaps: TraceGap[];
  /** The only claim the matrix makes. */
  statement: 'tests exist and passed, not that behaviour is verified';
}
