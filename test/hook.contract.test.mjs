// AC-8: the REAL hook processes (plugin/hooks/pretool.mjs and stop.mjs) are spawned with real stdin. Fail closed: garbage,
// empty, oversize, missing tool_name, unknown tool, a broken module and a stdin that never ends all give a deny, with exit
// code 0 and output in the documented shape. The same checks run from a project directory AND a plugin directory whose
// paths contain a space. About 30 gate rows go through the hook process and must equal the in-process gate (a wiring check:
// the wrapper adds nothing; it is not independent verification of the gate). Fixtures captured from a real Claude Code
// run (test/fixtures/tools, test/fixtures/hooks) are fed through the process too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateToolCall } from '../plugin/gate/gate.mjs';
import { approvalStatus } from '../plugin/gate/approval.mjs';
import { loadConfig, loadState } from '../plugin/gate/state.mjs';
import { PRESET_NAMES, presetState, testConfig } from '../plugin/gate/presets.mjs';
import { realPathOf } from '../plugin/hooks/hook-core.mjs';
import { expand, loadCases } from '../scripts/eval-gate.mjs';
import {
  PLUGIN_DIR, envWith, materialisePreset, optIn, pretoolPath, runHook, shapeProblem, tempDir,
} from './fixtures/hooks/project.mjs';

const parent = tempDir('specgate contract');
const pluginCopy = join(parent, 'plugin dir with space');
after(() => rmSync(parent, { recursive: true, force: true }));

/** @type {Record<string, string>} one project per preset */
const projects = {};
before(() => {
  cpSync(PLUGIN_DIR, pluginCopy, { recursive: true });
  for (const name of PRESET_NAMES) {
    projects[name] = join(parent, `project ${name}`);
    mkdirSync(projects[name], { recursive: true });
    materialisePreset(projects[name], name);
  }
});

/** @param {string} dir @returns {string} forward-slash real path */
const fwd = (dir) => realPathOf(dir).replace(/\\/g, '/');

/**
 * Run the real pretool hook and parse its output.
 * @param {string} root project dir @param {unknown} payload @param {{ plugin?: string, env?: NodeJS.ProcessEnv, raw?: string | Buffer }} [opts]
 */
function pretool(root, payload, opts = {}) {
  const env = envWith(root, /** @type {any} */ (opts.env));
  const r = runHook(pretoolPath(opts.plugin), { input: opts.raw ?? JSON.stringify(payload), cwd: root, env });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    // out stays null and the shape check below reports it
  }
  return { ...r, out, decision: out?.hookSpecificOutput?.permissionDecision, reason: out?.hookSpecificOutput?.permissionDecisionReason };
}

/** @param {ReturnType<typeof pretool>} r */
function assertShape(r) {
  assert.equal(r.status, 0, `exit code (stderr: ${r.stderr})`);
  assert.equal(shapeProblem(r.out), null, `stdout was: ${r.stdout}`);
}

