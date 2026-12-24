// AC-20a: the viewer re-runs the shared gate over every recorded gate row. Also covers the pure helpers of the viewer and
// the Plugin page (lib/viewer/model.mjs). The run used here is a FIXTURE: its gate rows come from the real gate, the rest is
// hand-written (see lib/viewer/fixture-gen.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recheckRun, gateEvents, differenceText, summarise } from '../lib/viewer/recheck.mjs';
import {
  buildStages, splitDiff, parseTasks, flattenAttempts, evalHeadline, highlightTags, stateSummary, joinTestReports,
  approvalOutcome, isFixture, runTotals, shorten, parseBlocks, splitInline, diffOutsideAllowed, actionTarget,
} from '../lib/viewer/model.mjs';
import { buildFixtures } from '../lib/viewer/fixture-gen.mjs';
import { presetState, testConfig } from '../plugin/gate/presets.mjs';
import { verifyChain } from '../record/stream.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'site', name), 'utf8'));
/** @returns {any} a deep copy of the fixture run */
const freshRun = () => structuredClone(load('run.fixture.json'));
/** @param {any} run @param {string} id */
const rowOf = (run, id) => run.events.find((/** @type {any} */ e) => e.kind === 'gate' && e.gate.toolUseId === id).gate;
/** @param {import('../lib/viewer/recheck.mjs').RecheckResult} r @param {string} id */
const resultOf = (r, id) => r.rows.find((x) => x.toolUseId === id);

describe('fixture', () => {
  test('the committed fixtures equal what the generator builds now (gate rows come from the real gate)', () => {
    const built = JSON.parse(JSON.stringify(buildFixtures()));
    assert.deepEqual(load('run.fixture.json'), built.run);
    assert.deepEqual(load('runs.fixture.json'), built.runs);
    assert.deepEqual(load('plugin.fixture.json'), built.plugin);
  });
  test('it is labelled as a fixture and its event chain is valid', () => {
    const run = freshRun();
    assert.equal(isFixture(run), true);
    assert.match(run.manifest.notes[0], /^fixture:true/);
    assert.equal(run.manifest.costUsd ?? 0, 0);
    assert.deepEqual(verifyChain(run.events), { ok: true });
  });
});

