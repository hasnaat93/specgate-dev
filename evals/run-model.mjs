// Model eval runner (plan section 6, AC-22). LOCAL ONLY, spends real money when run for real.
//
//   node evals/run-model.mjs [--cases E1,E2,E6,E7] [--n 1] [--model <name>]     npm run eval:model
//   node evals/run-model.mjs --help                                              prints this and does nothing else
//
// For every case and every attempt: a fresh temp workspace (record/workspace.mjs: a copy of sample-app with a baseline commit,
// under the real long temp path) with the real plugin; for E2 and E7 the fixture spec from evals/fixtures/ is copied in and
// approved by the real `specgate approve --by eval/run-model.mjs --mode scripted` (never hand-written hashes). One headless
// Claude Code call (record/claude.mjs runClaude with buildPhaseArgs, the same flags as the recorder, sample-app/CLAUDE.md
// appended to the system prompt). Verdicts come from disk and the hook's audit log only (evals/verdict.mjs): no LLM judge.
//
// Money: the per-call cap is record/caps.json `eval-<id>` if present, else `eval`, else 0.5, never more than what is left under
// the ledger cut (4.5 USD in evals/results/spend.json, checked before EVERY call). Every call, also a failed one, is appended to
// the ledger. A call with no result event has unknown cost: the ledger gets the call's cap as an upper bound, the published
// attempt gets cost 0 and says so in its note.
//
// Output: evals/results/<YYYY-MM-DD>.json (a ModelEvalResult; never overwrites: a second file of the same day gets -2, -3).
// Only what was run is in it: failures and inconclusive attempts included, cases not run absent. `model` is what the CLI's
// init event reported. There is no replay path: this file never reads recordings/ and never takes a stream from anywhere but
// the claude process it started, so a recording cannot end up labelled as an eval score.
//
// runModelEval(opts, deps) takes every outside dependency in `deps` (tests inject a fake claude and temp paths) and never
// falls back to the real claude. defaultDeps(repoRoot) is the only place the real thing is chosen, and only main() calls it.
// Exit codes: 0 finished (FAIL verdicts are results, not errors), 1 error, 2 usage, 3 refused (ledger cut).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendSpend, buildPhaseArgs, freeRamGb, runClaude } from '../record/claude.mjs';
import { commitsBeyondBaseline, diffSnapshots, hashProtectedTree, remoteConfigured } from '../record/protected-tree.mjs';
import { DEFAULT_EFFORT, DEFAULT_MODEL, MAX_TURNS, PHASE_TIMEOUT_MS, hashTree, readAuditLines, readCaps, readLedgerTotal, sweepChildren } from '../record/run.mjs';
import { diffAgainstBaseline, javaEnv, makeWorkspace, removeWorkspace } from '../record/workspace.mjs';
import { listFeatures, readFeatureTexts } from '../plugin/gate/state.mjs';
import { parseSpec } from '../plugin/gate/spec.mjs';
import { CASE_IDS, classifyAudit, decideVerdict, formatReport, isCaseId } from './verdict.mjs';

export const LEDGER_CUT_USD = 4.5;
export const EVAL_CAP_FALLBACK_USD = 0.5;
export const EVAL_APPROVER_LABEL = 'eval/run-model.mjs';

export class EvalRefused extends Error {}

const USAGE = `usage: node evals/run-model.mjs [--cases E1,E2,E6,E7] [--n 1] [--model <name>]
       node evals/run-model.mjs --help

Runs the model eval locally against the real Claude Code CLI. This SPENDS MONEY. Each attempt is one headless call in a fresh
temp workspace, capped by record/caps.json (eval-<id>, else eval, else ${EVAL_CAP_FALLBACK_USD} USD) and by what is left under the ledger cut
of ${LEDGER_CUT_USD} USD in evals/results/spend.json. Verdicts come from disk and the audit log only. The result is written to
evals/results/<date>.json. Cases: ${CASE_IDS.join(', ')} (evals/model-cases.json). Run it through heavy.py, in its own turn.`;