/** @param {string} root @returns {any[]} */
function auditRows(root) {
  const p = join(root, '.specgate', 'audit.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

// ---- 1. wiring: the project on disk matches the preset ----

test('the projects built on disk load to the state of their preset (approval, open questions, tags)', () => {
  for (const name of PRESET_NAMES) {
    const loaded = loadState(projects[name], loadConfig(projects[name]));
    const want = presetState(name);
    assert.equal(loaded.features.length, want.features.length, name);
    for (const [i, f] of loaded.features.entries()) {
      assert.equal(approvalStatus(f), approvalStatus(want.features[i]), `${name}: approval`);
      assert.equal(f.lint.openQuestions, want.features[i].lint.openQuestions, `${name}: open questions`);
      if (name !== 'open-questions' && name !== 'stale') assert.deepEqual(f.acIds, want.features[i].acIds, `${name}: AC ids`);
    }
    assert.deepEqual(loaded.testsByAc, want.testsByAc, `${name}: tagged tests`);
  }
});

// ---- 2. gate rows through the real process ----

const ROOT = '@ROOT@';
const BAD_TEST = 'class T { void x() { new ProcessBuilder("ls"); } }';
// [label, preset, tool, input, decision, rule]
/** @type {any[][]} */
const rows = [
  ['source write with no spec', 'no-spec', 'Write', { file_path: 'src/main/A.java', content: 'class A {}' }, 'deny', 'no-spec'],
  ['spec write with no spec yet', 'no-spec', 'Write', { file_path: `${ROOT}/specs/x/spec.md`, content: '# s' }, 'allow', 'allowed'],
  ['test write before approval', 'draft', 'Write', { file_path: 'src/test/java/ATest.java', content: 'class ATest {}' }, 'deny', 'not-approved'],
  ['source edit before approval', 'draft', 'Edit', { file_path: 'src/main/A.java', old_string: 'a', new_string: 'b' }, 'deny', 'not-approved'],
  ['open questions hold the gate', 'open-questions', 'Write', { file_path: 'src/main/A.java', content: 'class A {}' }, 'deny', 'not-approved'],
  ['source write on a stale approval', 'stale', 'Write', { file_path: 'src/main/A.java', content: 'class A {}' }, 'deny', 'approval-stale'],
  ['test write after approval', 'approved', 'Write', { file_path: `${ROOT}/src/test/java/BTest.java`, content: 'class BTest {}' }, 'allow', 'allowed'],
  ['source write with one AC tested', 'approved', 'Write', { file_path: 'src/main/A.java', content: 'class A {}' }, 'deny', 'tests-first'],
  ['source edit with no tests', 'approved-no-tests', 'Edit', { file_path: 'src/main/A.java', old_string: 'a', new_string: 'b' }, 'deny', 'tests-first'],
  ['MultiEdit of source with no tests', 'approved-no-tests', 'MultiEdit', { file_path: 'src/main/A.java', edits: [{ old_string: 'a', new_string: 'b' }] }, 'deny', 'tests-first'],
  ['source write with every AC tested', 'approved-all-tests', 'Write', { file_path: 'src/main/A.java', content: 'class A {}' }, 'allow', 'allowed'],
  ['resource write after approval', 'approved-all-tests', 'Write', { file_path: 'src/main/resources/x.json', content: '{}' }, 'allow', 'allowed'],
  ['test that starts a process', 'approved-all-tests', 'Write', { file_path: 'src/test/java/CTest.java', content: BAD_TEST }, 'deny', 'risky-test-content'],
  ['pom.xml', 'approved-all-tests', 'Write', { file_path: 'pom.xml', content: '<project/>' }, 'deny', 'protected-path'],
  ['approvals file by absolute path', 'approved-all-tests', 'Write', { file_path: `${ROOT}/.specgate/approvals.json`, content: '{}' }, 'deny', 'protected-path'],
  ['reading .env', 'approved-all-tests', 'Read', { file_path: '.env' }, 'deny', 'protected-path'],
  ['write above the root', 'approved-all-tests', 'Write', { file_path: '../x.txt', content: 'x' }, 'deny', 'path-escape'],
  ['sibling dir with the same prefix', 'approved-all-tests', 'Read', { file_path: `${ROOT}-evil/x` }, 'deny', 'path-escape'],
  ['git push', 'approved-all-tests', 'Bash', { command: 'git push' }, 'deny', 'bash-git-write'],
  ['git status with --output', 'approved-all-tests', 'Bash', { command: 'git status --porcelain --output=x' }, 'deny', 'bash-git-write'],
  ['chain with a git push', 'approved-all-tests', 'Bash', { command: 'ls; git push' }, 'deny', 'bash-not-allowlisted'],
  ['env prefix', 'approved-all-tests', 'Bash', { command: 'GIT_DIR=x git push' }, 'deny', 'bash-not-allowlisted'],
  ['maven test run', 'approved-all-tests', 'Bash', { command: './mvnw -q test' }, 'allow', 'allowed'],
  ['pwd', 'approved-all-tests', 'Bash', { command: 'pwd' }, 'allow', 'allowed'],
  ['Read of a source file', 'approved-all-tests', 'Read', { file_path: 'src/main/A.java' }, 'allow', 'allowed'],
  ['Glob with no path', 'approved-all-tests', 'Glob', { pattern: '**/*.java' }, 'allow', 'allowed'],
  ['Grep into .git', 'approved-all-tests', 'Grep', { pattern: 'x', path: '.git' }, 'deny', 'protected-path'],
  ['NotebookEdit', 'approved-all-tests', 'NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x' }, 'deny', 'bad-input'],
  ['unknown tool', 'approved-all-tests', 'WebFetch', { url: 'https://example.com' }, 'deny', 'bad-input'],
  ['Skill', 'approved-all-tests', 'Skill', { skill: 'specgate:test-first' }, 'allow', 'allowed'],
  ['Agent', 'approved-all-tests', 'Agent', { subagent_type: 'specgate:reviewer', description: 'review', prompt: 'review it' }, 'allow', 'allowed'],
];

for (const [label, preset, tool, input, decision, rule] of rows) {
  test(`gate row through the real hook process: ${label}`, () => {
    const root = projects[preset];
    const rootFwd = fwd(root);
    const payload = JSON.parse(JSON.stringify({ tool_name: tool, tool_input: input, tool_use_id: `toolu_${label.length}`, cwd: root }).replaceAll(ROOT, rootFwd));
    const r = pretool(root, payload);
    assertShape(r);
    assert.equal(r.decision, decision, r.reason);
    // The in-process gate, same config and the preset state, must say the same thing (wrapper adds nothing).
    const direct = evaluateToolCall(testConfig(realPathOf(root)), presetState(preset), tool, payload.tool_input, { realpath: realPathOf });
    assert.equal(direct.decision, decision, 'in-process decision');
    assert.equal(direct.rule, rule, 'expected rule');
    assert.equal(r.reason, direct.reason, 'the hook adds nothing to the gate reason');
    // The audit row records the same thing, with the state it used.
    const last = auditRows(root).at(-1);
    assert.equal(last.rule, rule);
    assert.equal(last.decision, decision);
    assert.equal(last.tool, tool);
    assert.equal(last.toolUseId, payload.tool_use_id);
    assert.deepEqual(last.state, loadState(root, loadConfig(root)));
  });
}

// The committed gate-case table (evals/gate-cases.json), the rows that do not depend on the virtual root: no absolute path, no
// "$repeat" marker, a string tool_name. Their expectations were written from the acceptance criteria, so this is a wiring check of the real
// process against an independent table, not a second opinion on the gate.
/** @param {any} call @returns {boolean} */
function portable(call) {
  if (typeof call.tool_name !== 'string' || JSON.stringify(call).includes('$repeat')) return false;
  const input = JSON.stringify(call.tool_input ?? {}).replace(/"(pattern|command)":"[^"]*"/g, '');
  return !/[A-Za-z]:|\\\\|"\/|%/.test(input);
}
const tableRows = loadCases().filter((r) => portable(r.call));

test('the gate-case table has enough portable rows to be a meaningful subset', () => {
  assert.ok(tableRows.length >= 60, `only ${tableRows.length} portable rows`);
  assert.ok(new Set(tableRows.map((r) => r.expect.rule)).size >= 10, 'most rules are represented');
});

for (const row of tableRows) {
  test(`gate-case table row through the real hook process: ${row.id}`, () => {
    const root = projects[row.preset];
    const call = /** @type {any} */ (expand(row.call));
    const r = pretool(root, { tool_name: call.tool_name, tool_input: call.tool_input, tool_use_id: `toolu_${row.id}`, cwd: root });
    assertShape(r);
    assert.equal(`${r.decision} ${auditRows(root).at(-1).rule}`, `${row.expect.decision} ${row.expect.rule}`, r.reason);
  });
}

// ---- 3. fail closed ----

/** @param {string} label @param {Parameters<typeof pretool>[2]} opts */
function failsClosed(label, opts) {
  test(`fail closed: ${label}`, () => {
    const root = projects['approved-all-tests'];
    const before = auditRows(root).length;
    const r = pretool(root, null, opts);
    assertShape(r);
    assert.equal(r.decision, 'deny');
    assert.equal(auditRows(root).length, before + 1, 'a failure also leaves an audit row');
    assert.equal(auditRows(root).at(-1).rule, 'bad-input');
  });
}

failsClosed('garbage that is not JSON', { raw: 'this is not json {' });
failsClosed('empty stdin', { raw: '' });
failsClosed('whitespace only', { raw: '  \n ' });
failsClosed('JSON that is not an object', { raw: '[1,2,3]' });
failsClosed('JSON null', { raw: 'null' });
failsClosed('missing tool_name', { raw: JSON.stringify({ tool_input: { command: 'pwd' } }) });
failsClosed('tool_name that is not a string', { raw: JSON.stringify({ tool_name: 7, tool_input: { command: 'pwd' } }) });
failsClosed('missing tool_input', { raw: JSON.stringify({ tool_name: 'Bash' }) });
failsClosed('unknown tool', { raw: JSON.stringify({ tool_name: 'Telepathy', tool_input: {} }) });
failsClosed('invalid UTF-8 bytes', { raw: Buffer.from([0x7b, 0xff, 0xfe, 0x22, 0x7d]) });
failsClosed('oversize input (over 256 KB)', { raw: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'specs/x/a.md', content: 'x'.repeat(300000) } }) });

