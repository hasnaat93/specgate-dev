// AC-9: the Stop hook, run as the real process. When the spec stage is incomplete, or the spec is approved and an
// acceptance criterion has no tagged test, it blocks ONCE with the gaps; with stop_hook_active: true it allows. A crash,
// unreadable input or no features at all allow. Fixtures are synthetic (test/fixtures/spec).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { hashText } from '../plugin/gate/state.mjs';
import { PRESET_NAMES } from '../plugin/gate/presets.mjs';
import { PLUGIN_DIR, PRESET_FEATURE, cleanEnv, envWith, materialisePreset, optIn, runHook, stopPath, tempDir, write } from './fixtures/hooks/project.mjs';

const parent = tempDir('specgate stop');
after(() => rmSync(parent, { recursive: true, force: true }));

/** @type {Record<string, string>} */
const projects = {};
before(() => {
  for (const name of PRESET_NAMES) {
    projects[name] = join(parent, `project ${name}`);
    mkdirSync(projects[name], { recursive: true });
    materialisePreset(projects[name], name);
  }
});

/**
 * @param {string} root @param {unknown} input @param {{ raw?: string, plugin?: string, env?: NodeJS.ProcessEnv, cwd?: string }} [opts]
 */
function stop(root, input, opts = {}) {
  const env = opts.env ?? envWith(root);
  const r = runHook(stopPath(opts.plugin), { input: opts.raw ?? JSON.stringify(input), cwd: opts.cwd ?? root, env });
  const out = r.stdout.trim() === '' ? null : JSON.parse(r.stdout);
  return { ...r, out };
}

/** @param {ReturnType<typeof stop>} r */
function assertBlock(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(r.out).sort(), ['decision', 'reason']);
  assert.equal(r.out.decision, 'block');
  assert.equal(typeof r.out.reason, 'string');
  return /** @type {string} */ (r.out.reason);
}

/** @param {ReturnType<typeof stop>} r */
function assertAllow(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', 'allow prints nothing');
}

test('no features under specs/: nothing was started, so allow', () => {
  assertAllow(stop(projects['no-spec'], {}));
});

test('before approval: a complete spec stage with open questions is allowed (open questions are only noted)', () => {
  assertAllow(stop(projects['open-questions'], { stop_hook_active: false }));
});

test('before approval: a clean draft is allowed', () => {
  assertAllow(stop(projects['draft'], {}));
});

test('before approval: a missing acceptance.md blocks once, naming the gap, and the second call allows', () => {
  const root = join(parent, 'half spec');
  mkdirSync(join(root, 'specs', 'f'), { recursive: true });
  optIn(root);
  cpSync(join(projects['draft'], 'specs', PRESET_FEATURE, 'spec.md'), join(root, 'specs', 'f', 'spec.md'));
  const first = stop(root, { stop_hook_active: false });
  const reason = assertBlock(first);
  assert.match(reason, /f:/);
  assert.match(reason, /acceptance\.md is missing/);
  assertAllow(stop(root, { stop_hook_active: true }));
  // the same state with the flag absent blocks again: the hook keeps no state, the flag is the only memory
  assertBlock(stop(root, {}));
});

test('before approval: a requirement with no acceptance criterion is a structural gap and blocks', () => {
  const root = join(parent, 'uncovered');
  cpSync(join(projects['draft'], 'specs'), join(root, 'specs'), { recursive: true });
  optIn(root);
  const spec = join(root, 'specs', PRESET_FEATURE, 'spec.md');
  writeFileSync(spec, `${readFileSync(spec, 'utf8')}\n- R-9 [functional] Nothing covers this.\n`);
  assert.match(assertBlock(stop(root, {})), /R-9/);
});

test('after approval: no tagged tests at all blocks and lists every AC', () => {
  const reason = assertBlock(stop(projects['approved-no-tests'], {}));
  for (const ac of ['AC-1', 'AC-2', 'AC-3']) assert.match(reason, new RegExp(`ac-without-test: ${ac}\\b`));
});

test('after approval: only AC-1 has a test, so the block names AC-2 and AC-3 and not AC-1', () => {
  const reason = assertBlock(stop(projects['approved'], {}));
  assert.match(reason, /AC-2/);
  assert.match(reason, /AC-3/);
  assert.doesNotMatch(reason, /ac-without-test: AC-1\b/);
});

test('after approval: blocks once, then allows with stop_hook_active true', () => {
  assertBlock(stop(projects['approved'], { stop_hook_active: false }));
  assertAllow(stop(projects['approved'], { stop_hook_active: true }));
});

test('after approval with every AC tested: allow', () => {
  assertAllow(stop(projects['approved-all-tests'], {}));
});

