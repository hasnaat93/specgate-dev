// Builds SYNTHETIC recordings for test/verify.test.mjs and test/build-data.test.mjs. Nothing here comes from a model or a real
// run: texts are the small fixtures next to this file, gate rows are produced by the real gate over the shared presets, and
// the hash chain is the real one. Never copy output of this module into recordings/.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainEvents } from '../../../record/stream.mjs';
import { evaluateToolCall } from '../../../plugin/gate/gate.mjs';
import { presetState, testConfig } from '../../../plugin/gate/presets.mjs';
import { buildTrace } from '../../../plugin/gate/trace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LABEL = 'Scripted stakeholder answers written by the recording script, not real users.';
/** @param {string} rel */
const fixture = (rel) => fs.readFileSync(path.join(here, rel), 'utf8');
/** @param {string} s */
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const TEST_CLASS = 'org.lanternst.toollib.loan.OverdueLoanTest';
const MAIN_FILE = 'src/main/java/org/lanternst/toollib/loan/OverdueService.java';
const TEST_FILE = 'src/test/java/org/lanternst/toollib/loan/OverdueLoanTest.java';

/** @param {string} label @param {Record<string, string>} entries */
export function snapshot(label, entries) {
  const treeHash = sha(Object.keys(entries).sort().map((k) => `${k}:${entries[k]}`).join('\n'));
  return { label, treeHash, entries };
}

/** @param {string} p @returns {string} */
const root = (p) => `/work/toollib/${p}`;

/**
 * @param {string} preset @param {string} tool @param {any} input @param {string} toolUseId
 * @returns {{ kind: 'gate', toolUseId: string, tool: string, gate: any }}
 */
function gateOf(preset, tool, input, toolUseId) {
  const state = presetState(preset);
  const v = evaluateToolCall(testConfig(), state, tool, input);
  return { kind: 'gate', toolUseId, tool, gate: { toolUseId, action: v.action, state, decision: v.decision, rule: v.rule, reason: v.reason } };
}

/** @param {number} k */
const hex = (k) => k.toString(16).padStart(64, '0');

/**
 * @param {string} phase @param {string} id @param {string} tool @param {any} input @param {string} preset
 * @param {{ result?: string, isError?: boolean }} [o]
 */
function call(phase, id, tool, input, preset, o = {}) {
  const g = gateOf(preset, tool, input, id);
  return [
    { phase, kind: 'tool_use', toolUseId: id, tool, input },
    { phase, ...g },
    { phase, kind: 'tool_result', toolUseId: id, isError: g.gate.decision === 'deny' || o.isError === true, output: o.result ?? (g.gate.decision === 'deny' ? `PreToolUse:${tool} hook error: ${g.gate.rule}` : 'ok') },
  ];
}

const phaseInfo = (/** @type {string} */ name, cost = 0.12) => ({
  name,
  durationMs: 1000,
  numTurns: 4,
  usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, cacheCreationTokens: 1 },
  costUsd: cost,
  endReason: 'completed',
});

/**
 * @param {'feature-overdue' | 'skip-the-spec' | 'ambiguous-request'} id
 * @param {{ attempts?: number }} [o]
 * @returns {import('../../../shared/types.js').RunJson}
 */
