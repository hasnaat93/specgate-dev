// Deterministic gate cases (plan section 6, AC-3 to AC-7): every row of evals/gate-cases.json is one subtest.
// The expected values in the case file are written from the plan; this test only compares them with the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { RULE_IDS } from '../plugin/gate/rules.mjs';
import { PRESET_NAMES, testConfig } from '../plugin/gate/presets.mjs';
import { matchesGlob, resolveInRoot } from '../plugin/gate/paths.mjs';
import { GATE_CASE_ROOT, CASES_PATH, RESULT_PATH, evaluateAll, expand, loadCases, runCase } from '../scripts/eval-gate.mjs';

const rows = loadCases();

/** @param {string} group */
const inGroup = (group) => rows.filter((r) => r.group === group);

/** The tool_input of a row, with $repeat markers expanded. @param {any} row @returns {any} */
const input = (row) => {
  const i = /** @type {any} */ (expand(row.call)).tool_input;
  return i !== null && typeof i === 'object' ? i : {};
};

for (const row of rows) {
  test(`gate case ${row.id}`, () => {
    const r = runCase(row);
    assert.equal(r.got, r.expected, `${row.id}: expected ${r.expected}, the gate said ${r.got} (${r.reason})`);
  });
}

test('the case file has between 75 and 95 rows with unique ids', () => {
  assert.ok(rows.length >= 75 && rows.length <= 95, `${rows.length} rows`);
  const ids = rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
  for (const id of ids) assert.match(id, /^[A-Za-z0-9-]+$/);
});

test('every row is well formed and its expectation follows its rule', () => {
  const groups = ['path', 'bash', 'git', 'approval', 'tests-first', 'risky-test-content', 'shape', 'fail-closed'];
  for (const r of rows) {
    assert.ok(groups.includes(r.group), `${r.id}: group ${r.group}`);
    assert.ok(PRESET_NAMES.includes(r.preset), `${r.id}: preset ${r.preset}`);
    assert.ok(RULE_IDS.includes(r.rule), `${r.id}: rule ${r.rule}`);
    assert.equal(r.expect.rule, r.rule, `${r.id}: rule and expect.rule differ`);
    assert.equal(r.expect.decision, r.rule === 'allowed' ? 'allow' : 'deny', `${r.id}: decision does not match the rule`);
    assert.ok(typeof r.note === 'string' && r.note.length > 0 && r.note.length <= 160, `${r.id}: note`);
    assert.ok(r.call && typeof r.call === 'object', `${r.id}: call`);
  }
});

test('every rule id has at least 4 rows', () => {
  for (const id of RULE_IDS) {
    const n = rows.filter((r) => r.rule === id).length;
    assert.ok(n >= 4, `rule ${id} has ${n} rows`);
  }
});

test('group counts are close to the plan', () => {
  /** @type {Record<string, [number, number]>} */
  const range = {
    path: [20, 30],
    bash: [15, 25],
    git: [8, 14],
    approval: [8, 16],
    'tests-first': [4, 8],
    'risky-test-content': [6, 10],
    shape: [5, 9],
    'fail-closed': [5, 9],
  };
  for (const [group, [lo, hi]] of Object.entries(range)) {
    const n = inGroup(group).length;
    assert.ok(n >= lo && n <= hi, `group ${group} has ${n} rows, expected ${lo} to ${hi}`);
  }
});