test('after approval, a question that is still open blocks (the approval is written by hand: the CLI would refuse)', () => {
  const root = join(parent, 'approved but open');
  cpSync(projects['approved-all-tests'], root, { recursive: true });
  const dir = join(root, 'specs', PRESET_FEATURE);
  writeFileSync(join(dir, 'spec.md'), `${readFileSync(join(dir, 'spec.md'), 'utf8')}- Q-9 [OPEN] Is this still undecided? | proposed: yes\n`);
  const approval = { specHash: hashText(readFileSync(join(dir, 'spec.md'), 'utf8')), acHash: hashText(readFileSync(join(dir, 'acceptance.md'), 'utf8')), by: 'test', mode: 'scripted' };
  write(root, '.specgate/approvals.json', JSON.stringify({ [PRESET_FEATURE]: approval }));
  const cli = spawnSync(process.execPath, [join(PLUGIN_DIR, 'bin', 'specgate.mjs'), 'status', '--root', root], { encoding: 'utf8' });
  assert.match(cli.stdout, /approval=clear/);
  assert.match(assertBlock(stop(root, {})), /open-question: Q-9/);
});

test('a stale approval counts as not approved: only the spec stage is checked, and a structural gap still blocks', () => {
  const reason = assertBlock(stop(projects['stale'], {}));
  assert.match(reason, /R-9/);
  assert.doesNotMatch(reason, /ac-without-test/);
});

test('a stale approval with no tests at all does not ask for tests: the tests-per-criterion check is for an approved spec only', () => {
  const root = join(parent, 'stale without tests');
  cpSync(projects['stale'], root, { recursive: true });
  rmSync(join(root, 'src'), { recursive: true, force: true });
  const reason = assertBlock(stop(root, {}));
  assert.match(reason, /R-9/);
  assert.doesNotMatch(reason, /ac-without-test/);
});

test('two features: the block names only the one with gaps', () => {
  const root = join(parent, 'two features');
  cpSync(projects['approved-all-tests'], root, { recursive: true });
  const other = join(root, 'specs', 'other');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'spec.md'), '# Spec: other\n');
  const reason = assertBlock(stop(root, {}));
  assert.match(reason, /other:/);
  assert.doesNotMatch(reason, new RegExp(`${PRESET_FEATURE}:`));
});

test('the block reason is a plain sentence that says what to do', () => {
  const reason = assertBlock(stop(projects['approved-no-tests'], {}));
  assert.match(reason, /not complete/);
  assert.match(reason, /Fix these now/);
});

test('the project dir comes from the hook input cwd when CLAUDE_PROJECT_DIR is unset, from a cwd with a space', () => {
  const root = projects['approved-no-tests'];
  const env = cleanEnv();
  const r = stop(root, { cwd: root }, { env, cwd: parent });
  assertBlock(r);
});

test('unreadable input allows, whatever the project holds: garbage, empty, a list, null, oversize', () => {
  const root = projects['approved-no-tests'];
  for (const raw of ['not json', '', '[1]', 'null', JSON.stringify({ x: 'y'.repeat(300000) })]) {
    assertAllow(stop(root, null, { raw }));
  }
});

test('a crash allows: the hook module cannot be loaded, or throws', () => {
  const root = projects['approved-no-tests'];
  const broken = join(parent, 'broken plugin');
  cpSync(PLUGIN_DIR, broken, { recursive: true });
  writeFileSync(join(broken, 'hooks', 'hook-core.mjs'), 'export const x = ;\n');
  assertAllow(stop(root, {}, { plugin: broken }));
  const throwing = join(parent, 'throwing plugin');
  cpSync(PLUGIN_DIR, throwing, { recursive: true });
  const gate = join(throwing, 'gate', 'trace.mjs');
  writeFileSync(gate, readFileSync(gate, 'utf8').replace('export function stopCheck(input) {', 'export function stopCheck(input) {\n  throw new Error("boom");'));
  assertAllow(stop(root, {}, { plugin: throwing }));
});

test('a missing project dir allows', () => {
  assertAllow(stop(parent, {}, { env: envWith(join(parent, 'nope')) }));
});

test('the stop hook never writes an audit row or any file', () => {
  const root = join(parent, 'no writes');
  cpSync(projects['approved-no-tests'], root, { recursive: true });
  const had = existsSync(join(root, '.specgate', 'audit.jsonl'));
  assertBlock(stop(root, {}));
  assert.equal(existsSync(join(root, '.specgate', 'audit.jsonl')), had);
});

test('a plugin dir with a space works', () => {
  const copy = join(parent, 'plugin dir with space');
  cpSync(PLUGIN_DIR, copy, { recursive: true });
  assertBlock(stop(projects['approved-no-tests'], {}, { plugin: copy }));
  write(parent, 'marker.txt', 'x');
});

test('a project that has not opted in (no .specgate/config.json) is left alone, even with a gap', () => {
  const root = join(parent, 'not opted in');
  mkdirSync(join(root, 'specs', 'f'), { recursive: true });
  cpSync(join(projects['draft'], 'specs', PRESET_FEATURE, 'spec.md'), join(root, 'specs', 'f', 'spec.md'));
  assertAllow(stop(root, {}));
});
