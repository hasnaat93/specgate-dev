// plugin/bin/specgate.mjs: spawned with node from a cwd and --root whose path contains a space. Fixtures are synthetic.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../plugin/bin/specgate.mjs', import.meta.url));
const fixtures = new URL('./fixtures/spec/', import.meta.url);
const parent = mkdtempSync(join(tmpdir(), 'specgate cli '));
after(() => rmSync(parent, { recursive: true, force: true }));
let n = 0;

function workspace(fixture = 'overdue', feature = 'feature-overdue') {
  const root = join(parent, `ws ${++n}`);
  mkdirSync(root, { recursive: true });
  cpSync(new URL(`${fixture}/`, fixtures), join(root, 'specs', feature), { recursive: true });
  return root;
}
/** @param {string[]} args @param {string} cwd */
const run = (args, cwd) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 20000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
/** @param {string} root */
const approvalsOf = (root) => JSON.parse(readFileSync(join(root, '.specgate', 'approvals.json'), 'utf8'));

test('approve writes a hash-bound approval with by, mode and at', () => {
  const root = workspace();
  const r = run(['approve', 'feature-overdue', '--by', 'committee chair', '--mode', 'human', '--root', root], parent);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^approved feature-overdue by committee chair \(human\)/);
  const a = approvalsOf(root)['feature-overdue'];
  assert.match(a.specHash, /^[0-9a-f]{64}$/);
  assert.match(a.acHash, /^[0-9a-f]{64}$/);
  assert.equal(a.by, 'committee chair');
  assert.equal(a.mode, 'human');
  assert.ok(!Number.isNaN(Date.parse(a.at)));
  assert.deepEqual(readdirSync(join(root, '.specgate')), ['approvals.json'], 'no temp file left behind');
});

test('approve uses the current directory when --root is not given', () => {
  const root = workspace();
  const r = run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'scripted'], root);
  assert.equal(r.code, 0, r.err);
  assert.equal(approvalsOf(root)['feature-overdue'].mode, 'scripted');
});

test('approve refuses while a question is [OPEN]: exit 1, reasons on stderr, nothing written', () => {
  const root = workspace('open-questions', 'ambiguous');
  const r = run(['approve', 'ambiguous', '--by', 'x', '--mode', 'scripted', '--root', root], parent);
  assert.equal(r.code, 1);
  assert.match(r.err, /Q-1 is still \[OPEN\]/);
  assert.match(r.err, /Q-2 is still \[OPEN\]/);
  assert.equal(existsSync(join(root, '.specgate', 'approvals.json')), false);
});

test('approve refuses on lint errors', () => {
  const root = workspace();
  const p = join(root, 'specs/feature-overdue/acceptance.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace('(covers R-3)', '(covers R-8)'));
  const r = run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.equal(r.code, 1);
  assert.match(r.err, /requirement-without-ac/);
  assert.match(r.err, /ac-unknown-requirement/);
});

test('approve merges: other features are kept, the same feature is replaced', () => {
  const root = workspace();
  cpSync(new URL('overdue/', fixtures), join(root, 'specs', 'other'), { recursive: true });
  mkdirSync(join(root, '.specgate'));
  writeFileSync(join(root, '.specgate/approvals.json'), JSON.stringify({ legacy: { specHash: 'a', acHash: 'b', by: 'old', mode: 'human' } }));
  assert.equal(run(['approve', 'feature-overdue', '--by', 'one', '--mode', 'human', '--root', root], parent).code, 0);
  assert.equal(run(['approve', 'other', '--by', 'two', '--mode', 'scripted', '--root', root], parent).code, 0);
  assert.equal(run(['approve', 'other', '--by', 'three', '--mode', 'human', '--root', root], parent).code, 0);
  const a = approvalsOf(root);
  assert.deepEqual(Object.keys(a).sort(), ['feature-overdue', 'legacy', 'other']);
  assert.equal(a.legacy.by, 'old');
  assert.equal(a['feature-overdue'].by, 'one');
  assert.equal(a.other.by, 'three');
});

test('approve will not overwrite a malformed approvals.json', () => {
  const root = workspace();
  mkdirSync(join(root, '.specgate'));
  writeFileSync(join(root, '.specgate/approvals.json'), '{ broken');
  const r = run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a JSON object/);
  assert.equal(readFileSync(join(root, '.specgate/approvals.json'), 'utf8'), '{ broken');
});

test('approve: usage errors exit 2 (no --by, bad --mode, no feature, unknown flag, path-like feature name)', () => {
  const root = workspace();
  const base = ['--root', root];
  assert.equal(run(['approve', 'feature-overdue', '--mode', 'human', ...base], parent).code, 2);
  assert.equal(run(['approve', 'feature-overdue', '--by', 'x', ...base], parent).code, 2);
  assert.equal(run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'robot', ...base], parent).code, 2);
  assert.equal(run(['approve', '--by', 'x', '--mode', 'human', ...base], parent).code, 2);
  assert.equal(run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--force', ...base], parent).code, 2);
  assert.equal(existsSync(join(root, '.specgate')), false);
  const bad = run(['approve', '../escape', '--by', 'x', '--mode', 'human', ...base], parent);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /no feature named/);
  assert.equal(run(['approve', 'nope', '--by', 'x', '--mode', 'human', ...base], parent).code, 1);
});

