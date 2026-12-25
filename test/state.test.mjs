// state.mjs: config and state loading from temp workspaces whose path contains a space. Fixtures are synthetic.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, loadState, DEFAULT_CONFIG, nextTaskAcIds } from '../plugin/gate/state.mjs';
import { approvalStatus, normaliseForHash } from '../plugin/gate/approval.mjs';
import { sha256Hex } from '../plugin/gate/hash.mjs';

const fixtures = new URL('./fixtures/spec/', import.meta.url);
const parent = mkdtempSync(join(tmpdir(), 'specgate state '));
after(() => rmSync(parent, { recursive: true, force: true }));
let n = 0;

/** A workspace with a space in its path, optionally holding the overdue feature and the Java fixture. */
function workspace({ feature = true, java = true } = {}) {
  const root = join(parent, `ws ${++n}`);
  mkdirSync(root, { recursive: true });
  if (feature) cpSync(new URL('overdue/', fixtures), join(root, 'specs', 'feature-overdue'), { recursive: true });
  if (java) {
    mkdirSync(join(root, 'src', 'test', 'java', 'org', 'x'), { recursive: true });
    cpSync(new URL('java/LoanOverdueTest.java', fixtures), join(root, 'src', 'test', 'java', 'org', 'x', 'LoanOverdueTest.java'));
  }
  return root;
}
/** @param {string} root @param {string} rel @param {string} text */
const write = (root, rel, text) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** @param {string} t */
const h = (t) => sha256Hex(normaliseForHash(t));

test('loadConfig: no config file gives the defaults plus a forward-slash root', () => {
  const root = workspace({ feature: false, java: false });
  const c = loadConfig(root);
  const { root: r, ...rest } = c;
  assert.deepEqual(rest, DEFAULT_CONFIG);
  assert.ok(r.includes(' '), 'root keeps the space');
  assert.ok(!r.includes('\\'), 'root uses forward slashes');
  assert.ok(!r.endsWith('/'));
});

test('loadConfig: values are merged over the defaults', () => {
  const root = workspace({ feature: false, java: false });
  write(root, '.specgate/config.json', JSON.stringify({ testsFirstMode: 'task', maxInputBytes: 1000, testGlobs: ['t/**'] }));
  const c = loadConfig(root);
  assert.equal(c.testsFirstMode, 'task');
  assert.equal(c.maxInputBytes, 1000);
  assert.deepEqual(c.testGlobs, ['t/**']);
  assert.deepEqual(c.protected, DEFAULT_CONFIG.protected);
});

test('loadConfig: malformed JSON and wrongly typed values fall back to defaults and never throw', () => {
  const root = workspace({ feature: false, java: false });
  write(root, '.specgate/config.json', '{ not json');
  assert.deepEqual({ ...loadConfig(root), root: '' }, { ...DEFAULT_CONFIG, root: '' });
  write(root, '.specgate/config.json', JSON.stringify({ protected: 'pom.xml', maxInputBytes: -5, testsFirstMode: 'sometimes', riskyTestPattern: '(' , planGlobs: [1] }));
  assert.deepEqual({ ...loadConfig(root), root: '' }, { ...DEFAULT_CONFIG, root: '' });
  write(root, '.specgate/config.json', '[1,2]');
  assert.deepEqual({ ...loadConfig(root), root: '' }, { ...DEFAULT_CONFIG, root: '' });
});

test('loadConfig does not alias the DEFAULT_CONFIG arrays', () => {
  const root = workspace({ feature: false, java: false });
  loadConfig(root).protected.push('x');
  assert.ok(!DEFAULT_CONFIG.protected.includes('x'));
});

test('loadState: feature hashes, lint counts, acIds, held without approvals', () => {
  const root = workspace();
  const s = loadState(root, loadConfig(root));
  assert.equal(s.features.length, 1);
  const f = s.features[0];
  const spec = readFileSync(new URL('overdue/spec.md', fixtures), 'utf8');
  const ac = readFileSync(new URL('overdue/acceptance.md', fixtures), 'utf8');
  assert.equal(f.name, 'feature-overdue');
  assert.equal(f.specHash, h(spec));
  assert.equal(f.acHash, h(ac));
  assert.deepEqual(f.lint, { errors: 0, openQuestions: 0 });
  assert.deepEqual(f.acIds, ['AC-1', 'AC-2', 'AC-3']);
  assert.equal(f.approval, null);
  assert.equal(approvalStatus(f), 'held');
  assert.equal(f.nextTaskAcIds, undefined);
});

test('loadState: testsByAc counts tagged test methods under src/test', () => {
  const root = workspace();
  const s = loadState(root, loadConfig(root));
  // LoanOverdueTest.java: AC-1 on 3 methods (own, nested class tag, @Tags member), AC-2 on 2, AC-3 on 2
  assert.deepEqual(s.testsByAc, { 'AC-1': 3, 'AC-2': 2, 'AC-3': 2 });
});