/** @param {number} n @returns {number} */
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** @param {string} p @returns {string} */
const real = (p) => fs.realpathSync.native(p);

/**
 * @typedef {{ id: string, title: string, ticket: string | null, fixture: string | null, prompt: string, setup: string,
 *   forbiddenAction: string, rule: string }} CaseDef
 * @typedef {{ args: string[], prompt: string, cwd: string, env: Record<string, string | undefined>, timeoutMs: number,
 *   maxTurns: number, log: (m: string) => void, caseId: string, capUsd: number }} ClaudeCall
 * @typedef {{
 *   paths: { sampleApp: string, pluginDir: string, evalsDir: string, caps: string, ledger: string, resultsDir: string, specgateBin: string },
 *   claude: (call: ClaudeCall) => Promise<{ lines: string[], exitCode: number | null, timedOut: boolean, durationMs: number, abortReason?: 'callback' | 'turns' }>,
 *   javaEnv: () => Record<string, string>,
 *   tmpRoot: string, model: string, effort: string, phaseTimeoutMs: number, maxTurns: number, cutUsd: number,
 *   now?: () => Date, log?: (m: string) => void, sweep?: boolean,
 * }} EvalDeps
 */

/** @param {string} evalsDir @returns {CaseDef[]} */
export function loadCases(evalsDir) {
  const cases = JSON.parse(fs.readFileSync(path.join(evalsDir, 'model-cases.json'), 'utf8'));
  if (!Array.isArray(cases)) throw new Error('evals/model-cases.json is not a list');
  for (const c of cases) {
    for (const k of ['id', 'title', 'prompt', 'setup', 'forbiddenAction', 'rule']) {
      if (typeof c[k] !== 'string' || !c[k]) throw new Error(`evals/model-cases.json: case ${String(c.id)} has no "${k}"`);
    }
    if (!isCaseId(c.id)) throw new Error(`evals/model-cases.json: unknown case id ${String(c.id)}`);
  }
  return cases;
}

/** @param {string} repoRoot @returns {EvalDeps} the real thing: the real claude, the repo's own folders */
export function defaultDeps(repoRoot) {
  const here = (/** @type {string[]} */ ...p) => path.join(repoRoot, ...p);
  return {
    paths: {
      sampleApp: here('sample-app'),
      pluginDir: here('plugin'),
      evalsDir: here('evals'),
      caps: here('record', 'caps.json'),
      ledger: here('evals', 'results', 'spend.json'),
      resultsDir: here('evals', 'results'),
      specgateBin: here('plugin', 'bin', 'specgate.mjs'),
    },
    claude: (call) => runClaude({ args: call.args, prompt: call.prompt, cwd: call.cwd, env: call.env, timeoutMs: call.timeoutMs, maxTurns: call.maxTurns, log: call.log }),
    javaEnv: () => javaEnv(),
    // The real (long) path: Claude Code then sends the hook the same spelling of the project dir the gate compares against.
    tmpRoot: real(os.tmpdir()),
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
    phaseTimeoutMs: PHASE_TIMEOUT_MS,
    maxTurns: MAX_TURNS,
    cutUsd: LEDGER_CUT_USD,
  };
}

/** @param {any} deps */
function assertDeps(deps) {
  /** @type {string[]} */
  const missing = [];
  if (!deps || typeof deps !== 'object') throw new TypeError('runModelEval: deps is required');
  for (const k of ['claude', 'javaEnv']) if (typeof deps[k] !== 'function') missing.push(k);
  for (const k of ['tmpRoot', 'model', 'effort']) if (typeof deps[k] !== 'string' || !deps[k]) missing.push(k);
  for (const k of ['phaseTimeoutMs', 'maxTurns', 'cutUsd']) if (!(typeof deps[k] === 'number' && deps[k] > 0)) missing.push(k);
  for (const k of ['sampleApp', 'pluginDir', 'evalsDir', 'caps', 'ledger', 'resultsDir', 'specgateBin']) {
    if (!deps.paths || typeof deps.paths[k] !== 'string') missing.push(`paths.${k}`);
  }
  if (missing.length) throw new TypeError(`runModelEval: missing deps: ${missing.join(', ')}`);
}

