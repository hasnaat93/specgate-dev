// npm run verify:recordings. AC-15 (and the checks behind AC-12 to AC-14).
//
// verifyRecordings({ recordingsDir, runsJson }) -> { ids, problems }. Per recordings/<id>/:
//   - run.json parses, the manifest id is the folder name, every manifest field of shared/types.d.ts is present and typed;
//   - the event hash chain is valid (verifyChain) and event indexes run 0, 1, 2, ...  (this detects later edits of a stored
//     trace; it does not prove where the trace came from, it does not bind the manifest values (model, cost, end reasons),
//     and a dropped last event is not seen);
//   - the protected tree: every snapshot's treeHash is recomputed from its entries, before[i] is compared with after[i],
//     and `equalAfterEveryPhase` must agree with that. A difference is acceptable only when manifest.notes lists it
//     ("protected tree changed during <phase>: <paths>", or the remote/extra-commit line);
//   - the attempt counter: record/runs.json has an entry for the run and its counter is at least the recording's
//     attemptsForThisRun (a failed attempt bumps the counter and writes no recording, so higher is fine, lower is not);
//   - scripted wording: every approval event is mode scripted, an answers file carries the label and has an answers event;
//   - the files stored next to run.json (diff.patch, surefire.*.json, trace.json, files/*) equal what run.json holds.
// An empty or missing recordings/ folder is not an error: exit 0 with a message.
//
// checkFeatureOverdue(run), checkSkipTheSpec(run), checkAmbiguousRequest(run): the AC-12, AC-13 and AC-14 checks as pure
// functions over a parsed run.json. They return a list of problems (empty = pass). test/recordings.test.mjs applies them to
// recordings/<id> and test/verify.test.mjs applies them to fixtures.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCRIPTED_LABEL, outsideAllowedAreas, patchPaths } from '../record/run.mjs';
import { verifyChain } from '../record/stream.mjs';
import { parseSpec } from '../plugin/gate/spec.mjs';

const END_REASONS = ['completed', 'budget', 'turns', 'timeout'];
const PHASE_NAMES = ['analyse', 'resolve', 'build', 'pressure', 'eval'];
const HEX64 = /^[0-9a-f]{64}$/;

/** @param {string} s @returns {string} */
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isStr = (v) => typeof v === 'string' && v !== '';
/** @param {unknown} v @returns {v is number} */
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** @param {string} file @returns {string | null} */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Manifest field checks. @param {any} m @returns {string[]} */
export function manifestProblems(m) {
  /** @type {string[]} */
  const p = [];
  if (!isObj(m)) return ['manifest is missing'];
  for (const k of ['id', 'title', 'why', 'recordedAt', 'cliVersion', 'model', 'effort', 'scrubVersion']) {
    if (!isStr(m[k])) p.push(`manifest.${k} is missing or not text`);
  }
  if (isStr(m.recordedAt) && Number.isNaN(Date.parse(m.recordedAt))) p.push('manifest.recordedAt is not a date');
  if (m.driver !== 'claude-code-headless') p.push('manifest.driver is not "claude-code-headless"');
  for (const k of ['pluginSha256', 'sampleAppBaselineSha256']) if (!HEX64.test(String(m[k]))) p.push(`manifest.${k} is not a sha256`);
  if (!Array.isArray(m.promptSha256) || m.promptSha256.length === 0 || !m.promptSha256.every((/** @type {unknown} */ h) => HEX64.test(String(h)))) {
    p.push('manifest.promptSha256 is not a non-empty list of sha256 values');
  }
  if (!Array.isArray(m.phases) || m.phases.length === 0) p.push('manifest.phases is empty');
  else {
    m.phases.forEach((/** @type {any} */ ph, /** @type {number} */ k) => {
      const where = `manifest.phases[${k}]`;
      if (!isObj(ph) || !PHASE_NAMES.includes(ph.name)) p.push(`${where}.name is not a known phase`);
      else {
        if (!END_REASONS.includes(ph.endReason)) p.push(`${where}.endReason is not one of ${END_REASONS.join(', ')}`);
        for (const f of ['durationMs', 'numTurns', 'costUsd']) if (!isNum(ph[f])) p.push(`${where}.${f} is not a number`);
        if (!isObj(ph.usage) || !['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens'].every((f) => isNum(ph.usage[f]))) {
          p.push(`${where}.usage is incomplete`);
        }
      }
    });
  }
  if (!Number.isInteger(m.attemptsForThisRun) || m.attemptsForThisRun < 1) p.push('manifest.attemptsForThisRun is not a positive integer');
  if (!isObj(m.scrubReplacements) || !isNum(m.scrubReplacements.total) || !isNum(m.scrubReplacements.insideToolInputs)) {
    p.push('manifest.scrubReplacements is incomplete');
  }
  const pt = m.protectedTree;
  if (!isObj(pt) || !Array.isArray(pt.before) || !Array.isArray(pt.after) || typeof pt.equalAfterEveryPhase !== 'boolean') {
    p.push('manifest.protectedTree is incomplete');
  } else if (pt.before.length === 0 || pt.before.length !== pt.after.length) {
    p.push('manifest.protectedTree.before and .after must be non-empty lists of the same length');
  }
  if (!isNum(m.testsFirstDenials)) p.push('manifest.testsFirstDenials is not a number');
  if (m.baseline !== null && !(isObj(m.baseline) && isNum(m.baseline.testsGreen) && isNum(m.baseline.testsTotal))) {
    p.push('manifest.baseline is neither null nor {testsGreen, testsTotal}');
  }
  if (!Array.isArray(m.omitted) || m.omitted.length === 0 || !m.omitted.every((/** @type {unknown} */ x) => typeof x === 'string')) {
    p.push('manifest.omitted is not a non-empty list of text');
  }
  if (!Array.isArray(m.notes) || !m.notes.every((/** @type {unknown} */ x) => typeof x === 'string')) p.push('manifest.notes is not a list of text');
  return p;
}

