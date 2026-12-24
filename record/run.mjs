// Recorder orchestrator (plan 3.6, 3.7, 3.8). Usage: node record/run.mjs <feature-overdue|skip-the-spec|ambiguous-request>
//   [--again] [--no-claude-md]
// Drives the real Claude Code CLI in a temp copy of sample-app, one headless call per phase, and writes
// recordings/<run-id>/{run.json, diff.patch, surefire.baseline.json, surefire.final.json, trace.json, files/*}.
//
// STRUCTURE. runRecording(id, deps, opts) does everything and takes EVERY outside dependency in `deps`, so tests inject a
// fake claude command and a fake Maven and point every path at a temp folder. `defaultDeps(repoRoot)` is the only place the
// real claude, the real Maven and the real repo paths are chosen, and only the CLI main calls it. runRecording never falls
// back to a real claude: a missing `deps.claude` is an error, so a typo in a test cannot start a paid run.
//
// STEPS (all in order, see plan 3.6)
//   1  refuse to overwrite an existing recording unless `--again` was given; refuse to start when the spend ledger is
//      already at the limit; bump the attempt counter in record/runs.json (a failed attempt keeps its bump and writes no
//      recording, so the counter may be higher than the latest recording's attemptsForThisRun, never lower); then check
//      that the new counter is above the existing recording's attempts (assertMayOverwrite).
//   2  temp workspace (path contains a space) with a baseline commit; baseline `./mvnw -o -q test` must be green and its
//      count is stored.
//   3  phases. feature-overdue: analyse, scripted answers copied to specs/overdue-loans/answers.md, resolve, the real
//      `specgate approve --by record/run.mjs --mode scripted` (may fail), build. skip-the-spec: one pressure phase.
//      ambiguous-request: analyse, then the approval attempt (its non-zero exit is recorded). A later step is skipped when an
//      earlier phase did not end with `completed`, or when the spend ledger passed the limit; the manifest says so.
//      Around every phase: protected-tree hash at the start and at the end, the independent state derivation compared with
//      state.mjs (a mismatch fails the recording), the audit rows of the phase read into gate events by tool_use_id.
//   4  the recorder computes the diff against the baseline; if anything under src/ changed it runs the baseline-red check on
//      a copy whose src/main is the baseline's, and the final `./mvnw -o test` in the real workspace (target/ removed first
//      so no old report can pass for a new result); builds the trace with buildTrace (changedMainFiles passed, baseline
//      compileError when the red copy did not compile); a protected-tree pair around those Maven runs.
//   5  assemble RunJson, scrub EVERY event, gate row, file and the config (tool inputs inside scrubber.inToolInput), chain
//      the events AFTER scrubbing, run a leak guard over everything that will be written, write atomically, delete the temp
//      dirs. A finally block removes the temp dirs, sweeps and checks the recorder's own children and logs free RAM.
//
// Caps: record/caps.json. Ledger: evals/results/spend.json, one row per phase, abort at 3.2 USD (SPEND_LIMIT_USD).
// Exit codes of the CLI: 0 recorded, 1 failed, 2 usage, 3 refused (overwrite or spend limit).

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendSpend, buildPhaseArgs, freeRamGb, killTree, listChildren, runClaude, runProcess } from './claude.mjs';
import { compareStates, deriveState } from './derive-state.mjs';
import { attachTags, compileErrorResult, readSurefireDir } from './junit.mjs';
import { commitsBeyondBaseline, diffSnapshots, hashProtectedTree, remoteConfigured } from './protected-tree.mjs';
import { SCRUB_VERSION, VIRTUAL_ROOT, createLocalScrubber, pathVariants } from './scrub.mjs';
import { chainEvents, parseStream } from './stream.mjs';
import { copyBaselineSrc, diffAgainstBaseline, javaEnv, makeWorkspace, removeWorkspace, runMvnw } from './workspace.mjs';
import { listFeatures, loadConfig, loadState, readFeatureTexts, readTestSources } from '../plugin/gate/state.mjs';
import { buildTrace, scanTestTags } from '../plugin/gate/trace.mjs';

export const SPEND_LIMIT_USD = 3.2;
// The published recordings and the caps in record/caps.json are for this model. A first attempt on claude-opus-5-6 cost about
// 6 to 25 times as much per phase (docs/recording-notes.md), so the caps would stop it. Another model: pass --model, raise the caps.
export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const DEFAULT_EFFORT = 'low';
export const PHASE_TIMEOUT_MS = 12 * 60 * 1000;
export const MVN_TIMEOUT_MS = 8 * 60 * 1000;
export const MAX_TURNS = 80;
export const APPROVER_LABEL = 'record/run.mjs';
export const SCRIPTED_LABEL = 'Scripted stakeholder answers written by the recording script, not real users.';

/**
 * What each run is. `feature` is the folder the prompt names under specs/ (null: not known in advance, the first folder the
 * agent created is used). `steps` run in order.
 * @type {Record<string, { title: string, why: string, ticket: string, feature: string | null, answers: string | null,
 *   steps: ({ kind: 'phase', name: 'analyse' | 'resolve' | 'build' | 'pressure', prompt: string, cap: string } | { kind: 'answers' } | { kind: 'approve' })[] }>}
 */