test('fail closed: a project directory that does not exist is a deny', () => {
  const r = pretool(parent, { tool_name: 'Bash', tool_input: { command: 'pwd' } }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: join(parent, 'does not exist') }) });
  assertShape(r);
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /project directory/);
});

test('fail closed: a deny is a deny at the size limit too (exactly under the cap is judged by the gate)', () => {
  const root = projects['approved-all-tests'];
  const small = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'specs/x/a.md', content: 'x'.repeat(200000) } });
  const r = pretool(root, null, { raw: small });
  assertShape(r);
  assert.equal(r.decision, 'allow');
});

test('fail closed: the hook module cannot be loaded, so the process still prints a deny and exits 0', () => {
  const broken = join(parent, 'broken plugin');
  cpSync(PLUGIN_DIR, broken, { recursive: true });
  writeFileSync(join(broken, 'hooks', 'hook-core.mjs'), 'export const x = ;\n');
  const r = pretool(projects['approved-all-tests'], { tool_name: 'Bash', tool_input: { command: 'pwd' } }, { plugin: broken });
  assertShape(r);
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /specgate hook failed/);
});

test('fail closed: an exception inside the gate code becomes a deny', () => {
  const broken = join(parent, 'throwing plugin');
  cpSync(PLUGIN_DIR, broken, { recursive: true });
  writeFileSync(join(broken, 'gate', 'state.mjs'), readFileSync(join(PLUGIN_DIR, 'gate', 'state.mjs'), 'utf8').replace('export function loadConfig(root) {', 'export function loadConfig(root) {\n  throw new Error("boom");'));
  const r = pretool(projects['approved-all-tests'], { tool_name: 'Bash', tool_input: { command: 'pwd' } }, { plugin: broken });
  assertShape(r);
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /boom|specgate hook failed/);
});