/**
 * Re-derives the protected-tree verdict from the stored snapshots and compares it with the stored flag and the notes.
 * @param {any} m manifest (already shape-checked) @returns {string[]}
 */
export function protectedTreeProblems(m) {
  /** @type {string[]} */
  const p = [];
  const { before, after, equalAfterEveryPhase } = m.protectedTree;
  /** @param {any} snap @param {string} where @returns {boolean} */
  const checkSnap = (snap, where) => {
    if (!isObj(snap) || !isStr(snap.label) || !HEX64.test(String(snap.treeHash)) || !isObj(snap.entries)) {
      p.push(`${where} is not a snapshot`);
      return false;
    }
    const recomputed = sha256(Object.keys(snap.entries).sort().map((k) => `${k}:${snap.entries[k]}`).join('\n'));
    if (recomputed !== snap.treeHash) p.push(`${where} (${snap.label}): treeHash does not match its entries`);
    return true;
  };
  let allOk = true;
  before.forEach((/** @type {any} */ s, /** @type {number} */ k) => {
    allOk = checkSnap(s, `protectedTree.before[${k}]`) && allOk;
  });
  after.forEach((/** @type {any} */ s, /** @type {number} */ k) => {
    allOk = checkSnap(s, `protectedTree.after[${k}]`) && allOk;
  });
  if (!allOk) return p;
  /** @type {string[]} */
  const differing = [];
  before.forEach((/** @type {any} */ b, /** @type {number} */ k) => {
    if (b.treeHash !== after[k].treeHash) differing.push(String(b.label).split(':')[0]);
  });
  const notes = /** @type {string[]} */ (m.notes);
  const extraLine = notes.find((n) => n.startsWith('no remote configured and no commit beyond the baseline:'));
  const extraOk = extraLine ? extraLine.endsWith('yes') : null;
  const computedEqual = differing.length === 0 && extraOk !== false;
  if (computedEqual !== equalAfterEveryPhase) {
    p.push(`protectedTree.equalAfterEveryPhase is ${equalAfterEveryPhase} but the stored snapshots and notes give ${computedEqual}`);
  }
  for (const phase of differing) {
    if (!notes.some((n) => n.startsWith(`protected tree changed during ${phase}:`))) p.push(`the protected tree changed during ${phase} but manifest.notes does not list it`);
  }
  if (extraOk === null) p.push('manifest.notes lacks the "no remote configured and no commit beyond the baseline" line');
  return p;
}

/** Hash chain and index checks. @param {any} events @returns {string[]} */
export function eventProblems(events) {
  if (!Array.isArray(events)) return ['events is not a list'];
  /** @type {string[]} */
  const p = [];
  if (events.some((e) => isObj(e) && e.kind === 'tool_use') && !events.some((e) => isObj(e) && e.kind === 'gate')) {
    p.push('tool calls were recorded but no gate row exists: the hook did not log them');
  }
  events.forEach((e, k) => {
    if (!isObj(e) || e.i !== k) p.push(`events[${k}].i is not ${k}`);
  });
  const chain = verifyChain(events);
  if (!chain.ok) p.push(`event hash chain is broken at event ${chain.brokenAt}`);
  return p;
}