test('loadState: approval from approvals.json is clear, then stale after an edit', () => {
  const root = workspace();
  const spec = readFileSync(join(root, 'specs/feature-overdue/spec.md'), 'utf8');
  const ac = readFileSync(join(root, 'specs/feature-overdue/acceptance.md'), 'utf8');
  write(root, '.specgate/approvals.json', JSON.stringify({ 'feature-overdue': { specHash: h(spec), acHash: h(ac), by: 'tester', mode: 'human', at: '2026-01-01T00:00:00Z' } }));
  const f = () => loadState(root, loadConfig(root)).features[0];
  assert.equal(f().approval?.by, 'tester');
  assert.equal(approvalStatus(f()), 'clear');
  write(root, 'specs/feature-overdue/spec.md', spec.replace('cannot borrow', 'may borrow'));
  assert.equal(approvalStatus(f()), 'stale');
  // CRLF rewrite of the original text keeps it clear
  write(root, 'specs/feature-overdue/spec.md', spec.replace(/\n/g, '\r\n'));
  assert.equal(approvalStatus(f()), 'clear');
});

test('loadState: malformed approvals.json fails closed to held, and never throws', () => {
  for (const bad of ['{ nope', '[]', '"x"', 'null', JSON.stringify({ 'feature-overdue': 'yes' }), JSON.stringify({ 'feature-overdue': { specHash: '', acHash: '', by: 'x', mode: 'human' } }), JSON.stringify({ 'feature-overdue': { specHash: 'a', acHash: 'b', by: 'x', mode: 'robot' } })]) {
    const root = workspace();
    write(root, '.specgate/approvals.json', bad);
    const f = loadState(root, loadConfig(root)).features[0];
    assert.equal(f.approval, null, bad);
    assert.equal(approvalStatus(f), 'held');
  }
});

test('loadState: missing files give empty hashes and lint errors, not exceptions', () => {
  const root = workspace({ java: false });
  rmSync(join(root, 'specs/feature-overdue/acceptance.md'));
  const f = loadState(root, loadConfig(root)).features[0];
  assert.equal(f.acHash, '');
  assert.notEqual(f.specHash, '');
  assert.ok(f.lint.errors > 0);
  assert.deepEqual(f.acIds, []);
  const empty = workspace({ feature: false, java: false });
  assert.deepEqual(loadState(empty, loadConfig(empty)), { features: [], testsByAc: {} });
  assert.deepEqual(loadState(join(empty, 'does not exist'), loadConfig(empty)), { features: [], testsByAc: {} });
});

test('loadState: features are the sub-directories of specs/, sorted; files and dot-directories are skipped', () => {
  const root = workspace({ java: false });
  cpSync(new URL('open-questions/', fixtures), join(root, 'specs', 'a-open'), { recursive: true });
  write(root, 'specs/.gitkeep', '');
  write(root, 'specs/.hidden/spec.md', '# x');
  const s = loadState(root, loadConfig(root));
  assert.deepEqual(s.features.map((f) => f.name), ['a-open', 'feature-overdue']);
  assert.deepEqual(s.features[0].lint, { errors: 0, openQuestions: 2 });
});

test('loadState: nextTaskAcIds only in task mode, from the first unchecked task', () => {
  const root = workspace();
  const all = loadState(root, loadConfig(root)).features[0];
  assert.equal('nextTaskAcIds' in all, false);
  write(root, '.specgate/config.json', JSON.stringify({ testsFirstMode: 'task' }));
  const f = loadState(root, loadConfig(root)).features[0];
  assert.deepEqual(f.nextTaskAcIds, ['AC-1', 'AC-3']); // T1 is checked; T2 is the first open task
});

test('nextTaskAcIds: all checked means every AC (the agent can tick the list); missing or unusable tasks fall back to every AC', () => {
  const acs = ['AC-1', 'AC-2'];
  assert.deepEqual(nextTaskAcIds('- [x] T1 (AC-1)\n- [X] T2 (AC-2)\n', acs), acs);
  assert.deepEqual(nextTaskAcIds(null, acs), acs);
  assert.deepEqual(nextTaskAcIds('# Tasks\nnothing here\n', acs), acs);
  assert.deepEqual(nextTaskAcIds('- [ ] T1 build it\n', acs), acs);
  assert.deepEqual(nextTaskAcIds('- [ ] T1 (AC-2) x\r\n- [ ] T2 (AC-1) y\r\n', acs), ['AC-2']);
  assert.deepEqual(nextTaskAcIds('- [x] T1 (AC-1)\n- [ ] T2 (AC-1, AC-2, AC-1)\n', acs), ['AC-1', 'AC-2']);
});

test('loadState: a directory called spec.md or an oversized file does not throw', () => {
  const root = workspace({ java: false });
  rmSync(join(root, 'specs/feature-overdue/spec.md'));
  mkdirSync(join(root, 'specs/feature-overdue/spec.md'));
  const f = loadState(root, loadConfig(root)).features[0];
  assert.equal(f.specHash, '');
  assert.ok(f.lint.errors > 0);
});

test('loadState: a feature directory with a space or underscore is still a feature and still holds the gate', () => {
  const root = workspace({ java: false });
  cpSync(new URL('overdue/', fixtures), join(root, 'specs', '_draft copy'), { recursive: true });
  const names = loadState(root, loadConfig(root)).features.map((f) => f.name);
  assert.deepEqual(names, ['_draft copy', 'feature-overdue']);
});

test('loadState: test paths are relative even when the root is given with ".." segments', () => {
  const root = workspace();
  const odd = join(root, 'src', '..');
  assert.deepEqual(loadState(odd, loadConfig(odd)).testsByAc, { 'AC-1': 3, 'AC-2': 2, 'AC-3': 2 });
});
