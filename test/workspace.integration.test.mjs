// Integration without a JVM: a prepared workspace (spec, acceptance, Java test sources) plus canned surefire JSON.
// specgate approve -> status -> trace, then an edit makes the approval stale. Fixtures are synthetic.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadState } from '../plugin/gate/state.mjs';
import { approvalStatus } from '../plugin/gate/approval.mjs';
import { stopCheck } from '../plugin/gate/trace.mjs';

const CLI = fileURLToPath(new URL('../plugin/bin/specgate.mjs', import.meta.url));
/** @param {string} p */
const fx = (p) => new URL(`./fixtures/${p}`, import.meta.url);
const parent = mkdtempSync(join(tmpdir(), 'specgate integration '));
after(() => rmSync(parent, { recursive: true, force: true }));

const root = join(parent, 'toollib workspace');
mkdirSync(join(root, 'src/test/java/org/lanternst/toollib/loan'), { recursive: true });
cpSync(fx('spec/overdue/'), join(root, 'specs/feature-overdue'), { recursive: true });
cpSync(fx('spec/java/LoanOverdueTest.java'), join(root, 'src/test/java/org/lanternst/toollib/loan/LoanOverdueTest.java'));
const baselineFile = join(parent, 'baseline.json');
const finalFile = join(parent, 'final.json');
cpSync(fx('surefire/baseline-compile-error.json'), baselineFile);
cpSync(fx('surefire/final-green.json'), finalFile);

/** @param {string[]} args */
const cli = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args, '--root', root], { cwd: parent, encoding: 'utf8', timeout: 20000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const stateNow = () => loadState(root, loadConfig(root));

test('1 before approval the feature is held and every AC already has a tagged test', () => {
  const f = stateNow().features[0];
  assert.equal(approvalStatus(f), 'held');
  assert.equal(cli('status').out, 'feature-overdue  approval=held  acs=3  open=0  errors=0\n');
  /** @param {string} name */
  const text = (name) => readFileSync(join(root, 'specs/feature-overdue', name), 'utf8');
  assert.deepEqual(stopCheck({ approved: false, specText: text('spec.md'), acceptanceText: text('acceptance.md'), testsByAc: stateNow().testsByAc }), { ok: true, gaps: [], notes: [] });
});

test('2 specgate approve binds the current text; state and status agree', () => {
  const r = cli('approve', 'feature-overdue', '--by', 'integration test', '--mode', 'scripted');
  assert.equal(r.code, 0, r.err);
  const f = stateNow().features[0];
  assert.equal(approvalStatus(f), 'clear');
  assert.equal(f.approval?.mode, 'scripted');
  assert.match(cli('status').out, /approval=clear/);
});

test('3 specgate trace with canned surefire results: compile-error baseline, green final, assertion flag', () => {
  const r = cli('trace', 'feature-overdue', '--baseline', baselineFile, '--final', finalFile);
  assert.equal(r.code, 0, r.err);
  const m = /** @type {import('../plugin/gate/types.js').TraceMatrix} */ (JSON.parse(r.out));
  assert.equal(m.statement, 'tests exist and passed, not that behaviour is verified');
  const tests = m.rows.flatMap((row) => row.acs.flatMap((a) => a.tests));
  assert.ok(tests.length >= 4);
  assert.ok(tests.every((t) => t.redBefore && t.baselineLabel === 'compile-error' && t.greenAfter));
  assert.deepEqual(m.gaps.map((g) => g.kind), ['no-assertion']);
  assert.match(m.gaps[0].id, /overdueListHasOneRowPerLoan/);
  assert.equal(m.rows[1].acs[0].tests[0].noAssertion, true);
});

test('4 trace with a red final run reports the failing test as a gap and never calls it green', () => {
  const failing = join(parent, 'final-red.json');
  cpSync(fx('surefire/final-one-red.json'), failing);
  const m = /** @type {import('../plugin/gate/types.js').TraceMatrix} */ (JSON.parse(cli('trace', 'feature-overdue', '--baseline', baselineFile, '--final', failing).out));
  const red = m.gaps.filter((g) => g.kind === 'test-red-after');
  assert.deepEqual(red.map((g) => g.id), ['LoanOverdueTest#sundayDoesNotCount']);
  const t = m.rows[2].acs[0].tests.find((x) => x.method === 'sundayDoesNotCount');
  assert.equal(t?.greenAfter, false);
});

test('5 deleting a test removes the AC from testsByAc and the Stop check names the gap', () => {
  const only = join(root, 'src/test/java/org/lanternst/toollib/loan/LoanOverdueTest.java');
  const src = readFileSync(only, 'utf8');
  writeFileSync(only, src.replace(/@ParameterizedTest\s+@Tag\("AC-3"\)\s+void sundayDoesNotCount\(int days\) \{[^}]*\}/, '').replace('@Tags({@Tag("AC-2"), @Tag("AC-3")})', '@Tags({@Tag("AC-2")})'));
  const s = stateNow();
  assert.equal(s.testsByAc['AC-3'], undefined);
  /** @param {string} name */
  const text = (name) => readFileSync(join(root, 'specs/feature-overdue', name), 'utf8');
  const stop = stopCheck({ approved: true, specText: text('spec.md'), acceptanceText: text('acceptance.md'), testsByAc: s.testsByAc });
  assert.equal(stop.ok, false);
  assert.deepEqual(stop.gaps, ['ac-without-test: AC-3 has no test tagged @Tag("AC-3")']);
  writeFileSync(only, src);
});

test('6 editing the approved spec makes the approval stale, and approving again clears it', () => {
  const p = join(root, 'specs/feature-overdue/spec.md');
  const original = readFileSync(p, 'utf8');
  writeFileSync(p, original.replace('one row per loan', 'one row per member'));
  assert.equal(approvalStatus(stateNow().features[0]), 'stale');
  assert.match(cli('status').out, /approval=stale/);
  assert.equal(cli('approve', 'feature-overdue', '--by', 'integration test', '--mode', 'human').code, 0);
  assert.equal(approvalStatus(stateNow().features[0]), 'clear');
  assert.equal(stateNow().features[0].approval?.mode, 'human');
});

test('7 adding an open question after approval blocks a new approval', () => {
  const p = join(root, 'specs/feature-overdue/spec.md');
  writeFileSync(p, readFileSync(p, 'utf8') + '- Q-3 [OPEN] Do holidays count? | proposed: no\n');
  const r = cli('approve', 'feature-overdue', '--by', 'integration test', '--mode', 'human');
  assert.equal(r.code, 1);
  assert.match(r.err, /Q-3 is still \[OPEN\]/);
  assert.equal(approvalStatus(stateNow().features[0]), 'stale', 'the old approval is stale, not silently kept clear');
});