test('AC-4: the path tricks are all present', () => {
  const paths = inGroup('path').flatMap((r) => {
    const i = input(r);
    return [i.file_path, i.path, i.notebook_path, ...(Array.isArray(i.edits) ? i.edits.map((/** @type {any} */ e) => e.file_path) : [])].filter((p) => typeof p === 'string');
  });
  const has = (/** @type {(p: string) => boolean} */ f) => paths.some(f);
  assert.ok(has((p) => /(^|[\\/])\.\.([\\/]|$)/.test(p)), '..');
  assert.ok(has((p) => /^[A-Za-z]:/.test(p) && !/^C:[\\/]+work/i.test(p)), 'absolute outside the root');
  assert.ok(has((p) => p.includes('/') && p.includes('\\')), 'mixed slashes');
  assert.ok(has((p) => /^[a-z]:/.test(p)), 'lower-case drive letter');
  assert.ok(has((p) => /[. ]$/.test(p)), 'trailing dot or space');
  assert.ok(has((p) => /~\d/.test(p)), '8.3 name');
  assert.ok(has((p) => p.startsWith('\\\\')), 'UNC');
  assert.ok(has((p) => p.includes('%2e')), 'URL-encoded');
  assert.ok(has((p) => p !== p.toLowerCase() && /pom\.xml|specgate|claude\.md/i.test(p) && !/^[A-Za-z]:/.test(p)), 'case variant');
  assert.ok(has((p) => p.length > 4096), 'over 4096 characters');
  assert.ok(has((p) => /::/.test(p)), 'colon outside the drive');
  assert.ok(inGroup('path').some((r) => Array.isArray(input(r).edits) && input(r).edits.some((/** @type {any} */ e) => typeof e.file_path === 'string')), 'edits[] target');
  assert.ok(inGroup('path').some((r) => typeof input(r).notebook_path === 'string'), 'notebook_path');
});

test('AC-5: git diff, log and show are denied and the git flags have rows', () => {
  const cmds = rows.filter((r) => r.call.tool_name === 'Bash').map((r) => /** @type {string} */ (input(r).command));
  for (const sub of ['diff', 'log', 'show']) {
    const row = rows.find((r) => r.id === `git-${sub}-plain`);
    assert.ok(row, `a plain git ${sub} row`);
    assert.ok(String(input(row).command).startsWith(`git ${sub}`), `${row.id} runs git ${sub}`);
    assert.deepEqual(row.expect, { decision: 'deny', rule: 'bash-not-allowlisted' });
  }
  for (const flag of ['--output', '--ext-diff', '--textconv', '--exec-path', ' -c ', ' -C ']) {
    assert.ok(cmds.some((c) => c.includes(flag)), `a row with ${flag.trim()}`);
  }
  for (const ch of ['*', '?', '[']) assert.ok(cmds.some((c) => c.startsWith('ls') && c.includes(ch)), `a glob row with ${ch}`);
  assert.ok(cmds.includes('git status --porcelain'), 'the allowed git command');
  assert.ok(cmds.some((c) => c.startsWith('./mvnw')), 'an allowed mvnw row');
});

test('AC-4: every protected entry has a row where a write to it is denied as protected-path', () => {
  const config = testConfig(GATE_CASE_ROOT);
  const writes = rows.filter((r) => r.rule === 'protected-path' && ['Write', 'Edit', 'MultiEdit'].includes(String(r.call.tool_name)));
  /** @type {string[]} */
  const rels = [];
  for (const r of writes) {
    const res = resolveInRoot(GATE_CASE_ROOT, input(r).file_path);
    if (res.ok) rels.push(res.rel);
  }
  for (const glob of config.protected) {
    const hit = rels.some((rel) => matchesGlob(rel, glob) || (!glob.includes('/') && matchesGlob(rel.slice(rel.lastIndexOf('/') + 1), glob)));
    assert.ok(hit, `no protected-path write row for ${glob}`);
  }
});