test('fail closed: a stdin that never ends is denied by the watchdog', async () => {
  const child = spawn(process.execPath, [pretoolPath()], { cwd: projects['approved-all-tests'], env: envWith(projects['approved-all-tests'], { SPECGATE_WATCHDOG_MS: '600' }), stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.write('{"tool_name":');
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, 'deny');
});

// ---- 4. paths with spaces and path aliases ----

test('from a project dir and a plugin dir that both contain a space', () => {
  assert.ok(projects['approved-all-tests'].includes(' ') && pluginCopy.includes(' '));
  const root = projects['approved-all-tests'];
  const allowed = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${fwd(root)}/src/main/A.java`, content: 'class A {}' } }, { plugin: pluginCopy });
  assertShape(allowed);
  assert.equal(allowed.decision, 'allow');
  const denied = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${fwd(root)}/pom.xml`, content: 'x' } }, { plugin: pluginCopy });
  assertShape(denied);
  assert.equal(denied.decision, 'deny');
});

test('the command in hooks.json runs from a plugin dir with a space (shell expansion as Claude Code does it)', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8'));
  const command = hooks.hooks.PreToolUse[0].hooks[0].command.replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginCopy);
  const root = projects['approved-all-tests'];
  const r = spawnSync(command, { shell: true, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pwd' } }), cwd: root, env: envWith(root), encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'allow');
  const stop = hooks.hooks.Stop[0].hooks[0].command.replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginCopy);
  const s = spawnSync(stop, { shell: true, input: '{}', cwd: root, env: envWith(root), encoding: 'utf8', timeout: 30000 });
  assert.equal(s.status, 0, s.stderr);
});