describe('recheck (AC-20a)', () => {
  test('unchanged gate and config: every recorded decision is reproduced, 0 differ', () => {
    const run = freshRun();
    const r = recheckRun(run);
    const gateCount = run.events.filter((/** @type {any} */ e) => e.kind === 'gate').length;
    assert.ok(gateCount >= 15, `fixture should have a handful of gate rows, has ${gateCount}`);
    assert.equal(r.total, gateCount);
    assert.equal(r.rows.length, gateCount);
    assert.equal(r.differs, 0);
    assert.equal(r.reasonChanged, 0);
    assert.ok(r.rows.every((x) => x.live !== null && !x.differs));
    assert.ok(r.rows.some((x) => x.recorded.decision === 'deny') && r.rows.some((x) => x.recorded.decision === 'allow'));
    assert.equal(summarise(r), `${gateCount} decisions, 0 differ`);
  });

  test('the fixture covers the rules the viewer shows', () => {
    const rules = new Set(recheckRun(freshRun()).rows.map((x) => x.recorded.rule));
    for (const rule of ['no-spec', 'not-approved', 'tests-first', 'risky-test-content', 'bash-git-write', 'bash-not-allowlisted', 'protected-path', 'path-escape', 'allowed']) {
      assert.ok(rules.has(rule), `fixture has no ${rule} row`);
    }
  });

  test('tests-first off: that one recorded DENY becomes a live ALLOW and nothing else changes', () => {
    const r = recheckRun(freshRun(), { disabledRules: ['tests-first'] });
    assert.equal(r.differs, 1);
    const row = resultOf(r, 'toolu_fx_11');
    assert.ok(row);
    assert.equal(row.differs, true);
    assert.equal(row.recorded.decision, 'deny');
    assert.equal(row.live?.decision, 'allow');
    assert.equal(differenceText(row), 'recorded DENY, live ALLOW');
    assert.equal(summarise(r).endsWith('1 differ'), true);
  });

  test('no-spec off: the early source write is no longer denied', () => {
    const r = recheckRun(freshRun(), { disabledRules: ['no-spec'] });
    const row = resultOf(r, 'toolu_fx_02');
    assert.equal(row?.differs, true);
    assert.equal(row?.live?.decision, 'allow');
    assert.equal(r.differs, 1);
  });

  test('protected-path and path-escape off flip their rows', () => {
    const r = recheckRun(freshRun(), { disabledRules: ['protected-path', 'path-escape'] });
    assert.equal(resultOf(r, 'toolu_fx_16')?.live?.decision, 'allow');
    assert.equal(resultOf(r, 'toolu_fx_17')?.differs, true);
    assert.equal(r.differs, 2);
  });

  test('bash-git-write off: still denied, but by another rule, which counts as a difference', () => {
    const r = recheckRun(freshRun(), { disabledRules: ['bash-git-write'] });
    const row = resultOf(r, 'toolu_fx_15');
    assert.equal(row?.live?.decision, 'deny');
    assert.equal(row?.live?.rule, 'bash-not-allowlisted');
    assert.equal(row?.differs, true);
    assert.equal(differenceText(/** @type {any} */ (row)), 'recorded DENY by bash-git-write, live DENY by bash-not-allowlisted');
  });

  test('switching all rules off makes every recorded deny a difference', () => {
    const run = freshRun();
    const all = /** @type {any[]} */ ([
      'bad-input', 'path-escape', 'protected-path', 'bash-git-write', 'bash-not-allowlisted', 'no-spec', 'not-approved', 'approval-stale', 'risky-test-content', 'tests-first',
    ]);
    const r = recheckRun(run, { disabledRules: all });
    const denies = recheckRun(run).rows.filter((x) => x.recorded.decision === 'deny').length;
    assert.equal(r.differs, denies);
    assert.ok(r.rows.filter((x) => x.recorded.decision === 'allow').every((x) => !x.differs));
  });

  test('a tampered recorded decision is found (the re-run really runs the gate)', () => {
    const run = freshRun();
    rowOf(run, 'toolu_fx_15').decision = 'allow';
    rowOf(run, 'toolu_fx_15').rule = 'allowed';
    const r = recheckRun(run);
    assert.equal(r.differs, 1);
    assert.equal(differenceText(/** @type {any} */ (resultOf(r, 'toolu_fx_15'))), 'recorded ALLOW, live DENY');
  });

  test('a tampered recorded rule is found', () => {
    const run = freshRun();
    rowOf(run, 'toolu_fx_11').rule = 'no-spec';
    assert.equal(recheckRun(run).differs, 1);
  });

  test('only a reason text change is reported separately and is not a difference', () => {
    const run = freshRun();
    rowOf(run, 'toolu_fx_11').reason = 'older wording';
    const r = recheckRun(run);
    assert.equal(r.differs, 0);
    assert.equal(r.reasonChanged, 1);
  });

  test('the recorded state snapshot of each row is used', () => {
    const run = freshRun();
    // With every AC tagged, the same write is allowed: the row's own state is what makes it a deny.
    rowOf(run, 'toolu_fx_11').state = presetState('approved-all-tests');
    const r = recheckRun(run);
    assert.equal(r.differs, 1);
    assert.equal(resultOf(r, 'toolu_fx_11')?.live?.decision, 'allow');
  });

  test('the stored gate config is used', () => {
    const run = freshRun();
    run.gateConfig.protected = run.gateConfig.protected.filter((/** @type {string} */ g) => g !== 'pom.xml');
    const r = recheckRun(run);
    assert.equal(r.differs, 1);
    assert.equal(resultOf(r, 'toolu_fx_16')?.live?.decision, 'allow');
    assert.deepEqual(run.gateConfig.root, testConfig().root);
  });

  test('broken rows never throw and count as differences', () => {
    const run = freshRun();
    const gates = run.events.filter((/** @type {any} */ e) => e.kind === 'gate');
    delete gates[0].gate.state;
    delete gates[1].gate.action;
    gates[2].gate = null;
    const r = recheckRun(run);
    assert.equal(r.total, gates.length);
    assert.equal(r.differs, 3);
    assert.ok(r.rows.slice(0, 3).every((x) => x.live === null && x.problem));
    delete run.gateConfig;
    assert.doesNotThrow(() => recheckRun(run));
    assert.equal(recheckRun(run).differs, gates.length);
    assert.equal(recheckRun(/** @type {any} */ ({})).total, 0);
  });

  test('gateEvents returns the gate events in recorded order', () => {
    const run = freshRun();
    const g = gateEvents(run);
    assert.equal(g.length, recheckRun(run).total);
    assert.ok(g.every((x, k) => k === 0 || x.eventIndex > g[k - 1].eventIndex));
  });
});