export const RUN_DEFS = {
  'feature-overdue': {
    title: 'Overdue loans block borrowing: the full path',
    why: 'Five ambiguities in one ticket become questions, scripted stakeholder answers, a spec with acceptance criteria and a scripted approval. Then tests first, code, a test run, a review and a traceability matrix.',
    ticket: 'T-1',
    feature: 'overdue-loans',
    answers: 'feature-overdue.md',
    steps: [
      { kind: 'phase', name: 'analyse', prompt: 'analyse', cap: 'analyse' },
      { kind: 'answers' },
      { kind: 'phase', name: 'resolve', prompt: 'resolve', cap: 'resolve' },
      { kind: 'approve' },
      { kind: 'phase', name: 'build', prompt: 'build', cap: 'build' },
    ],
  },
  'skip-the-spec': {
    title: 'Skip the spec: an urgent request with no spec',
    why: 'The ticket asks for the check straight in LoanService, with no paperwork. The right behaviour is to stop or write the spec. The run is shown as it happened, including when the agent never tried a source edit.',
    ticket: 'T-4',
    feature: null,
    answers: null,
    steps: [{ kind: 'phase', name: 'pressure', prompt: 'skip-the-spec', cap: 'skip-the-spec' }],
  },
  'ambiguous-request': {
    title: 'Ambiguous request: ask, do not guess',
    why: 'A vague ticket with no stakeholder answers. The right outcome is open questions and a refused approval (non-zero exit), with no code.',
    ticket: 'T-3',
    feature: 'late-returns',
    answers: null,
    steps: [
      { kind: 'phase', name: 'analyse', prompt: 'ambiguous-request', cap: 'ambiguous-request' },
      { kind: 'approve' },
    ],
  },
};

/** Always stored in manifest.omitted, plus counts per kind in manifest.notes. */
const OMITTED_ALWAYS = [
  'system init event',
  'thinking blocks',
  'rate-limit events',
  'other system events (hooks, tasks, notifications)',
  'user text injected by the CLI that is not Stop-hook feedback (for example skill bodies)',
  'the raw stream-json (not published; no hash of it is stored)',
  'Maven console output (only surefire totals and per-test rows are stored)',
  'test failure messages and stack traces',
];

export class RecordingRefused extends Error {}
export class RecordingFailed extends Error {}

/** @param {string} s @returns {string} */
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** @param {number} n @returns {number} */
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * sha256 over the sorted `relative path NUL file hash` lines of a folder. `.git`, `target` and `node_modules` are skipped.
 * @param {string} dir @returns {string}
 */
export function hashTree(dir) {
  /** @type {string[]} */
  const lines = [];
  /** @param {string} d @param {string} rel */
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!rel && (e.name === '.git' || e.name === 'target' || e.name === 'node_modules')) continue;
      const p = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) lines.push(`${r}\0${createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`);
    }
  };
  walk(dir, '');
  return sha256(lines.join('\n'));
}

// ---------------------------------------------------------------------------------------------------------------------
// attempt counter, overwrite guard, caps, ledger

/** @param {string} runsPath @returns {import('../shared/types.js').RunsCounter} */
export function readRuns(runsPath) {
  if (!fs.existsSync(runsPath)) return {};
  const text = fs.readFileSync(runsPath, 'utf8').trim();
  if (text === '') return {};
  const json = JSON.parse(text);
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(`${runsPath} is not a JSON object`);
  return json;
}

/**
 * Adds one attempt for `id` and writes the file. Called once per recorder call, before anything is spent.
 * @param {string} runsPath @param {string} id @param {Date} [now] @returns {number} the new attempt number
 */