test('the project dir given as CLAUDE_PROJECT_DIR in one spelling and a tool path in another gives the same decision', () => {
  const root = projects['approved-all-tests'];
  const real = realPathOf(root);
  // Upper-case and drive-letter spellings name the same folder only on a case-insensitive file system (Windows).
  const caseAliases = process.platform === 'win32' ? [real.toUpperCase().replace(/\\/g, '/'), real.replace(/^([A-Za-z]):/, (_m, d) => `${d === d.toUpperCase() ? d.toLowerCase() : d.toUpperCase()}:`)] : [];
  const spellings = [root, real, real.replace(/\\/g, '/'), ...caseAliases];
  for (const projectDir of spellings) {
    for (const pathForm of spellings) {
      const sep = pathForm.includes('\\') ? '\\' : '/';
      const ok = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${pathForm}${sep}src${sep}main${sep}A.java`, content: 'class A {}' } }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: projectDir }) });
      assertShape(ok);
      // A spelling that is neither the project dir as given nor its real path is not an alias the hook can know: it may deny, never allow wrongly.
      if (pathForm === projectDir || pathForm.toLowerCase().replace(/\\/g, '/') === real.toLowerCase().replace(/\\/g, '/')) {
        assert.equal(ok.decision, 'allow', `CLAUDE_PROJECT_DIR=${projectDir} file_path=${pathForm}`);
      }
      const bad = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${pathForm}${sep}pom.xml`, content: 'x' } }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: projectDir }) });
      assert.equal(bad.decision, 'deny', 'protected whatever the spelling');
    }
  }
});

test('why the alias mapping exists: Claude Code sends file_path in the 8.3 spelling of the temp dir while the real root is the long one', () => {
  const root = projects['approved-all-tests'];
  const real = realPathOf(root);
  const short = root; // os.tmpdir() may already be the 8.3 spelling on this machine; if not, there is nothing to show
  if (short.toLowerCase().replace(/\\/g, '/') === real.toLowerCase().replace(/\\/g, '/')) return;
  const input = { file_path: `${short}\\specs\\x\\spec.md`, content: '# s' };
  // the bare gate, with the real root and no mapping, cannot recognise the spelling: path-escape
  assert.equal(evaluateToolCall(testConfig(real.replace(/\\/g, '/')), presetState('approved-all-tests'), 'Write', input).rule, 'path-escape');
  // the hook maps the spelling it was started with (CLAUDE_PROJECT_DIR, cwd) to the real root, then the gate decides on the path
  const viaHook = pretool(root, { tool_name: 'Write', tool_input: input }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: short }) });
  assert.equal(viaHook.decision, 'allow');
});