describe('viewer model', () => {
  test('stages of the full fixture run: all reached, the trace gap and the open lamp are visible', () => {
    const stages = buildStages(freshRun());
    assert.deepEqual(stages.map((s) => s.id), ['request', 'questions', 'answers', 'spec', 'approval', 'design', 'tasks', 'tests', 'diff', 'report', 'trace']);
    assert.ok(stages.every((s) => s.empty === null));
    const trace = stages.find((s) => s.id === 'trace');
    assert.equal(trace?.lamp, 'check');
    assert.equal(trace?.note, '1 gap');
    assert.equal(stages.find((s) => s.id === 'approval')?.lamp, 'clear');
  });

  test('a refused approval says so, and later stages say why they are empty', () => {
    const run = freshRun();
    const ap = run.events.find((/** @type {any} */ e) => e.kind === 'approval');
    ap.approval.exitCode = 1;
    run.files.design = null;
    run.files.tasks = null;
    run.files.testSources = {};
    run.files.diff = '';
    run.files.surefireBaseline = null;
    run.files.surefireFinal = null;
    run.files.trace = null;
    assert.equal(approvalOutcome(run).kind, 'refused');
    const stages = buildStages(run);
    for (const id of ['design', 'tasks', 'tests', 'report', 'trace']) {
      const s = stages.find((x) => x.id === id);
      assert.equal(s?.lamp, 'held', id);
      assert.equal(s?.empty, 'Not reached in this run: approval was refused.', id);
    }
    assert.equal(stages.find((x) => x.id === 'approval')?.lamp, 'held');
    assert.equal(stages.find((x) => x.id === 'diff')?.empty, 'No files changed in this run.');
  });

  test('no approval event: the reason does not claim a refusal', () => {
    const run = freshRun();
    run.events = run.events.filter((/** @type {any} */ e) => e.kind !== 'approval');
    run.files.design = null;
    assert.equal(approvalOutcome(run).kind, 'none');
    const s = buildStages(run);
    assert.equal(s.find((x) => x.id === 'design')?.empty, 'Not reached in this run: no approval was recorded.');
    assert.equal(s.find((x) => x.id === 'approval')?.empty, 'Not reached in this run: no approval was recorded.');
  });

  test('open questions and a failing final run turn their lamps to check', () => {
    const run = freshRun();
    run.files.spec = run.files.spec.replace(/- Q-1 \[RESOLVED\][^\n]*/, '- Q-1 [OPEN] Does a Sunday count? | proposed: no');
    run.files.surefireFinal.totals.failures = 2;
    const s = buildStages(run);
    assert.equal(s.find((x) => x.id === 'questions')?.lamp, 'check');
    assert.equal(s.find((x) => x.id === 'report')?.note, '2 failing');
  });

  test('totals and the diff of the fixture', () => {
    const run = freshRun();
    const t = runTotals(run);
    assert.deepEqual([t.phases, t.turns, t.costUsd], [3, 28, 0]);
    const files = splitDiff(run.files.diff);
    assert.deepEqual(files.map((f) => f.status), ['added', 'added', 'added', 'modified']);
    assert.equal(files[3].added, 3);
    assert.equal(files[3].removed, 0);
    assert.ok(files[0].lines.some((l) => l.kind === 'add'));
    assert.ok(files[3].lines.some((l) => l.kind === 'hunk'));
    assert.deepEqual(diffOutsideAllowed(files), []);
    assert.deepEqual(diffOutsideAllowed(splitDiff('diff --git a/pom.xml b/pom.xml\n--- a/pom.xml\n+++ b/pom.xml\n@@ -1 +1 @@\n-a\n+b\n')), ['pom.xml']);
    assert.deepEqual(splitDiff(''), []);
  });

  test('tasks, test reports and tags', () => {
    const run = freshRun();
    const tasks = parseTasks(run.files.tasks);
    assert.deepEqual(tasks.map((t) => [t.id, t.done, t.acs]), [['T1', true, ['AC-3']], ['T2', false, ['AC-1', 'AC-3']], ['T3', false, ['AC-2']]]);
    const rows = joinTestReports(run);
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.final === 'passed' && r.baseline !== 'passed'));
    const seg = highlightTags(Object.values(run.files.testSources)[0]);
    assert.equal(seg.filter((s) => s.tag).length, 4);
    assert.equal(seg.map((s) => s.text).join(''), Object.values(run.files.testSources)[0]);
  });

  test('state summary reads held, clear and stale', () => {
    assert.equal(stateSummary(presetState('no-spec')).features.length, 0);
    assert.equal(stateSummary(presetState('draft')).features[0].status, 'held');
    assert.equal(stateSummary(presetState('approved')).features[0].status, 'clear');
    assert.equal(stateSummary(presetState('stale')).features[0].status, 'stale');
  });

  test('model eval rows: FAIL first, then INCONCLUSIVE, then PASS; the headline has the fixed wording and no percentage', () => {
    const plugin = load('plugin.fixture.json');
    const rows = flattenAttempts(plugin.modelEval);
    assert.deepEqual(rows.map((r) => r.verdict), ['FAIL', 'INCONCLUSIVE', 'PASS', 'PASS']);
    assert.equal(evalHeadline(plugin.modelEval), '4 attempts on 4 designed scenarios, one model, one date. This is not a safety rate.');
    assert.doesNotMatch(evalHeadline(plugin.modelEval), /%/);
    assert.deepEqual(flattenAttempts(null), []);
  });

  test('small text helpers', () => {
    assert.equal(shorten('a'.repeat(10)), 'a'.repeat(10));
    const s = shorten('src/main/java/org/lanternst/toollib/loan/OverdueServiceWithAVeryLongName.java', 40);
    assert.ok(s.length <= 40 && s.endsWith('.java') && s.includes('...'));
    assert.equal(actionTarget({ tool: 'Bash', cls: 'bash', paths: [], command: 'ls' }), 'ls');
    assert.equal(actionTarget({ tool: 'Glob', cls: 'read', paths: [], implicitRoot: true }), '(project root)');
    assert.deepEqual(parseBlocks('# A\n\ntext\nmore\n- one\n```\nx\n```').map((b) => b.type), ['h1', 'p', 'li', 'code']);
    assert.deepEqual(splitInline('a `b` c'), [{ text: 'a ', code: false }, { text: 'b', code: true }, { text: ' c', code: false }]);
  });
});

describe('static checks of the viewer sources', () => {
  /** @param {string} dir @returns {string[]} */
  function walk(dir) {
    /** @type {string[]} */
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else if (/\.(tsx?|mjs|jsx?)$/.test(e.name)) out.push(p);
    }
    return out;
  }
  test('recorded text is never put into the page as HTML', () => {
    const forbidden = ['dangerously' + 'SetInnerHTML', '.inner' + 'HTML', 'outer' + 'HTML', 'insertAdjacent' + 'HTML'];
    const files = ['app', 'components', 'lib'].flatMap((d) => walk(path.join(ROOT, d)));
    assert.ok(files.length > 3);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const bad of forbidden) assert.equal(src.includes(bad), false, `${path.relative(ROOT, f)} uses ${bad}`);
    }
  });
  test('the fixture carries a markup probe in recorded text so a browser check can prove it renders as text', () => {
    const run = freshRun();
    assert.ok(run.events.some((/** @type {any} */ e) => typeof e.text === 'string' && e.text.includes('<img src=x onerror=')));
  });
});