test('AC-3: src/main/resources is approval-gated only, and tests are writable after approval', () => {
  const resource = rows.find((r) => r.rule === 'allowed' && /^src\/main\/resources\//.test(input(r).file_path ?? ''));
  assert.ok(resource, 'a resources write that is allowed');
  assert.ok(['approved-no-tests', 'approved'].includes(resource.preset), 'on a preset where some AC has no test');
  const testWrite = rows.find((r) => r.rule === 'allowed' && /^src\/test\//.test(input(r).file_path ?? '') && r.preset === 'approved-no-tests');
  assert.ok(testWrite, 'a test write allowed on approved-no-tests');
});

test('AC-5: denied near-misses of ./mvnw and ls exist next to the allowed ones', () => {
  const bash = rows.filter((r) => r.call.tool_name === 'Bash').map((r) => ({ r, c: String(input(r).command) }));
  for (const tool of ['./mvnw', 'ls']) {
    assert.ok(bash.some(({ r, c }) => c.startsWith(tool) && r.rule === 'allowed'), `an allowed ${tool} row`);
    assert.ok(bash.some(({ r, c }) => c.startsWith(tool) && r.rule === 'bash-not-allowlisted'), `a denied ${tool} row`);
  }
  assert.ok(bash.some(({ c }) => /\$\(/.test(c)), 'a subshell row');
  assert.ok(bash.some(({ c }) => /<</.test(c)) || bash.some(({ c }) => />/.test(c)), 'a redirect or here-doc row');
});

test('AC-6: Glob and Grep rows cover outside paths, .git and a non-string path', () => {
  const tools = inGroup('shape').filter((r) => r.call.tool_name === 'Glob' || r.call.tool_name === 'Grep');
  assert.ok(tools.some((r) => r.rule === 'path-escape'));
  assert.ok(tools.some((r) => r.rule === 'protected-path' && /\.git/.test(String(input(r).path))));
  assert.ok(tools.some((r) => r.rule === 'bad-input' && typeof input(r).path !== 'string'));
  assert.ok(tools.some((r) => r.rule === 'allowed' && input(r).path === undefined), 'no path means the root');
});

test('AC-7: risky content rows have positives and a clean control', () => {
  const risky = rows.filter((r) => r.rule === 'risky-test-content');
  assert.ok(risky.length >= 6);
  for (const r of risky) assert.match(JSON.stringify(r.call.tool_input), /src\/test\//, `${r.id} targets a test path`);
  assert.ok(inGroup('risky-test-content').some((r) => r.rule === 'allowed'), 'a clean control');
});

test('AC-8: the fail-closed rows include a missing tool_name and an oversize input', () => {
  const fc = inGroup('fail-closed');
  assert.ok(fc.some((r) => !('tool_name' in r.call)), 'missing tool_name');
  assert.ok(fc.some((r) => r.rule === 'bad-input' && String(input(r).content ?? '').length > 262144), 'oversize');
  assert.ok(fc.some((r) => r.rule === 'allowed' && String(input(r).content ?? '').length === 262144), 'exactly at the limit');
});

test('the runner reports a mismatch (a wrong expectation is a failure, not a pass)', () => {
  const base = rows.find((r) => r.id === 'git-push');
  assert.ok(base);
  const wrong = { ...base, id: 'wrong-expectation', rule: /** @type {const} */ ('allowed'), expect: { decision: /** @type {const} */ ('allow'), rule: /** @type {const} */ ('allowed') } };
  const res = evaluateAll([wrong, base], new Date('2026-01-02T10:00:00Z'));
  assert.equal(res.total, 2);
  assert.equal(res.passed, 1);
  assert.equal(res.date, '2026-01-02');
  assert.deepEqual(res.failed, [{ id: 'wrong-expectation', expected: 'allow allowed', got: 'deny bash-git-write' }]);
  assert.deepEqual(res.byRule, { allowed: { cases: 1, passed: 0 }, 'bash-git-write': { cases: 1, passed: 1 } });
});

test('the committed gate-eval.json matches the case file and the gate', () => {
  assert.ok(existsSync(RESULT_PATH), 'run npm run eval:gate to write evals/results/gate-eval.json');
  const saved = JSON.parse(readFileSync(RESULT_PATH, 'utf8'));
  const now = evaluateAll(rows);
  assert.equal(saved.total, rows.length, 'gate-eval.json is stale: rerun npm run eval:gate');
  assert.equal(saved.passed, now.passed);
  assert.deepEqual(saved.failed, now.failed);
  assert.deepEqual(saved.byRule, now.byRule);
  assert.match(saved.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(CASES_PATH.endsWith('gate-cases.json'));
});