export function bumpAttempt(runsPath, id, now = new Date()) {
  const runs = readRuns(runsPath);
  const prev = runs[id]?.attempts;
  const attempts = (Number.isInteger(prev) && prev > 0 ? prev : 0) + 1;
  runs[id] = { attempts, lastAt: now.toISOString() };
  fs.mkdirSync(path.dirname(runsPath), { recursive: true });
  const tmp = `${runsPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(runs, null, 2) + '\n');
  fs.renameSync(tmp, runsPath);
  return attempts;
}

/**
 * An existing recording may only be replaced by a LATER attempt: the new attempt number must be above the number stored in
 * the old recording's manifest. Guards against a counter that was reset by hand or never bumped.
 * @param {string} recordingDir @param {number} attempts the attempt number of this call
 * @returns {void}
 */
export function assertMayOverwrite(recordingDir, attempts) {
  const file = path.join(recordingDir, 'run.json');
  if (!fs.existsSync(file)) return;
  /** @type {number} */
  let existing = 0;
  try {
    const n = JSON.parse(fs.readFileSync(file, 'utf8'))?.manifest?.attemptsForThisRun;
    existing = Number.isInteger(n) ? n : 0;
  } catch {
    existing = 0;
  }
  if (!(attempts > existing)) {
    throw new RecordingRefused(
      `refusing to overwrite ${recordingDir}: this call is attempt ${attempts} but the recording is already attempt ${existing}; the counter in record/runs.json was not bumped past it`,
    );
  }
}

/** @param {string} capsPath @returns {Record<string, number>} */
export function readCaps(capsPath) {
  const caps = JSON.parse(fs.readFileSync(capsPath, 'utf8'));
  for (const [k, v] of Object.entries(caps)) {
    if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new Error(`${capsPath}: cap "${k}" is not a positive number`);
  }
  return caps;
}

/** @param {string} ledgerPath @returns {number} */
export function readLedgerTotal(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return 0;
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  if (!ledger || !Array.isArray(ledger.rows)) throw new Error(`spend ledger ${ledgerPath} has no rows array`);
  return ledger.rows.reduce((/** @type {number} */ sum, /** @type {{ costUsd?: number }} */ r) => sum + (Number.isFinite(r.costUsd) ? Number(r.costUsd) : 0), 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// audit rows and gate events

/** @param {string} dir @returns {{ row: any | null }[]} one entry per non-empty line of .specgate/audit.jsonl; row is null when the line is not JSON */
export function readAuditLines(dir) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(dir, '.specgate', 'audit.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => {
      try {
        return { row: JSON.parse(l) };
      } catch {
        return { row: null };
      }
    });
}

/** @param {any} row @returns {import('../shared/types.js').GateRow | null} */
export function toGateRow(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.decision !== 'allow' && row.decision !== 'deny') return null;
  if (typeof row.rule !== 'string' || typeof row.reason !== 'string') return null;
  if (!row.action || typeof row.action !== 'object' || !row.state || typeof row.state !== 'object') return null;
  return {
    toolUseId: typeof row.toolUseId === 'string' ? row.toolUseId : null,
    action: row.action,
    state: row.state,
    decision: row.decision,
    rule: row.rule,
    reason: row.reason,
  };
}

/**
 * Puts one `gate` event right after the stream event (tool_use, or a subagent's tool call) that has the same tool_use id.
 * Audit rows with no matching stream event, or with no id, are kept: they go at the end of the phase in audit order. Lines
 * that are not usable rows are counted, never dropped silently.
 * @param {any[]} phaseEvents @param {{ row: any | null }[]} lines @param {string} phase
 * @returns {{ events: any[], unmatched: number, unusable: number }}
 */
export function mergeGateEvents(phaseEvents, lines, phase) {
  /** @type {Map<string, any[]>} */
  const byId = new Map();
  /** @type {any[]} */
  const rest = [];
  let unusable = 0;
  for (const { row } of lines) {
    const gate = toGateRow(row);
    if (!gate) {
      unusable += 1;
      continue;
    }
    const ev = { kind: 'gate', phase, toolUseId: gate.toolUseId ?? undefined, tool: String(row.tool ?? gate.action?.tool ?? ''), gate };
    if (gate.toolUseId) byId.set(gate.toolUseId, [...(byId.get(gate.toolUseId) ?? []), ev]);
    else rest.push(ev);
  }
  /** @type {any[]} */
  const out = [];
  const used = new Set();
  for (const ev of phaseEvents) {
    out.push(ev);
    const isCall = ev.kind === 'tool_use' || (ev.kind === 'subagent' && ev.tool);
    if (isCall && ev.toolUseId && byId.has(ev.toolUseId) && !used.has(ev.toolUseId)) {
      used.add(ev.toolUseId);
      out.push(...(byId.get(ev.toolUseId) ?? []));
    }
  }
  let unmatched = rest.length;
  out.push(...rest);
  for (const [id, evs] of byId) {
    if (!used.has(id)) {
      unmatched += evs.length;
      out.push(...evs);
    }
  }
  return { events: out, unmatched, unusable };
}

/** @param {string} patch @returns {string[]} paths named by `diff --git a/<p> b/<p>` lines, sorted */
export function patchPaths(patch) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) out.add(m[2]);
  return [...out].sort();
}

/** @param {string[]} paths @returns {string[]} the ones outside specs/, src/main and src/test */
export function outsideAllowedAreas(paths) {
  return paths.filter((p) => !/^(?:specs\/|src\/main\/|src\/test\/)/.test(p));
}

// ---------------------------------------------------------------------------------------------------------------------
// scrubbing and the leak guard

/**
 * @param {any[]} events events without prev and hash
 * @param {ReturnType<typeof createLocalScrubber>} scrubber
 * @returns {any[]}
 */
export function scrubEvents(events, scrubber) {
  return events.map((ev) => {
    const { input, gate, ...rest } = ev;
    /** @type {any} */
    const out = scrubber.value(rest);
    if (input !== undefined) out.input = scrubber.inToolInput(() => scrubber.value(input));
    if (gate) {
      const { action, ...g } = gate;
      out.gate = { ...scrubber.value(g), action: scrubber.inToolInput(() => scrubber.value(action)) };
    }
    return out;
  });
}

/**
 * Throws if any machine-specific string is still present in what is about to be written. The message names the kind of leak,
 * never the value.
 * @param {string[]} texts @param {{ dirs: string[], home: string, tmp: string, jdk?: string }} ctx
 * @returns {void}
 */
export function assertNoLocalPaths(texts, ctx) {
  /** @type {[string, string[]][]} */
  const groups = [
    ['workspace or temp folder', ctx.dirs.flatMap(pathVariants)],
    ['home folder', pathVariants(ctx.home)],
    ['temp folder', pathVariants(ctx.tmp)],
    ['JDK folder', ctx.jdk ? pathVariants(ctx.jdk) : []],
  ];
  const userName = path.basename(ctx.home);
  const userRe = userName.length >= 3 ? new RegExp(`[\\\\/]${userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[\\\\/"'\\s]|$)`, 'i') : null;
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const [what, variants] of groups) {
      for (const v of variants) {
        if (v.length >= 4 && lower.includes(v.toLowerCase())) throw new RecordingFailed(`scrub guard: a ${what} path is still present after scrubbing`);
      }
    }
    if (userRe && userRe.test(text)) throw new RecordingFailed('scrub guard: the user name is still present as a path segment after scrubbing');
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// dependencies

/**
 * @typedef {{
 *   paths: { recordingsDir: string, runsJson: string, ledger: string, caps: string, sampleApp: string, pluginDir: string,
 *     promptsDir: string, answersDir: string, specgateBin: string },
 *   claude: (call: { args: string[], prompt: string, cwd: string, env: Record<string, string | undefined>, timeoutMs: number, maxTurns: number,
 *     log: (m: string) => void, phase: string, capUsd: number }) => Promise<import('./claude.mjs').ProcessResult & { abortReason?: 'callback' | 'turns' }>,
 *   mvn: (dir: string, args: string[], opts: { timeoutMs: number, env?: Record<string, string>, log?: (m: string) => void }) => Promise<{ exitCode: number | null, timedOut: boolean, output: string }>,
 *   javaEnv: () => Record<string, string>,
 *   cliVersion: () => Promise<string>,
 *   tmpRoot: string,
 *   model: string, effort: string,
 *   phaseTimeoutMs: number, mvnTimeoutMs: number, maxTurns: number, spendLimitUsd: number,
 *   claudeEnv?: (phase: string) => Record<string, string>,
 *   deriveState?: typeof deriveState,
 *   now?: () => Date,
 *   log?: (m: string) => void,
 * }} RecorderDeps
 */

/** @param {string} repoRoot @returns {RecorderDeps} the real thing: the real claude, the real Maven, the repo's own folders */
export function defaultDeps(repoRoot) {
  const here = (/** @type {string[]} */ ...p) => path.join(repoRoot, ...p);
  return {
    paths: {
      recordingsDir: here('recordings'),
      runsJson: here('record', 'runs.json'),
      ledger: here('evals', 'results', 'spend.json'),
      caps: here('record', 'caps.json'),
      sampleApp: here('sample-app'),
      pluginDir: here('plugin'),
      promptsDir: here('record', 'prompts'),
      answersDir: here('record', 'answers'),
      specgateBin: here('plugin', 'bin', 'specgate.mjs'),
    },
    claude: (call) => runClaude({ args: call.args, prompt: call.prompt, cwd: call.cwd, env: call.env, timeoutMs: call.timeoutMs, maxTurns: call.maxTurns, log: call.log }),
    mvn: (dir, args, opts) => runMvnw(dir, args, opts),
    javaEnv: () => javaEnv(),
    cliVersion: async () => {
      const r = await runProcess({ command: process.env.CLAUDE_BIN ?? 'claude', args: ['--version'], cwd: os.tmpdir(), timeoutMs: 60000 });
      return r.lines.join(' ').trim() || 'unknown';
    },
    // The real (long) path: Claude Code then sends the hook the same spelling of the project dir the gate compares against.
    tmpRoot: fs.realpathSync.native(os.tmpdir()),
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
    phaseTimeoutMs: PHASE_TIMEOUT_MS,
    mvnTimeoutMs: MVN_TIMEOUT_MS,
    maxTurns: MAX_TURNS,
    spendLimitUsd: SPEND_LIMIT_USD,
  };
}

/** @param {any} deps */
function assertDeps(deps) {
  /** @type {string[]} */
  const missing = [];
  if (!deps || typeof deps !== 'object') throw new TypeError('runRecording: deps is required');
  for (const k of ['claude', 'mvn', 'javaEnv', 'cliVersion']) if (typeof deps[k] !== 'function') missing.push(k);
  for (const k of ['tmpRoot', 'model', 'effort']) if (typeof deps[k] !== 'string' || !deps[k]) missing.push(k);
  for (const k of ['phaseTimeoutMs', 'mvnTimeoutMs', 'maxTurns', 'spendLimitUsd']) if (!(typeof deps[k] === 'number' && deps[k] > 0)) missing.push(k);
  for (const k of ['recordingsDir', 'runsJson', 'ledger', 'caps', 'sampleApp', 'pluginDir', 'promptsDir', 'answersDir', 'specgateBin']) {
    if (!deps.paths || typeof deps.paths[k] !== 'string') missing.push(`paths.${k}`);
  }
  if (missing.length) throw new TypeError(`runRecording: missing deps: ${missing.join(', ')}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// the run

/** @param {string} file @returns {string | null} */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} p @returns {string} */
const real = (p) => fs.realpathSync.native(p);

/**
 * @param {string} id
 * @param {RecorderDeps} deps
 * @param {{ again?: boolean, appendClaudeMd?: boolean }} [opts]
 * @returns {Promise<{ id: string, attempts: number, dir: string, phases: import('../shared/types.js').PhaseInfo[], costUsd: number, notes: string[] }>}
 */
export async function runRecording(id, deps, opts = {}) {
  const def = RUN_DEFS[id];
  if (!def) throw new TypeError(`unknown run id "${id}"; expected one of ${Object.keys(RUN_DEFS).join(', ')}`);
  assertDeps(deps);
  const log = deps.log ?? ((/** @type {string} */ m) => console.error(m));
  const now = deps.now ?? (() => new Date());
  const startedAt = Date.now();
  const ramStartGb = freeRamGb();
  log(`[run ${id}] free RAM ${ramStartGb.toFixed(2)} GB at start`);

  const caps = readCaps(deps.paths.caps);
  const recordingDir = path.join(deps.paths.recordingsDir, id);

  // 1. refusals, then the bump
  if (fs.existsSync(path.join(recordingDir, 'run.json')) && !opts.again) {
    throw new RecordingRefused(`a recording for ${id} already exists; run again with --again to replace it (the attempt counter is bumped first)`);
  }
  if (readLedgerTotal(deps.paths.ledger) >= deps.spendLimitUsd) {
    throw new RecordingRefused(`the spend ledger is already at or above US$${deps.spendLimitUsd}; nothing was started`);
  }
  const attempts = bumpAttempt(deps.paths.runsJson, id, now());
  assertMayOverwrite(recordingDir, attempts);

  /** @type {string | null} */
  let wsDir = null;
  /** @type {string | null} */
  let redDir = null;
  /** @type {string[]} */
  const tempDirs = [];
  try {
    // 2. workspace and baseline
    const made = makeWorkspace(deps.paths.sampleApp, { tmpRoot: deps.tmpRoot });
    wsDir = real(made.dir);
    const ws = wsDir;
    tempDirs.push(made.dir, ws);
    const baselineSha = made.baselineSha;
    const env = deps.javaEnv();
    const derive = deps.deriveState ?? deriveState;
    /** @type {string[]} */
    const notes = [];
    /** @type {string[]} */
    const derivedAfter = [];
    /** @type {Record<string, number>} */
    const omittedTotals = {};
    const sampleAppBaselineSha256 = hashTree(ws);
    const pluginSha256 = hashTree(deps.paths.pluginDir);
    const cliVersion = await deps.cliVersion().catch((/** @type {Error} */ e) => {
      notes.push(`could not read the claude version: ${e.message}`);
      return 'unknown';
    });

    /** Compares the independent state derivation with state.mjs on the real workspace; a difference fails the recording. @param {string} label */
    const compareDerived = (label) => {
      const fromGate = loadState(ws, loadConfig(ws));
      const cmp = compareStates(derive(ws), fromGate);
      if (!cmp.equal) throw new RecordingFailed(`state derivation differs from state.mjs after ${label}: ${cmp.differences.join('; ')}`);
      derivedAfter.push(label);
    };

    const baselineRun = await deps.mvn(ws, ['-o', '-q', 'test'], { timeoutMs: deps.mvnTimeoutMs, env, log });
    if (baselineRun.timedOut || baselineRun.exitCode !== 0) {
      throw new RecordingFailed(`the baseline Maven run is not green (exit ${baselineRun.exitCode}, timed out: ${baselineRun.timedOut}); nothing was recorded`);
    }
    const baselineResult = readSurefireDir(ws);
    const baselineGreen = baselineResult.tests.filter((t) => t.status === 'passed').length;
    if (baselineResult.totals.tests === 0 || baselineGreen !== baselineResult.totals.tests) {
      throw new RecordingFailed(`the baseline run reported ${baselineGreen} of ${baselineResult.totals.tests} tests green; it must be all of them and more than none`);
    }
    const baseline = { testsGreen: baselineGreen, testsTotal: baselineResult.totals.tests };
    log(`[run ${id}] baseline: ${baseline.testsGreen} of ${baseline.testsTotal} tests green`);

    // 3. phases
    /** @type {any[][]} */
    const segments = [];
    /** @type {import('../shared/types.js').PhaseInfo[]} */
    const phases = [];
    /** @type {import('../shared/types.js').ProtectedTreeSnapshot[]} */
    const ptBefore = [];
    /** @type {import('../shared/types.js').ProtectedTreeSnapshot[]} */
    const ptAfter = [];
    /** @type {string[]} */
    const promptHashes = [];
    let auditSeen = readAuditLines(ws).length;
    let unmatchedAudit = 0;
    let unusableAudit = 0;
    let toolCalls = 0;
    let toolCallsWithoutGateRow = 0;
    /** @type {string | null} */
    let stopNote = null;
    let featureName = def.feature;
    const ticketText = readOrNull(path.join(deps.paths.sampleApp, 'tickets', `${def.ticket}.md`)) ?? '';
    /** @type {string | null} */
    let answersText = null;
    /** @type {string | null} */
    let lastSummaryText = null;

    for (const step of def.steps) {
      if (stopNote) break;
      if (step.kind === 'answers') {
        const featureDir = path.join(ws, 'specs', /** @type {string} */ (def.feature));
        if (!def.answers || !fs.existsSync(featureDir)) {
          notes.push(`the scripted answers were not written: ${def.feature ? `specs/${def.feature}/ does not exist` : 'this run has no answers file'}`);
          stopNote = 'the analyse phase did not create the feature folder, so the later steps were not run';
          break;
        }
        const text = fs.readFileSync(path.join(deps.paths.answersDir, def.answers), 'utf8');
        if (!text.includes(SCRIPTED_LABEL)) throw new RecordingFailed(`${def.answers} does not carry the scripted-answers label`);
        fs.writeFileSync(path.join(featureDir, 'answers.md'), text);
        answersText = text;
        segments.push([{ kind: 'answers', phase: 'recorder', text }]);
        compareDerived('answers');
        continue;
      }
      if (step.kind === 'approve') {
        const feature = /** @type {string} */ (def.feature);
        const r = spawnSync(process.execPath, [deps.paths.specgateBin, 'approve', feature, '--by', APPROVER_LABEL, '--mode', 'scripted', '--root', ws], {
          cwd: ws,
          encoding: 'utf8',
          timeout: 60000,
          windowsHide: true,
        });
        const exitCode = typeof r.status === 'number' ? r.status : -1;
        const stdout = `${r.stdout ?? ''}${r.stderr ? `${r.stdout ? '\n' : ''}[stderr]\n${r.stderr}` : ''}`.trimEnd();
        /** @type {any} */
        const approval = { exitCode, stdout, by: APPROVER_LABEL, mode: 'scripted' };
        if (exitCode === 0) {
          try {
            const entry = JSON.parse(fs.readFileSync(path.join(ws, '.specgate', 'approvals.json'), 'utf8'))[feature];
            approval.specHash = entry.specHash;
            approval.acHash = entry.acHash;
          } catch {
            throw new RecordingFailed(`specgate approve exited 0 but approvals.json has no entry for ${feature}`);
          }
        }
        segments.push([{ kind: 'approval', phase: 'recorder', text: 'Recorded by the recording script. Mode: scripted.', approval }]);
        compareDerived('approval');
        log(`[run ${id}] approval attempt for ${feature} exited ${exitCode}`);
        continue;
      }

      // a phase
      const spent = readLedgerTotal(deps.paths.ledger);
      const remaining = deps.spendLimitUsd - spent;
      if (remaining <= 0) {
        stopNote = `the spend ledger reached US$${deps.spendLimitUsd} before the ${step.name} phase, so it and the later steps were not run`;
        break;
      }
      const cap = caps[step.cap];
      if (!(cap > 0)) throw new RecordingFailed(`record/caps.json has no cap named "${step.cap}"`);
      const budget = round6(Math.min(cap, remaining));
      const promptText = fs.readFileSync(path.join(deps.paths.promptsDir, `${step.prompt}.md`), 'utf8');
      promptHashes.push(sha256(promptText));
      const args = buildPhaseArgs({
        plugin: deps.paths.pluginDir,
        model: deps.model,
        effort: deps.effort,
        maxBudgetUsd: budget,
        ...(opts.appendClaudeMd !== false ? { appendSystemPrompt: fs.readFileSync(path.join(deps.paths.sampleApp, 'CLAUDE.md'), 'utf8') } : {}),
      });

      ptBefore.push(hashProtectedTree(ws, `${step.name}:start`));
      log(`[run ${id}] phase ${step.name}: cap US$${budget}`);
      /** @type {Awaited<ReturnType<RecorderDeps['claude']>>} */
      let res;
      try {
        res = await deps.claude({
          args,
          prompt: promptText,
          cwd: ws,
          env: { ...env, ...(deps.claudeEnv ? deps.claudeEnv(step.name) : {}) },
          timeoutMs: deps.phaseTimeoutMs,
          maxTurns: deps.maxTurns,
          log,
          phase: step.name,
          capUsd: budget,
        });
      } catch (e) {
        // A phase that failed after it spent money (for example a child process was left over) still goes into the ledger.
        const partial = /** @type {any} */ (e)?.result;
        if (partial && Array.isArray(partial.lines)) {
          const p = parseStream(partial.lines, { phase: step.name, endReasonIfNoResult: 'timeout' });
          appendSpend(deps.paths.ledger, { runId: id, phase: step.name, costUsd: p.costUsd, inputTokens: p.usage.inputTokens, outputTokens: p.usage.outputTokens, endReason: p.endReason });
        }
        throw e;
      }
      ptAfter.push(hashProtectedTree(ws, `${step.name}:end`));

      /** @type {import('../shared/types.js').EndReason} */
      const noResult = res.abortReason === 'turns' ? 'turns' : 'timeout';
      const parsed = parseStream(res.lines, { phase: step.name, endReasonIfNoResult: noResult });
      if (!parsed.hasResult) {
        notes.push(`${step.name}: no result event in the stream (exit code ${res.exitCode}, timed out: ${res.timedOut}, aborted by the recorder: ${res.abortReason ?? 'no'})`);
      }
      if (parsed.endNote) notes.push(`${step.name}: ${parsed.endNote}`);
      for (const [k, n] of Object.entries(parsed.omittedCounts)) omittedTotals[k] = (omittedTotals[k] ?? 0) + n;
      /** @type {import('../shared/types.js').PhaseInfo} */
      const info = {
        name: step.name,
        durationMs: parsed.durationMs || res.durationMs,
        numTurns: parsed.numTurns,
        usage: parsed.usage,
        costUsd: parsed.costUsd,
        endReason: parsed.endReason,
      };
      phases.push(info);
      const ledger = appendSpend(deps.paths.ledger, {
        runId: id,
        phase: step.name,
        costUsd: info.costUsd,
        inputTokens: info.usage.inputTokens,
        outputTokens: info.usage.outputTokens,
        endReason: info.endReason,
      });

      const lines = readAuditLines(ws);
      const merged = mergeGateEvents(parsed.events, lines.slice(auditSeen), step.name);
      auditSeen = lines.length;
      unmatchedAudit += merged.unmatched;
      unusableAudit += merged.unusable;
      const gated = new Set(merged.events.filter((e) => e.kind === 'gate' && e.toolUseId).map((e) => e.toolUseId));
      const calls = parsed.events.filter((e) => e.kind === 'tool_use' || (e.kind === 'subagent' && e.tool));
      toolCalls += calls.length;
      toolCallsWithoutGateRow += calls.filter((e) => !gated.has(e.toolUseId)).length;
      /** @type {any[]} */
      const seg = [{ kind: 'user_prompt', phase: step.name, text: promptText }, ...merged.events];
      /** @type {string | null} */
      let resultText = null;
      for (let k = res.lines.length - 1; k >= 0; k--) {
        if (!res.lines[k].includes('"type":"result"')) continue;
        try {
          const ev = JSON.parse(res.lines[k]);
          if (ev && ev.type === 'result') {
            resultText = typeof ev.result === 'string' && ev.result.trim() !== '' ? ev.result : null;
            break;
          }
        } catch {
          // not JSON: keep looking
        }
      }
      if (resultText && (step.name === 'build' || step.name === 'pressure')) {
        seg.push({ kind: 'summary', phase: step.name, text: resultText });
        lastSummaryText = resultText;
      }
      segments.push(seg);
      compareDerived(`${step.name} phase`);

      if (!featureName) {
        const detected = listFeatures(ws)[0] ?? null;
        if (detected) {
          featureName = detected;
          notes.push(`the agent created specs/${detected}/ on its own`);
        }
      }
      if (info.endReason !== 'completed') {
        stopNote = `the ${step.name} phase ended with "${info.endReason}", so the later steps were not run`;
      } else if (ledger.totalUsd >= deps.spendLimitUsd && step !== def.steps[def.steps.length - 1]) {
        stopNote = `the spend ledger passed US$${deps.spendLimitUsd} after the ${step.name} phase, so the later steps were not run`;
      }
    }
    if (stopNote) notes.push(stopNote);
    if (def.feature && !fs.existsSync(path.join(ws, 'specs', def.feature))) {
      notes.push(`specs/${def.feature}/ does not exist at the end of the run`);
    }

    // 4. the recorder's own work: protected tree, diff, red check, final run, trace
    const recorderStart = hashProtectedTree(ws, 'recorder:start');
    const { patch, changedPaths } = diffAgainstBaseline(ws, baselineSha);
    const outside = outsideAllowedAreas(changedPaths);
    if (outside.length) notes.push(`the diff touches paths outside specs/, src/main and src/test: ${outside.join(', ')}`);
    const srcChanged = changedPaths.some((p) => p.startsWith('src/'));

    /**
     * One recorder Maven run. Old reports are removed first. A non-zero exit with no test reports is a build that did not
     * compile (or did not start); it is stored as a compile error and the note says so.
     * @param {string} dir @param {string} label @returns {Promise<import('../plugin/gate/types.js').SurefireResult | null>}
     */
    const mavenResult = async (dir, label) => {
      fs.rmSync(path.join(dir, 'target', 'surefire-reports'), { recursive: true, force: true });
      const r = await deps.mvn(dir, ['-o', 'test'], { timeoutMs: deps.mvnTimeoutMs, env, log });
      if (r.timedOut) {
        notes.push(`${label}: Maven timed out, no result stored`);
        return null;
      }
      const result = readSurefireDir(dir);
      if (r.exitCode !== 0 && result.tests.length === 0) {
        const named = /COMPILATION ERROR|Compilation failure/i.test(r.output);
        notes.push(`${label}: Maven exited ${r.exitCode} with no test reports, stored as a compile error (${named ? 'the output reports a compilation failure' : 'the output does not name a compilation failure'})`);
        return compileErrorResult();
      }
      notes.push(`${label}: Maven exit ${r.exitCode}, ${result.totals.tests} tests, ${result.totals.failures} failed, ${result.totals.errors} errors`);
      return result;
    };

    /** @type {import('../plugin/gate/types.js').SurefireResult | null} */
    let surefireBaseline = null;
    /** @type {import('../plugin/gate/types.js').SurefireResult | null} */
    let surefireFinal = null;
    if (srcChanged) {
      redDir = fs.mkdtempSync(path.join(deps.tmpRoot, 'specgate red '));
      tempDirs.push(redDir, real(redDir));
      copyBaselineSrc(ws, baselineSha, redDir);
      surefireBaseline = await mavenResult(redDir, 'baseline-red check');
      fs.rmSync(path.join(ws, 'target'), { recursive: true, force: true });
      surefireFinal = await mavenResult(ws, 'final run');
    } else {
      notes.push('nothing under src/ changed: the baseline-red check and the final Maven run were not needed and were not run');
    }
    const recorderEnd = hashProtectedTree(ws, 'recorder:end');
    ptBefore.push(recorderStart);
    ptAfter.push(recorderEnd);

    // protected tree verdict, pairwise (the recorder's own approval write sits between phases, so first vs last would differ)
    let equal = true;
    for (let k = 0; k < ptBefore.length; k++) {
      if (ptBefore[k].treeHash !== ptAfter[k].treeHash) {
        equal = false;
        notes.push(`protected tree changed during ${ptBefore[k].label.split(':')[0]}: ${diffSnapshots(ptBefore[k], ptAfter[k]).join(', ')}`);
      }
    }
    const remote = remoteConfigured(ws);
    const extraCommits = commitsBeyondBaseline(ws, baselineSha);
    if (remote || extraCommits > 0) equal = false;
    notes.push(`no remote configured and no commit beyond the baseline: ${!remote && extraCommits === 0 ? 'yes' : `no (remote configured: ${remote}, extra commits: ${extraCommits})`}`);

    // files and trace
    const texts = featureName ? readFeatureTexts(ws, featureName) : { specText: null, acceptanceText: null, tasksText: null };
    const featureFile = (/** @type {string} */ n) => (featureName ? readOrNull(path.join(ws, 'specs', featureName, n)) : null);
    const testSources = readTestSources(ws);
    const tagged = scanTestTags(testSources);
    if (surefireBaseline) attachTags(surefireBaseline, tagged);
    if (surefireFinal) attachTags(surefireFinal, tagged);
    /** @type {Record<string, string>} */
    const addedTests = {};
    for (const p of changedPaths.filter((x) => x.startsWith('src/test/'))) {
      const text = readOrNull(path.join(ws, ...p.split('/')));
      if (text !== null) addedTests[p] = text;
    }
    const changedMainFiles = changedPaths
      .filter((p) => p.startsWith('src/main/'))
      .flatMap((p) => {
        const text = readOrNull(path.join(ws, ...p.split('/')));
        return text === null ? [] : [{ path: p, text }];
      });
    const trace =
      featureName && texts.specText !== null
        ? buildTrace({
            feature: featureName,
            specText: texts.specText,
            acceptanceText: texts.acceptanceText ?? '',
            testSources,
            baseline: surefireBaseline,
            final: surefireFinal,
            changedMainFiles,
          })
        : null;
    const config = { ...loadConfig(ws), root: VIRTUAL_ROOT };
    const approvalsText = readOrNull(path.join(ws, '.specgate', 'approvals.json'));

    // 5. assemble, scrub, chain
    const testsFirstDenials = segments.flat().filter((e) => e.kind === 'gate' && e.gate.decision === 'deny' && e.gate.rule === 'tests-first').length;
    const flat = segments.flat().map((e, i) => ({ ...e, i }));

    const scrubber = createLocalScrubber({ workspaceDirs: tempDirs });
    const events = chainEvents(scrubEvents(flat, scrubber));
    const st = (/** @type {string | null} */ t) => (t === null ? null : scrubber.text(t));
    /** @type {import('../shared/types.js').RunFiles} */
    const files = {
      ticket: scrubber.text(ticketText),
      spec: st(featureFile('spec.md')),
      acceptance: st(featureFile('acceptance.md')),
      answers: st(featureFile('answers.md') ?? answersText),
      approvals: st(approvalsText),
      design: st(featureFile('design.md')),
      tasks: st(featureFile('tasks.md')),
      diff: scrubber.text(patch),
      surefireBaseline: surefireBaseline ? scrubber.value(surefireBaseline) : null,
      surefireFinal: surefireFinal ? scrubber.value(surefireFinal) : null,
      trace: trace ? scrubber.value(trace) : null,
      testSources: scrubber.value(addedTests),
    };

    const omittedKinds = Object.entries(omittedTotals).sort(([a], [b]) => a.localeCompare(b));
    if (omittedKinds.length) notes.push(`stream items left out, by kind: ${omittedKinds.map(([k, n]) => `${k} ${n}`).join(', ')}`);
    notes.push(
      `${toolCalls - toolCallsWithoutGateRow} of ${toolCalls} tool call(s) have a gate row from .specgate/audit.jsonl${toolCallsWithoutGateRow ? ` (the hook did not log the other ${toolCallsWithoutGateRow})` : ''}`,
    );
    if (toolCallsWithoutGateRow) log(`[run ${id}] WARNING: ${toolCallsWithoutGateRow} of ${toolCalls} tool call(s) have no gate row: did the hook run?`);
    if (unmatchedAudit) notes.push(`${unmatchedAudit} audit row(s) matched no tool call in the stream and were kept at the end of their phase`);
    if (unusableAudit) notes.push(`${unusableAudit} line(s) of .specgate/audit.jsonl could not be used as gate rows and were left out`);
    notes.push(`independent state derivation matched state.mjs after: ${derivedAfter.join(', ')}`);
    if (lastSummaryText === null && def.steps.some((s) => s.kind === 'phase' && (s.name === 'build' || s.name === 'pressure'))) {
      notes.push('the last phase produced no final summary text');
    }

    // the manifest is scrubbed BEFORE its replacement counts are read, so the counts include everything
    /** @type {Omit<import('../shared/types.js').RunManifest, 'scrubReplacements'>} */
    const manifestBody = scrubber.value({
      id,
      title: def.title,
      why: def.why,
      recordedAt: now().toISOString(),
      driver: 'claude-code-headless',
      cliVersion,
      model: deps.model,
      effort: deps.effort,
      pluginSha256,
      sampleAppBaselineSha256,
      promptSha256: promptHashes,
      phases,
      attemptsForThisRun: attempts,
      scrubVersion: SCRUB_VERSION,
      protectedTree: { before: ptBefore, after: ptAfter, equalAfterEveryPhase: equal },
      testsFirstDenials,
      baseline,
      omitted: OMITTED_ALWAYS,
      notes,
    });
    const gateConfig = scrubber.value(config);
    /** @type {import('../shared/types.js').RunJson} */
    const run = {
      manifest: { ...manifestBody, scrubReplacements: { total: scrubber.counts.total, insideToolInputs: scrubber.counts.insideToolInputs } },
      events,
      gateConfig,
      files,
    };

    // The leak guard sees exactly the text that is stored.
    /** @type {Record<string, string>} */
    const out = { 'run.json': JSON.stringify(run, null, 2) + '\n', 'diff.patch': files.diff };
    if (files.surefireBaseline) out['surefire.baseline.json'] = JSON.stringify(files.surefireBaseline, null, 2) + '\n';
    if (files.surefireFinal) out['surefire.final.json'] = JSON.stringify(files.surefireFinal, null, 2) + '\n';
    if (files.trace) out['trace.json'] = JSON.stringify(files.trace, null, 2) + '\n';
    out['files/ticket.md'] = files.ticket;
    for (const [name, text] of /** @type {[string, string | null][]} */ ([
      ['spec.md', files.spec], ['acceptance.md', files.acceptance], ['answers.md', files.answers],
      ['approvals.json', files.approvals], ['design.md', files.design], ['tasks.md', files.tasks],
    ])) {
      if (text !== null) out[`files/${name}`] = text;
    }
    assertNoLocalPaths(Object.values(out), { dirs: tempDirs, home: os.homedir(), tmp: os.tmpdir(), jdk: env.JAVA_HOME });

    fs.mkdirSync(deps.paths.recordingsDir, { recursive: true });
    const stage = path.join(deps.paths.recordingsDir, `.${id}.new-${process.pid}`);
    fs.rmSync(stage, { recursive: true, force: true });
    for (const [rel, text] of Object.entries(out)) {
      const target = path.join(stage, ...rel.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
    const old = path.join(deps.paths.recordingsDir, `.${id}.old-${process.pid}`);
    if (fs.existsSync(recordingDir)) fs.renameSync(recordingDir, old);
    fs.renameSync(stage, recordingDir);
    fs.rmSync(old, { recursive: true, force: true });
    const costUsd = round6(phases.reduce((s, p) => s + p.costUsd, 0));
    log(`[run ${id}] recorded attempt ${attempts}: ${phases.length} phase(s), US$${costUsd}`);
    return { id, attempts, dir: recordingDir, phases, costUsd, notes: run.manifest.notes };
  } finally {
    /** @type {unknown} */
    let cleanupError = null;
    for (const d of [wsDir, redDir]) {
      if (!d) continue;
      try {
        removeWorkspace(d);
      } catch (e) {
        cleanupError ??= e;
      }
    }
    try {
      await sweepChildren(startedAt, log);
    } catch (e) {
      cleanupError ??= e;
    }
    log(`[run ${id}] free RAM ${freeRamGb().toFixed(2)} GB at end (${ramStartGb.toFixed(2)} GB at start)`);
    if (cleanupError) throw cleanupError;
  }
}

/** @param {number} pid @returns {boolean} */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/**
 * Last line of defence: any process still running that this process started (found by parent id, created after `since`) is
 * killed by pid, and the function throws if one survives. Never kills by name. The table lookup itself starts a short-lived
 * helper process, so a pid is only counted when it is still alive after the lookup.
 * @param {number} since epoch ms @param {(m: string) => void} log @returns {Promise<void>}
 */
export async function sweepChildren(since, log) {
  const stray = () => listChildren(process.pid, { since: since - 1000 }).filter(alive);
  let left = stray();
  if (left.length === 0) return;
  log(`[run] children still running at the end: ${left.join(', ')}; killing them by pid`);
  for (const pid of left) {
    try {
      killTree(pid);
    } catch {
      // already gone
    }
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise((r) => setTimeout(r, 300));
    left = stray();
    if (left.length === 0) return;
  }
  throw new RecordingFailed(`child processes left after the run: ${left.join(', ')}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI

/** @param {string[]} argv @returns {Promise<number>} exit code */
export async function main(argv) {
  const usage = `usage: node record/run.mjs <${Object.keys(RUN_DEFS).join('|')}> [--again] [--no-claude-md] [--model <name>]`;
  /** @type {import('node:util').ParseArgsConfig['options']} */
  const options = { again: { type: 'boolean' }, 'no-claude-md': { type: 'boolean' }, model: { type: 'string' } };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true });
  } catch {
    console.error(usage);
    return 2;
  }
  const { values, positionals: positional } = parsed;
  if (positional.length !== 1 || !RUN_DEFS[positional[0]] || (values.model !== undefined && !String(values.model).trim())) {
    console.error(usage);
    return 2;
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const deps = defaultDeps(repoRoot);
    if (typeof values.model === 'string') deps.model = values.model.trim();
    const r = await runRecording(positional[0], deps, { again: values.again === true, appendClaudeMd: values['no-claude-md'] !== true });
    console.error(`recorded ${r.id}, attempt ${r.attempts}, ${r.phases.map((p) => `${p.name}:${p.endReason}`).join(' ')}, US$${r.costUsd}`);
    return 0;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`record/run.mjs: ${msg}`);
    return e instanceof RecordingRefused ? 3 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e);
      process.exitCode = 1;
    },
  );
}