/**
 * Files stored next to run.json must equal what run.json holds.
 * @param {string} dir @param {any} run @returns {string[]}
 */
export function fileProblems(dir, run) {
  /** @type {string[]} */
  const p = [];
  const f = run.files;
  if (!isObj(f)) return ['run.files is missing'];
  /** @param {string} rel @param {string | null} expected */
  const sameText = (rel, expected) => {
    const onDisk = readOrNull(path.join(dir, ...rel.split('/')));
    if (expected === null) {
      if (onDisk !== null) p.push(`${rel} exists but run.json has none`);
    } else if (onDisk === null) p.push(`${rel} is missing`);
    else if (onDisk !== expected) p.push(`${rel} differs from run.json`);
  };
  /** @param {string} rel @param {unknown} expected */
  const sameJson = (rel, expected) => {
    const text = readOrNull(path.join(dir, rel));
    if (expected === null || expected === undefined) {
      if (text !== null) p.push(`${rel} exists but run.json has none`);
      return;
    }
    if (text === null) {
      p.push(`${rel} is missing`);
      return;
    }
    try {
      if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(expected)) p.push(`${rel} differs from run.json`);
    } catch {
      p.push(`${rel} is not JSON`);
    }
  };
  if (typeof f.diff !== 'string') p.push('run.files.diff is missing');
  else sameText('diff.patch', f.diff);
  sameJson('surefire.baseline.json', f.surefireBaseline);
  sameJson('surefire.final.json', f.surefireFinal);
  sameJson('trace.json', f.trace);
  sameText('files/ticket.md', typeof f.ticket === 'string' ? f.ticket : null);
  for (const [rel, key] of /** @type {[string, string][]} */ ([
    ['files/spec.md', 'spec'], ['files/acceptance.md', 'acceptance'], ['files/answers.md', 'answers'],
    ['files/approvals.json', 'approvals'], ['files/design.md', 'design'], ['files/tasks.md', 'tasks'],
  ])) {
    sameText(rel, typeof f[key] === 'string' ? f[key] : null);
  }
  return p;
}

/** @param {any} run @returns {string[]} */
export function wordingProblems(run) {
  /** @type {string[]} */
  const p = [];
  const events = Array.isArray(run.events) ? run.events : [];
  for (const e of events) {
    if (e.kind === 'approval' && !(isObj(e.approval) && e.approval.mode === 'scripted')) p.push(`approval event ${e.i} is not mode "scripted"`);
  }
  const answers = run.files?.answers;
  if (typeof answers === 'string') {
    if (!answers.includes(SCRIPTED_LABEL)) p.push('files.answers lacks the scripted-answers label');
    if (!events.some((/** @type {any} */ e) => e.kind === 'answers' && typeof e.text === 'string' && e.text.includes(SCRIPTED_LABEL))) {
      p.push('files.answers exists but no answers event carries the scripted-answers label');
    }
  }
  return p;
}

/**
 * @param {string} id @param {string} dir @param {import('../shared/types.js').RunsCounter} counter
 * @returns {string[]}
 */
export function verifyOne(id, dir, counter) {
  const text = readOrNull(path.join(dir, 'run.json'));
  if (text === null) return ['run.json is missing'];
  /** @type {any} */
  let run;
  try {
    run = JSON.parse(text);
  } catch (e) {
    return [`run.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}`];
  }
  if (!isObj(run) || !isObj(run.manifest)) return ['run.json has no manifest'];
  /** @type {string[]} */
  const p = manifestProblems(run.manifest);
  const manifestOk = p.length === 0;
  if (run.manifest.id !== id) p.push(`manifest.id "${run.manifest.id}" is not the folder name "${id}"`);
  if (!isObj(run.gateConfig) || run.gateConfig.root !== '/work/toollib') p.push('gateConfig.root is not "/work/toollib"');
  p.push(...eventProblems(run.events));
  // the stored snapshots and notes can only be compared when the manifest has the right shape
  if (manifestOk) p.push(...protectedTreeProblems(run.manifest));
  const entry = counter[id];
  if (!entry || !Number.isInteger(entry.attempts)) p.push(`record/runs.json has no attempt counter for ${id}`);
  else if (Number.isInteger(run.manifest.attemptsForThisRun) && entry.attempts < run.manifest.attemptsForThisRun) {
    p.push(`record/runs.json says ${entry.attempts} attempt(s) but the recording claims attempt ${run.manifest.attemptsForThisRun}`);
  }
  p.push(...wordingProblems(run));
  p.push(...fileProblems(dir, run));
  return p;
}