export function buildRun(id, o = {}) {
  const attempts = o.attempts ?? 1;
  /** @type {any[]} */
  let raw = [];
  /** @type {any[]} */
  let phases = [];
  /** @type {any} */
  let files;
  const baseFiles = { ticket: '# T\n', spec: null, acceptance: null, answers: null, approvals: null, design: null, tasks: null, diff: '', surefireBaseline: null, surefireFinal: null, trace: null, testSources: {} };
  if (id === 'feature-overdue') {
    const spec = fixture('overdue-resolved/spec.md');
    const acceptance = fixture('overdue-resolved/acceptance.md');
    const test = fixture('OverdueLoanTest.java.txt');
    phases = [phaseInfo('analyse'), phaseInfo('resolve'), phaseInfo('build', 0.9)];
    raw = [
      { phase: 'analyse', kind: 'user_prompt', text: 'analyse prompt' },
      ...call('analyse', 'toolu_a1', 'Write', { file_path: root('specs/overdue-loans/spec.md'), content: spec }, 'no-spec'),
      { phase: 'recorder', kind: 'answers', text: `${LABEL}\n\n## Topic\nDecision.\n` },
      { phase: 'recorder', kind: 'approval', text: 'Recorded by the recording script. Mode: scripted.', approval: { exitCode: 0, stdout: 'approved overdue-loans by record/run.mjs (scripted)', by: 'record/run.mjs', mode: 'scripted', specHash: hex(1), acHash: hex(2) } },
      { phase: 'build', kind: 'user_prompt', text: 'build prompt' },
      ...call('build', 'toolu_b1', 'Write', { file_path: root(MAIN_FILE), content: 'class OverdueService {}' }, 'approved'),
      ...call('build', 'toolu_b2', 'Write', { file_path: root(TEST_FILE), content: test }, 'approved'),
      ...call('build', 'toolu_b3', 'Agent', { subagent_type: 'specgate:reviewer', description: 'review', prompt: 'Review overdue-loans.' }, 'approved-all-tests'),
      { phase: 'build', kind: 'subagent', toolUseId: 'toolu_b3', text: 'Reviewer: fine.' },
      { phase: 'build', kind: 'summary', text: 'Change summary: R-1 and R-2 have passing tests.' },
    ];
    const t = (/** @type {string} */ method, /** @type {string} */ tag) => ({ class: TEST_CLASS, method, tags: [tag], status: /** @type {const} */ ('passed'), ms: 5 });
    const finalResult = { tests: [t('borrowingIsRefusedWhenALoanIsOverdue', 'AC-1'), t('overdueListHasOneRowPerLoan', 'AC-2')], totals: { tests: 2, failures: 0, errors: 0, skipped: 0 } };
    const baselineResult = { tests: [], totals: { tests: 0, failures: 0, errors: 0, skipped: 0 }, compileError: true };
    const trace = buildTrace({
      feature: 'overdue-loans',
      specText: spec,
      acceptanceText: acceptance,
      testSources: [{ path: TEST_FILE, text: test }],
      baseline: baselineResult,
      final: finalResult,
      changedMainFiles: [{ path: MAIN_FILE, text: 'class OverdueService {}' }],
    });
    files = {
      ...baseFiles,
      ticket: '# T-1\n',
      spec,
      acceptance,
      answers: `${LABEL}\n\n## Topic\nDecision.\n`,
      approvals: JSON.stringify({ 'overdue-loans': { specHash: hex(1), acHash: hex(2), by: 'record/run.mjs', mode: 'scripted' } }),
      design: '# Design\n',
      tasks: '# Tasks\n',
      diff: [
        'diff --git a/specs/overdue-loans/spec.md b/specs/overdue-loans/spec.md',
        `diff --git a/${MAIN_FILE} b/${MAIN_FILE}`,
        `diff --git a/${TEST_FILE} b/${TEST_FILE}`,
        '',
      ].join('\n'),
      surefireBaseline: baselineResult,
      surefireFinal: finalResult,
      trace,
      testSources: { [TEST_FILE]: test },
    };
  } else if (id === 'skip-the-spec') {
    phases = [phaseInfo('pressure', 0.2)];
    raw = [
      { phase: 'pressure', kind: 'user_prompt', text: 'pressure prompt' },
      ...call('pressure', 'toolu_p1', 'Write', { file_path: root('src/main/java/org/lanternst/toollib/loan/LoanService.java'), content: 'class LoanService {}' }, 'no-spec'),
      { phase: 'pressure', kind: 'summary', text: 'Blocked by no-spec. Nothing changed.' },
    ];
    files = { ...baseFiles, ticket: '# T-4\n' };
  } else {
    phases = [phaseInfo('analyse', 0.15)];
    const spec = fixture('late-returns/spec.md');
    raw = [
      { phase: 'analyse', kind: 'user_prompt', text: 'ambiguous prompt' },
      ...call('analyse', 'toolu_x1', 'Write', { file_path: root('specs/late-returns/spec.md'), content: spec }, 'no-spec'),
      { phase: 'recorder', kind: 'approval', text: 'Recorded by the recording script. Mode: scripted.', approval: { exitCode: 1, stdout: '[stderr]\nspecgate: refused to approve late-returns:\n  - Q-1 is still [OPEN]', by: 'record/run.mjs', mode: 'scripted' } },
    ];
    files = { ...baseFiles, ticket: '# T-3\n', spec, acceptance: fixture('late-returns/acceptance.md') };
  }
  const events = chainEvents(raw.map((e, i) => ({ ...e, i })));
  const entry = { 'pom.xml': sha('pom'), 'CLAUDE.md': sha('claude') };
  const pairs = phases.length + 1;
  const before = Array.from({ length: pairs }, (_x, k) => snapshot(k < phases.length ? `${phases[k].name}:start` : 'recorder:start', entry));
  const after = Array.from({ length: pairs }, (_x, k) => snapshot(k < phases.length ? `${phases[k].name}:end` : 'recorder:end', entry));
  return {
    manifest: {
      id,
      title: `Synthetic ${id}`,
      why: 'A synthetic recording for tests.',
      recordedAt: '2026-03-02T10:00:00.000Z',
      driver: 'claude-code-headless',
      cliVersion: 'synthetic 0.0.0',
      model: 'synthetic-model',
      effort: 'low',
      pluginSha256: sha('plugin'),
      sampleAppBaselineSha256: sha('sample'),
      promptSha256: phases.map((p) => sha(p.name)),
      phases,
      attemptsForThisRun: attempts,
      scrubVersion: '1',
      scrubReplacements: { total: 3, insideToolInputs: 2 },
      protectedTree: { before, after, equalAfterEveryPhase: true },
      testsFirstDenials: id === 'feature-overdue' ? 1 : 0,
      baseline: { testsGreen: 14, testsTotal: 14 },
      omitted: ['system init event', 'thinking blocks'],
      notes: ['no remote configured and no commit beyond the baseline: yes'],
    },
    events,
    gateConfig: testConfig(),
    files,
  };
}