test('status: held, clear, stale, with AC and open-question counts', () => {
  const root = workspace();
  cpSync(new URL('open-questions/', fixtures), join(root, 'specs', 'a-ask'), { recursive: true });
  /** @param {string} name @returns {string} */
  const line = (name) => run(['status', '--root', root], parent).out.split('\n').find((l) => l.startsWith(`${name} `)) ?? '';
  assert.equal(line('feature-overdue'), 'feature-overdue  approval=held  acs=3  open=0  errors=0');
  assert.equal(line('a-ask'), 'a-ask  approval=held  acs=1  open=2  errors=0');
  run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.match(line('feature-overdue'), /approval=clear/);
  const p = join(root, 'specs/feature-overdue/spec.md');
  writeFileSync(p, readFileSync(p, 'utf8') + '\n- A-2 One more assumption.\n');
  assert.match(line('feature-overdue'), /approval=stale/);
});

test('status with no features says so and exits 0', () => {
  const root = join(parent, 'empty ws');
  mkdirSync(root);
  const r = run(['status', '--root', root], parent);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'no features under specs/\n');
});

test('lint prints JSON keyed by feature; exit 1 only when there are errors', () => {
  const root = workspace();
  const ok = run(['lint', '--root', root], parent);
  assert.equal(ok.code, 0);
  assert.deepEqual(JSON.parse(ok.out), { 'feature-overdue': { errors: [], openQuestions: [], warnings: [] } });
  const p = join(root, 'specs/feature-overdue/spec.md');
  writeFileSync(p, readFileSync(p, 'utf8') + '- R-4 [data] Nobody covers this.\n');
  const bad = run(['lint', 'feature-overdue', '--root', root], parent);
  assert.equal(bad.code, 1);
  assert.equal(JSON.parse(bad.out)['feature-overdue'].errors[0].code, 'requirement-without-ac');
  assert.equal(run(['lint', 'nope', '--root', root], parent).code, 1);
});

test('lint: open questions alone do not fail', () => {
  const root = workspace('open-questions', 'ambiguous');
  const r = run(['lint', '--root', root], parent);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out).ambiguous.openQuestions, ['Q-1', 'Q-2']);
});

test('trace prints the matrix JSON with the fixed statement', () => {
  const root = workspace();
  const r = run(['trace', '--root', root], parent);
  assert.equal(r.code, 0, r.err);
  const m = JSON.parse(r.out);
  assert.equal(m.feature, 'feature-overdue');
  assert.equal(m.statement, 'tests exist and passed, not that behaviour is verified');
  assert.deepEqual(m.rows.map((/** @type {{ req: string }} */ x) => x.req), ['R-1', 'R-2', 'R-3']);
  assert.ok(m.gaps.some((/** @type {{ kind: string }} */ g) => g.kind === 'ac-without-test'));
});

test('trace: several features need a name; unreadable --baseline is a usage error', () => {
  const root = workspace();
  cpSync(new URL('overdue/', fixtures), join(root, 'specs', 'other'), { recursive: true });
  assert.equal(run(['trace', '--root', root], parent).code, 2);
  assert.equal(run(['trace', 'other', '--root', root], parent).code, 0);
  const bad = run(['trace', 'other', '--baseline', join(root, 'missing.json'), '--root', root], parent);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--baseline: cannot read/);
  writeFileSync(join(root, 'x.json'), '{"nope":1}');
  assert.equal(run(['trace', 'other', '--final', join(root, 'x.json'), '--root', root], parent).code, 2);
});

test('check: dry run through the gate, exit 1 for a deny, 0 for an allow, 2 for unreadable JSON', () => {
  const denied = run(['check', '{"tool_name":"Bash","tool_input":{"command":"git push"}}', '--root', parent], parent);
  assert.equal(denied.code, 1);
  assert.equal(JSON.parse(denied.out).rule, 'bash-git-write');
  const allowed = run(['check', '{"tool_name":"Bash","tool_input":{"command":"pwd"}}', '--root', parent], parent);
  assert.equal(allowed.code, 0);
  assert.equal(JSON.parse(allowed.out).decision, 'allow');
  assert.equal(run(['check', '{', '--root', parent], parent).code, 2);
  assert.equal(run(['check', '--root', parent], parent).code, 2);
});

test('no command and unknown command are usage errors, exit 2', () => {
  assert.equal(run([], parent).code, 2);
  assert.equal(run(['frobnicate'], parent).code, 2);
  assert.match(run(['frobnicate'], parent).err, /usage:/);
});

test('CLI output never contains the workspace path', () => {
  const root = workspace();
  const r = run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.ok(!r.out.includes(root) && !r.err.includes(root));
});

test('a feature directory with a space can be approved and shows in status', () => {
  const root = workspace('overdue', 'feature with space');
  const r = run(['approve', 'feature with space', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.equal(r.code, 0, r.err);
  assert.match(run(['status', '--root', root], parent).out, /^feature with space  approval=clear/);
});

test('approve refuses a RESOLVED question that has no answer', () => {
  const root = workspace();
  const p = join(root, 'specs/feature-overdue/spec.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace(' | answer: Yes, at once.', ''));
  const r = run(['approve', 'feature-overdue', '--by', 'x', '--mode', 'human', '--root', root], parent);
  assert.equal(r.code, 1);
  assert.match(r.err, /Q-2 is \[RESOLVED\] but has no/);
});