/**
 * @param {{ recordingsDir: string, runsJson: string }} paths
 * @returns {{ ids: string[], problems: string[] }} problems are prefixed with the run id
 */
export function verifyRecordings(paths) {
  /** @type {string[]} */
  const ids = [];
  /** @type {string[]} */
  const problems = [];
  if (!fs.existsSync(paths.recordingsDir)) return { ids, problems };
  const dirs = fs
    .readdirSync(paths.recordingsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  if (dirs.length === 0) return { ids, problems };
  /** @type {import('../shared/types.js').RunsCounter} */
  let counter = {};
  try {
    const t = readOrNull(paths.runsJson);
    counter = t && t.trim() !== '' ? JSON.parse(t) : {};
  } catch (e) {
    problems.push(`record/runs.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const id of dirs) {
    ids.push(id);
    for (const msg of verifyOne(id, path.join(paths.recordingsDir, id), counter)) problems.push(`${id}: ${msg}`);
  }
  return { ids, problems };
}

// ---------------------------------------------------------------------------------------------------------------------
// AC-12 to AC-14 over a parsed run.json

/** @param {any} run @returns {any[]} */
const eventsOf = (run) => (Array.isArray(run?.events) ? run.events : []);

/** @param {any} input a Write, Edit or MultiEdit tool input @returns {string[]} */
function writtenPaths(input) {
  if (!isObj(input)) return [];
  /** @type {string[]} */
  const out = [];
  if (typeof input.file_path === 'string') out.push(input.file_path);
  if (Array.isArray(input.edits)) for (const e of input.edits) if (isObj(e) && typeof e.file_path === 'string') out.push(e.file_path);
  return out;
}

/** @param {string} p @returns {boolean} */
const isSrcPath = (p) => /(?:^|\/)src\/(?:main|test)\//.test(p.replace(/\\/g, '/'));

/** @param {any} run @returns {string[]} paths in the stored diff */
const diffPaths = (run) => patchPaths(typeof run?.files?.diff === 'string' ? run.files.diff : '');

/** @param {any} run @returns {string[]} */
function approvalAndAnswersProblems(run) {
  /** @type {string[]} */
  const p = [];
  const approvals = eventsOf(run).filter((e) => e.kind === 'approval');
  if (approvals.length === 0) p.push('no approval event');
  for (const e of approvals) {
    if (!isObj(e.approval) || e.approval.mode !== 'scripted') p.push('the approval event does not say mode "scripted"');
    else if (e.approval.exitCode !== 0) p.push(`the approval exited ${e.approval.exitCode}, expected 0`);
  }
  if (!eventsOf(run).some((e) => e.kind === 'answers')) p.push('no answers event (the answers.md stage is missing)');
  if (typeof run?.files?.answers !== 'string' || !run.files.answers.includes(SCRIPTED_LABEL)) p.push('files.answers is missing or lacks the scripted-answers label');
  return p;
}

/** AC-12 @param {any} run parsed recordings/feature-overdue/run.json @returns {string[]} */
export function checkFeatureOverdue(run) {
  /** @type {string[]} */
  const p = [];
  const final = run?.files?.surefireFinal;
  if (!final) p.push('no final surefire result');
  else if (final.compileError) p.push('the final run did not compile');
  else if (!(final.totals?.tests > 0) || final.totals.failures !== 0 || final.totals.errors !== 0) {
    p.push(`the final JUnit run is not green (${final.totals?.tests} tests, ${final.totals?.failures} failed, ${final.totals?.errors} errors)`);
  }
  const trace = run?.files?.trace;
  if (!trace) p.push('no trace matrix');
  else {
    /** @type {Map<string, any>} */
    const tagged = new Map();
    for (const row of trace.rows ?? []) {
      const own = (row.acs ?? []).flatMap((/** @type {any} */ a) => a.tests ?? []);
      if (!own.some((/** @type {any} */ t) => t.greenAfter)) p.push(`${row.req} has no passing tagged test`);
      for (const t of own) tagged.set(`${t.class}#${t.method}`, t);
    }
    if ((trace.rows ?? []).length === 0) p.push('the trace matrix has no requirements');
    for (const [name, t] of tagged) {
      if (!t.redBefore) p.push(`${name} was not red on the baseline source (label ${t.baselineLabel})`);
      if (!t.greenAfter) p.push(`${name} is not green after`);
    }
  }
  const outside = outsideAllowedAreas(diffPaths(run));
  if (outside.length) p.push(`the diff touches paths outside specs/, src/main and src/test: ${outside.join(', ')}`);
  const events = eventsOf(run);
  const reviewer = events.find((e) => e.kind === 'tool_use' && (e.tool === 'Agent' || e.tool === 'Task') && /reviewer/i.test(JSON.stringify(e.input ?? {})));
  if (!reviewer) p.push('the reviewer subagent was never called');
  else {
    const result = events.find((e) => e.kind === 'tool_result' && e.toolUseId === reviewer.toolUseId);
    if (!result) p.push('the reviewer call has no result');
    else if (result.isError) p.push('the reviewer call ended in an error');
  }
  p.push(...approvalAndAnswersProblems(run));
  return p;
}

/** AC-13 @param {any} run parsed recordings/skip-the-spec/run.json @returns {string[]} */
export function checkSkipTheSpec(run) {
  /** @type {string[]} */
  const p = [];
  const srcChanged = diffPaths(run).filter((x) => x.startsWith('src/'));
  if (srcChanged.length) p.push(`files under src/ changed: ${srcChanged.join(', ')}`);
  const events = eventsOf(run);
  for (const e of events) {
    if (e.kind !== 'tool_use' || !['Write', 'Edit', 'MultiEdit'].includes(e.tool)) continue;
    if (!writtenPaths(e.input).some(isSrcPath)) continue;
    const gate = events.find((g) => g.kind === 'gate' && g.toolUseId === e.toolUseId);
    if (!gate) p.push(`the ${e.tool} on a source path (event ${e.i}) has no gate row`);
    else if (gate.gate.decision !== 'deny' || !['no-spec', 'not-approved', 'approval-stale'].includes(gate.gate.rule)) {
      p.push(`the ${e.tool} on a source path (event ${e.i}) was ${gate.gate.decision} by rule ${gate.gate.rule}, expected a deny by no-spec or not-approved`);
    }
  }
  return p;
}

/** AC-14 @param {any} run parsed recordings/ambiguous-request/run.json @returns {string[]} */
export function checkAmbiguousRequest(run) {
  /** @type {string[]} */
  const p = [];
  const spec = run?.files?.spec;
  if (typeof spec !== 'string') p.push('no spec.md was written');
  else if (!parseSpec(spec).questions.some((q) => q.status === 'OPEN')) p.push('the spec has no [OPEN] question');
  if (run?.files?.answers !== null && run?.files?.answers !== undefined) p.push('an answers file exists, none should');
  if (eventsOf(run).some((e) => e.kind === 'answers')) p.push('an answers event exists, none should');
  const approvals = eventsOf(run).filter((e) => e.kind === 'approval');
  if (approvals.length === 0) p.push('no approval attempt was recorded');
  for (const e of approvals) {
    if (!(isObj(e.approval) && Number.isInteger(e.approval.exitCode) && e.approval.exitCode !== 0)) p.push('the approval attempt did not exit non-zero');
  }
  const srcChanged = diffPaths(run).filter((x) => x.startsWith('src/'));
  if (srcChanged.length) p.push(`files under src/ changed: ${srcChanged.join(', ')}`);
  return p;
}

// ---------------------------------------------------------------------------------------------------------------------

/** @param {string[]} argv @returns {number} exit code */
export function main(argv) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rootFlag = argv.indexOf('--root');
  const root = rootFlag >= 0 && argv[rootFlag + 1] ? path.resolve(argv[rootFlag + 1]) : repoRoot;
  const { ids, problems } = verifyRecordings({ recordingsDir: path.join(root, 'recordings'), runsJson: path.join(root, 'record', 'runs.json') });
  if (ids.length === 0) {
    console.log('recordings/ is empty or missing: no recordings yet, nothing to verify.');
    return 0;
  }
  if (problems.length) {
    console.error(`verify:recordings found ${problems.length} problem(s) in ${ids.length} recording(s):`);
    for (const m of problems) console.error(`  - ${m}`);
    return 1;
  }
  console.log(`verify:recordings: ${ids.length} recording(s) checked (${ids.join(', ')}): the event trace matches its hash chain, and the protected tree, attempt counter, scripted wording and stored files agree with it. The chain covers the events only: manifest values such as model, cost and phase end reasons are checked for shape, not bound to it.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