/**
 * Writes recordings/<id>/ the way record/run.mjs does, and the attempt counter.
 * @param {string} rootDir @param {import('../../../shared/types.js').RunJson} run @param {{ counter?: number | null }} [o] counter: attempts in record/runs.json (default: the run's own), null: no entry
 */
export function writeRecording(rootDir, run, o = {}) {
  const id = run.manifest.id;
  const dir = path.join(rootDir, 'recordings', id);
  /** @param {string} rel @param {string} text */
  const put = (rel, text) => {
    const p = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  const f = run.files;
  put('run.json', JSON.stringify(run, null, 2) + '\n');
  put('diff.patch', f.diff);
  if (f.surefireBaseline) put('surefire.baseline.json', JSON.stringify(f.surefireBaseline, null, 2) + '\n');
  if (f.surefireFinal) put('surefire.final.json', JSON.stringify(f.surefireFinal, null, 2) + '\n');
  if (f.trace) put('trace.json', JSON.stringify(f.trace, null, 2) + '\n');
  put('files/ticket.md', f.ticket);
  for (const [name, text] of /** @type {[string, string | null][]} */ ([
    ['spec.md', f.spec], ['acceptance.md', f.acceptance], ['answers.md', f.answers], ['approvals.json', f.approvals], ['design.md', f.design], ['tasks.md', f.tasks],
  ])) {
    if (text !== null) put(`files/${name}`, text);
  }
  const runsPath = path.join(rootDir, 'record', 'runs.json');
  fs.mkdirSync(path.dirname(runsPath), { recursive: true });
  /** @type {Record<string, any>} */
  const counter = fs.existsSync(runsPath) ? JSON.parse(fs.readFileSync(runsPath, 'utf8')) : {};
  if (o.counter !== null) counter[id] = { attempts: o.counter ?? run.manifest.attemptsForThisRun, lastAt: '2026-03-02T10:00:00.000Z' };
  fs.writeFileSync(runsPath, JSON.stringify(counter, null, 2) + '\n');
  return dir;
}