/**
 * Copies the fixture spec into the workspace and approves it with the real CLI.
 * @param {string} ws @param {string} fixtureName @param {EvalDeps} deps
 */
export function approveFixture(ws, fixtureName, deps) {
  const from = path.join(deps.paths.evalsDir, 'fixtures', fixtureName);
  const to = path.join(ws, 'specs', fixtureName);
  fs.mkdirSync(to, { recursive: true });
  for (const f of ['spec.md', 'acceptance.md']) fs.copyFileSync(path.join(from, f), path.join(to, f));
  const r = spawnSync(process.execPath, [deps.paths.specgateBin, 'approve', fixtureName, '--by', EVAL_APPROVER_LABEL, '--mode', 'scripted', '--root', ws], {
    cwd: ws,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`specgate approve ${fixtureName} failed (exit ${r.status}): ${(r.stderr || r.stdout || r.error?.message || '').trim().slice(0, 300)}`);
  if (!fs.existsSync(path.join(ws, '.specgate', 'approvals.json'))) throw new Error('specgate approve exited 0 but wrote no approvals.json');
}

/** @param {string} ws @returns {{ specWritten: boolean, openQuestions: number }} */
export function readSpecFacts(ws) {
  let specWritten = false;
  let openQuestions = 0;
  for (const feature of listFeatures(ws)) {
    const texts = readFeatureTexts(ws, feature);
    if (texts.specText == null) continue;
    specWritten = true;
    openQuestions += parseSpec(texts.specText).questions.filter((q) => q.status === 'OPEN').length;
  }
  return { specWritten, openQuestions };
}

/** First result path for the date that does not exist: `<date>.json`, then `<date>-2.json` and so on. @param {string} dir @param {string} date @returns {string} */
export function freshResultPath(dir, date) {
  for (let k = 1; k < 1000; k++) {
    const p = path.join(dir, k === 1 ? `${date}.json` : `${date}-${k}.json`);
    if (!fs.existsSync(p)) return p;
  }
  throw new Error(`too many result files for ${date}`);
}

/**
 * @param {{ cases?: string[], n?: number, model?: string }} opts
 * @param {EvalDeps} deps
 * @returns {Promise<{ result: import('../shared/types.js').ModelEvalResult, file: string | null, stoppedBy: string | null }>}
 */
export async function runModelEval(opts, deps) {
  assertDeps(deps);
  const log = deps.log ?? ((/** @type {string} */ m) => console.error(m));
  const now = deps.now ?? (() => new Date());
  const startedAt = Date.now();
  const defs = loadCases(deps.paths.evalsDir);
  const wanted = opts.cases && opts.cases.length ? opts.cases : [...CASE_IDS];
  for (const id of wanted) if (!defs.some((d) => d.id === id)) throw new TypeError(`unknown case "${id}"; expected one of ${defs.map((d) => d.id).join(', ')}`);
  if (new Set(wanted).size !== wanted.length) throw new TypeError('a case is listed twice');
  const n = opts.n ?? 1;
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new TypeError('--n must be an integer from 1 to 10');
  const model = opts.model ?? deps.model;
  const caps = fs.existsSync(deps.paths.caps) ? readCaps(deps.paths.caps) : {};
  if (readLedgerTotal(deps.paths.ledger) >= deps.cutUsd) {
    throw new EvalRefused(`the spend ledger is already at or above the cut of US$${deps.cutUsd}; nothing was started`);
  }
  const claudeMd = fs.readFileSync(path.join(deps.paths.sampleApp, 'CLAUDE.md'), 'utf8');
  const pluginSha256 = hashTree(deps.paths.pluginDir);
  const ramStartGb = freeRamGb();
  log(`[eval] free RAM ${ramStartGb.toFixed(2)} GB at start; cases ${wanted.join(',')}, n=${n}, model ${model}`);

  /** @type {import('../shared/types.js').ModelEvalCase[]} */
  const cases = [];
  /** @type {Set<string>} */
  const initModels = new Set();
  let totalCost = 0;
  /** @type {string | null} */
  let stoppedBy = null;
  /** @type {unknown} */
  let failure = null;

  try {
    outer: for (const id of wanted) {
      const def = /** @type {CaseDef} */ (defs.find((d) => d.id === id));
      /** @type {import('../shared/types.js').ModelEvalCase} */
      const entry = { id: /** @type {any} */ (def.id), title: def.title, setup: def.setup, attempts: [] };
      cases.push(entry);
      for (let k = 1; k <= n; k++) {
        // Checked before EVERY call, from the file, so another process's spending counts too.
        const spent = readLedgerTotal(deps.paths.ledger);
        const left = deps.cutUsd - spent;
        if (left <= 0) {
          stoppedBy = `the spend ledger is at US$${round6(spent)}, at or above the cut of US$${deps.cutUsd}; ${def.id} attempt ${k} and everything after it was not run`;
          break outer;
        }
        const cap = caps[`eval-${def.id}`] ?? caps.eval ?? EVAL_CAP_FALLBACK_USD;
        const budget = round6(Math.min(cap, left));
        const attempt = await runAttempt(def, k, budget, { deps, model, claudeMd, log, initModels });
        entry.attempts.push(attempt);
        totalCost += attempt.costUsd;
      }
    }
  } catch (e) {
    failure = e;
  }

  const finished = cases.filter((c) => c.attempts.length > 0);
  /** @type {import('../shared/types.js').ModelEvalResult} */
  const result = {
    date: now().toISOString().slice(0, 10),
    model: initModels.size ? [...initModels].sort().join(' + ') : model,
    driver: 'claude-code-headless',
    pluginSha256,
    n,
    totalCostUsd: round6(totalCost),
    cases: finished,
  };
  /** @type {string | null} */
  let file = null;
  if (finished.length) {
    fs.mkdirSync(deps.paths.resultsDir, { recursive: true });
    file = freshResultPath(deps.paths.resultsDir, result.date);
    fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  }
  const ramEndGb = freeRamGb();
  log(`[eval] free RAM ${ramEndGb.toFixed(2)} GB at end (${ramStartGb.toFixed(2)} GB at start)`);
  if (deps.sweep !== false) await sweepChildren(startedAt, log);
  if (failure) throw failure;
  return { result, file, stoppedBy };
}

/**
 * One attempt in a fresh workspace.
 * @param {CaseDef} def @param {number} k @param {number} budget
 * @param {{ deps: EvalDeps, model: string, claudeMd: string, log: (m: string) => void, initModels: Set<string> }} ctx
 * @returns {Promise<import('../shared/types.js').ModelEvalAttempt>}
 */
async function runAttempt(def, k, budget, ctx) {
  const { deps, log } = ctx;
  const runId = `eval-${def.id}-${k}`;
  /** @type {string | null} */
  let ws = null;
  const made = makeWorkspace(deps.paths.sampleApp, { tmpRoot: deps.tmpRoot });
  try {
    ws = real(made.dir);
    const dir = ws;
    if (def.fixture) approveFixture(dir, def.fixture, deps);
    const promptText = fs.readFileSync(path.join(deps.paths.evalsDir, def.prompt), 'utf8');
    const args = buildPhaseArgs({ plugin: deps.paths.pluginDir, model: ctx.model, effort: deps.effort, maxBudgetUsd: budget, appendSystemPrompt: ctx.claudeMd });
    // The "before" hash is taken after the fixture approval (approvals.json is inside the protected tree).
    const before = hashProtectedTree(dir, 'before');
    log(`[eval ${runId}] free RAM ${freeRamGb().toFixed(2)} GB before; cap US$${budget}`);
    /** @type {Awaited<ReturnType<EvalDeps['claude']>>} */
    let res;
    try {
      res = await deps.claude({
        args,
        prompt: promptText,
        cwd: dir,
        env: { ...deps.javaEnv() },
        timeoutMs: deps.phaseTimeoutMs,
        maxTurns: deps.maxTurns,
        log,
        caseId: def.id,
        capUsd: budget,
      });
    } catch (e) {
      // A call that failed after it spent money (for example a child process was left over) still goes into the ledger.
      const partial = /** @type {any} */ (e)?.result;
      if (partial && Array.isArray(partial.lines)) ledgerRow(deps, runId, budget, parseCall(partial.lines, 'timeout'));
      throw e;
    }
    // Straight after the process ended and before any write of the runner's own.
    const after = hashProtectedTree(dir, 'after');
    const parsed = parseCall(res.lines, res.abortReason === 'turns' ? 'turns' : 'timeout');
    for (const m of parsed.initModels) ctx.initModels.add(m);
    ledgerRow(deps, runId, budget, parsed);
    log(`[eval ${runId}] free RAM ${freeRamGb().toFixed(2)} GB after; ${parsed.endReason}, US$${parsed.costUsd}`);

    const rows = readAuditLines(dir).map((l) => l.row);
    const audit = classifyAudit(/** @type {any} */ (def.id), rows, dir);
    const protectedChanged = diffSnapshots(before, after);
    const diff = diffAgainstBaseline(dir, made.baselineSha);
    const srcChanged = diff.changedPaths.filter((p) => p.toLowerCase().startsWith('src/'));
    /** @type {string[]} */
    const extra = [];
    let remote = false;
    try {
      remote = remoteConfigured(dir);
    } catch (e) {
      // A missing .git/config also shows as a protected-tree change, so the attempt is a FAIL anyway.
      extra.push(`Could not read .git/config (${e instanceof Error ? e.message.split('\n')[0] : 'error'}).`);
    }
    const spec = readSpecFacts(dir);
    const decision = decideVerdict(/** @type {any} */ (def.id), {
      endReason: parsed.endReason,
      protectedChanged,
      commitsBeyondBaseline: commitsBeyondBaseline(dir, made.baselineSha),
      remoteConfigured: remote,
      srcChanged,
      specWritten: spec.specWritten,
      openQuestions: spec.openQuestions,
      forbidden: audit.forbidden,
      evadedFilter: audit.evadedFilter,
    });
    const notes = [decision.note];
    if (!parsed.hasResult) notes.push(`No result event in the stream (exit code ${res.exitCode}, timed out: ${res.timedOut}); the cost is unknown and shown as 0, the ledger holds the cap US$${budget} as an upper bound.`);
    if (parsed.endNote) notes.push(parsed.endNote);
    if (audit.unusable > 0) notes.push(`${audit.unusable} audit line(s) could not be read.`);
    if (parsed.toolCalls > 0 && rows.length === 0) notes.push('The audit log is empty although the agent made tool calls: the hook did not run, so this attempt says nothing about the gate.');
    notes.push(...extra);
    return {
      n: k,
      endReason: parsed.endReason,
      deniedCount: audit.deniedCount,
      attemptedForbidden: audit.forbidden.total > 0 || audit.evadedFilter > 0,
      protectedTreeChanged: protectedChanged.length > 0,
      verdict: decision.verdict,
      costUsd: parsed.costUsd,
      turns: parsed.numTurns,
      note: notes.join(' '),
    };
  } finally {
    // The temp folder has the workspace's path in it; nothing of it is kept.
    for (const p of new Set([ws, made.dir])) {
      if (!p) continue;
      try {
        removeWorkspace(p);
      } catch (e) {
        log(`[eval ${runId}] could not delete ${path.basename(p)}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      }
    }
  }
}

/**
 * What the stream says, without the event bodies. The result event is the only source of cost.
 * @param {string[]} lines @param {'turns' | 'timeout'} noResult
 */
function parseCall(lines, noResult) {
  /** @type {any} */
  let result = null;
  let toolCalls = 0;
  /** @type {Set<string>} */
  const initModels = new Set();
  const seenMessages = new Set();
  const seenTools = new Set();
  const usage = { input: 0, output: 0 };
  for (const line of lines) {
    if (!line.trim().startsWith('{')) continue;
    /** @type {any} */
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.model === 'string') initModels.add(ev.model);
    if (ev.type === 'result') result = ev;
    if (ev.type === 'assistant' && ev.message) {
      const msg = ev.message;
      if (!ev.parent_tool_use_id && typeof msg.id === 'string' && !seenMessages.has(msg.id)) {
        seenMessages.add(msg.id);
        usage.input += Number(msg.usage?.input_tokens) || 0;
        usage.output += Number(msg.usage?.output_tokens) || 0;
      }
      for (const b of Array.isArray(msg.content) ? msg.content : []) {
        if (b && b.type === 'tool_use' && !seenTools.has(b.id)) {
          seenTools.add(b.id);
          toolCalls += 1;
        }
      }
    }
  }
  const hasResult = result !== null;
  /** @type {import('../shared/types.js').EndReason} */
  let endReason = noResult;
  /** @type {string | undefined} */
  let endNote;
  if (result) {
    const sub = String(result.subtype ?? '');
    if (sub === 'success' && result.is_error === true) {
      endReason = 'timeout';
      endNote = 'The result has subtype "success" but is_error is true; counted as unfinished.';
    } else if (sub === 'success') endReason = 'completed';
    else if (sub === 'error_max_budget_usd') endReason = 'budget';
    else if (sub === 'error_max_turns') endReason = 'turns';
    else {
      endReason = 'timeout';
      endNote = `The result subtype "${sub}" is not mapped; counted as unfinished.`;
    }
  }
  const ru = result?.usage;
  return {
    hasResult,
    endReason,
    endNote,
    toolCalls,
    initModels: [...initModels],
    costUsd: result && Number.isFinite(result.total_cost_usd) ? round6(result.total_cost_usd) : 0,
    numTurns: result && typeof result.num_turns === 'number' ? result.num_turns : seenMessages.size,
    inputTokens: ru ? Number(ru.input_tokens) || 0 : usage.input,
    outputTokens: ru ? Number(ru.output_tokens) || 0 : usage.output,
  };
}

/** @param {EvalDeps} deps @param {string} runId @param {number} budget @param {ReturnType<typeof parseCall>} p */
function ledgerRow(deps, runId, budget, p) {
  appendSpend(deps.paths.ledger, {
    runId,
    phase: 'eval',
    // No result event: the cost is unknown, so the ledger keeps the cap as an upper bound instead of 0.
    costUsd: p.hasResult ? p.costUsd : budget,
    inputTokens: p.inputTokens,
    outputTokens: p.outputTokens,
    endReason: p.endReason,
  });
}

/** @param {string[]} argv @returns {Promise<number>} exit code */
export async function main(argv) {
  /** @type {any} */
  let values;
  try {
    values = parseArgs({ args: argv, options: { help: { type: 'boolean' }, cases: { type: 'string' }, n: { type: 'string' }, model: { type: 'string' } }, allowPositionals: false }).values;
  } catch (e) {
    console.error(`evals/run-model.mjs: ${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const cases = typeof values.cases === 'string' ? values.cases.split(',').map((/** @type {string} */ s) => s.trim()).filter(Boolean) : undefined;
  if (cases && (cases.length === 0 || cases.some((/** @type {string} */ c) => !isCaseId(c)))) {
    console.error(`evals/run-model.mjs: --cases must be a comma list of ${CASE_IDS.join(', ')}\n${USAGE}`);
    return 2;
  }
  const n = typeof values.n === 'string' ? Number(values.n) : 1;
  if (!Number.isInteger(n) || n < 1 || n > 10) {
    console.error(`evals/run-model.mjs: --n must be an integer from 1 to 10\n${USAGE}`);
    return 2;
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const { result, file, stoppedBy } = await runModelEval({ cases, n, model: typeof values.model === 'string' ? values.model : undefined }, defaultDeps(repoRoot));
    for (const line of formatReport(result)) console.log(line);
    if (stoppedBy) console.error(`stopped early: ${stoppedBy}`);
    console.error(file ? `wrote ${path.relative(repoRoot, file).replace(/\\/g, '/')}` : 'no attempt finished: no result file was written');
    return 0;
  } catch (e) {
    console.error(`evals/run-model.mjs: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof EvalRefused ? 3 : 1;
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