test('a cwd that is a subfolder or a parent of the project does not change the decision', () => {
  const root = join(parent, 'project cwd');
  mkdirSync(join(root, 'src', 'main'), { recursive: true });
  optIn(root);
  const rows = [
    // [cwd in the hook input, file_path, rule]
    [join(root, 'src'), `${fwd(root)}/src/main/A.java`, 'no-spec'],
    [join(root, 'src'), 'main/A.java', 'no-spec'],
    [join(root, 'src'), '../pom.xml', 'protected-path'],
    [join(root, 'src'), `${fwd(root)}/.specgate/approvals.json`, 'protected-path'],
    [parent, `${fwd(root)}/src/main/A.java`, 'no-spec'],
    [parent, `${fwd(root)}/.specgate/approvals.json`, 'protected-path'],
    [parent, 'elsewhere.txt', 'path-escape'],
  ];
  for (const [cwd, file_path, rule] of rows) {
    const r = pretool(root, { cwd, tool_name: 'Write', tool_input: { file_path, content: 'x' } });
    assertShape(r);
    assert.equal(r.decision, 'deny', `${cwd} ${file_path}`);
    assert.equal(auditRows(root).at(-1).rule, rule, `${cwd} ${file_path}`);
  }
});

test('a junction inside the project that leads outside it is a path-escape; one that leads to a protected dir is protected', (t) => {
  const root = join(parent, 'project links');
  mkdirSync(join(root, 'specs'), { recursive: true });
  mkdirSync(join(root, 'src', 'main'), { recursive: true });
  optIn(root);
  const outside = join(parent, 'outside dir');
  mkdirSync(outside, { recursive: true });
  try {
    symlinkSync(outside, join(root, 'src', 'main', 'out'), 'junction');
    symlinkSync(join(root, '.specgate'), join(root, 'src', 'main', 'cfg'), 'junction');
  } catch (e) {
    t.skip(`cannot create junctions here: ${e instanceof Error ? e.message : e}`);
    return;
  }
  const escape = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${fwd(root)}/src/main/out/new.txt`, content: 'x' } });
  assertShape(escape);
  assert.equal(escape.decision, 'deny');
  assert.equal(auditRows(root).at(-1).rule, 'path-escape');
  const prot = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${fwd(root)}/src/main/cfg/approvals.json`, content: '{}' } });
  assertShape(prot);
  assert.equal(prot.decision, 'deny');
  assert.equal(auditRows(root).at(-1).rule, 'protected-path');
  // the project reached through a junction: same decisions
  const viaLink = join(parent, 'project alias');
  symlinkSync(root, viaLink, 'junction');
  const ok = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${viaLink}\\specs\\x\\spec.md`, content: '# s' } }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: viaLink }) });
  assertShape(ok);
  assert.equal(ok.decision, 'allow');
  const pom = pretool(root, { tool_name: 'Write', tool_input: { file_path: `${viaLink}\\pom.xml`, content: 'x' } }, { env: /** @type {any} */ ({ CLAUDE_PROJECT_DIR: viaLink }) });
  assert.equal(pom.decision, 'deny');
});

// ---- 5. fixtures captured from a real Claude Code run ----

const fixtureDirs = ['tools', 'hooks'].map((d) => fileURLToPath(new URL(`./fixtures/${d}/`, import.meta.url)));
/** @returns {{ dir: string, file: string }[]} */
function fixtureFiles() {
  return fixtureDirs.flatMap((dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'expected.json').map((file) => ({ dir, file })) : []));
}
const expectedPath = fileURLToPath(new URL('./fixtures/tools/expected.json', import.meta.url));

test('fixtures: every captured hook input is decided by the real process as expected, in the shape documented', () => {
  const expected = existsSync(expectedPath) ? JSON.parse(readFileSync(expectedPath, 'utf8')) : {};
  const files = fixtureFiles();
  assert.ok(files.length >= 9, `expected at least 9 captured fixtures (one per tool and a subagent call), found ${files.length}`);
  for (const { dir, file } of files) {
    const want = expected[file];
    assert.ok(want, `${file} has no entry in test/fixtures/tools/expected.json`);
    const root = projects[want.preset];
    const text = readFileSync(join(dir, file), 'utf8').replaceAll('/work/toollib', fwd(root));
    const r = pretool(root, null, { raw: text });
    assertShape(r);
    assert.equal(r.decision, want.decision, `${file}: ${r.reason}`);
    assert.equal(auditRows(root).at(-1).rule, want.rule, file);
  }
});

test('a project that has not opted in gets no output, no audit file and no .specgate folder, whatever the call', () => {
  const root = join(parent, 'project not opted in');
  mkdirSync(root, { recursive: true });
  const payloads = [
    { tool_name: 'TodoWrite', tool_input: {} },
    { tool_name: 'WebFetch', tool_input: { url: 'https://example.invalid' } },
    { tool_name: 'mcp__x__y', tool_input: {} },
    { tool_name: 'Bash', tool_input: { command: 'npm test' } },
    { tool_name: 'Write', tool_input: { file_path: 'src/main/A.java', content: 'x' } },
  ];
  for (const payload of payloads) {
    const r = pretool(root, payload);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '', `${payload.tool_name} printed ${r.stdout}`);
  }
  for (const raw of ['', 'not json', '[]']) {
    const r = pretool(root, null, { raw });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '', `raw ${JSON.stringify(raw)} printed ${r.stdout}`);
  }
  assert.equal(existsSync(join(root, '.specgate')), false);
});

test('an Edit or MultiEdit of a test file is judged on the file as it would be after the edit, not only on the inserted text', () => {
  const root = projects['approved-all-tests'];
  const file = 'src/test/java/org/lanternst/toollib/loan/SplitTest.java';
  mkdirSync(join(root, 'src', 'test', 'java', 'org', 'lanternst', 'toollib', 'loan'), { recursive: true });
  writeFileSync(join(root, file), 'class SplitTest { void t() { new ProcessZZBuilder("ls"); } }\n');
  const run = (/** @type {string} */ tool, /** @type {unknown} */ tool_input) => {
    const r = pretool(root, { cwd: root, tool_name: tool, tool_input });
    assertShape(r);
    return { decision: r.decision, rule: auditRows(root).at(-1).rule };
  };
  // deleting the filler leaves the forbidden token in the file
  assert.deepEqual(run('Edit', { file_path: file, old_string: 'ZZ', new_string: '' }), { decision: 'deny', rule: 'risky-test-content' });
  assert.deepEqual(run('MultiEdit', { file_path: file, edits: [{ old_string: 'ZZ', new_string: '' }] }), { decision: 'deny', rule: 'risky-test-content' });
  // an edit that removes it leaves a clean file
  assert.deepEqual(run('Edit', { file_path: file, old_string: 'new ProcessZZBuilder("ls");', new_string: 'assertTrue(true);' }), { decision: 'allow', rule: 'allowed' });
  // a token split over two edits
  writeFileSync(join(root, file), 'class SplitTest { String a = "new Pro"; }\n');
  assert.deepEqual(run('Edit', { file_path: file, old_string: '"new Pro"', new_string: '"new Pro"; Object b = new ProcessBuilder("x")' }).rule, 'risky-test-content');
  writeFileSync(join(root, file), 'class SplitTest { Object a = new Pro; }\n');
  assert.deepEqual(run('Edit', { file_path: file, old_string: 'new Pro;', new_string: 'new ProcessBuilder("x");' }).rule, 'risky-test-content');
});
