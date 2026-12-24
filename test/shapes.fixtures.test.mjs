// AC-6: one fixture per tool, captured from a real headless Claude Code run by scripts/probe.mjs (hook stdin, scrubbed),
// decided by the gate as expected. Also: the gate decides on the field the tool really sends. Each fixture is mutated in
// the one field that matters (the path, the command) and the verdict must follow the mutation.
// MultiEdit has no fixture: this Claude Code version does not offer the tool (docs/probes.md), so its shape is covered by
// test/shapes.test.mjs only, and this file says so instead of inventing one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluateToolCall } from '../plugin/gate/gate.mjs';
import { toAction } from '../plugin/gate/shapes.mjs';
import { presetState, testConfig } from '../plugin/gate/presets.mjs';
import { EMAIL_RE, SCAN_PATTERNS, isAllowedEmail } from './scrub.patterns.mjs';

const toolsDir = fileURLToPath(new URL('./fixtures/tools/', import.meta.url));
const hooksDir = fileURLToPath(new URL('./fixtures/hooks/', import.meta.url));
/** @type {Record<string, { preset: string, decision: string, rule: string }>} */
const expected = JSON.parse(readFileSync(`${toolsDir}expected.json`, 'utf8'));

/** @returns {{ file: string, path: string, input: any }[]} */
function fixtures() {
  /** @type {{ file: string, path: string, input: any }[]} */
  const out = [];
  for (const dir of [toolsDir, hooksDir]) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'expected.json')) {
      out.push({ file, path: `${dir}${file}`, input: JSON.parse(readFileSync(`${dir}${file}`, 'utf8')) });
    }
  }
  return out;
}

const all = fixtures();
const REQUIRED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash', 'Skill', 'Agent'];

test('there is one captured fixture for every tool the recorder offers, and one made by a subagent', () => {
  const top = all.filter((f) => f.input.agent_id === undefined).map((f) => f.input.tool_name);
  for (const tool of REQUIRED_TOOLS) assert.ok(top.includes(tool), `no fixture for ${tool}`);
  assert.equal(new Set(top).size, top.length, 'one fixture per tool');
  const sub = all.filter((f) => f.input.agent_id !== undefined);
  assert.equal(sub.length, 1, 'one subagent fixture');
  assert.match(sub[0].input.agent_type, /reviewer/);
  assert.ok(!top.includes('MultiEdit'), 'MultiEdit was never captured: do not add a hand-written one');
});

test('every fixture has the keys Claude Code sends and no personal data', () => {
  for (const { file, input } of all) {
    for (const key of ['session_id', 'transcript_path', 'cwd', 'permission_mode', 'hook_event_name', 'tool_name', 'tool_input', 'tool_use_id']) {
      assert.ok(key in input, `${file}: missing ${key}`);
    }
    assert.equal(input.hook_event_name, 'PreToolUse', file);
    assert.equal(input.cwd, '/work/toollib', `${file}: cwd is scrubbed to the virtual root`);
    const text = JSON.stringify(input);
    for (const p of SCAN_PATTERNS) assert.equal(new RegExp(p.re.source, p.re.flags).test(text), false, `${file}: ${p.id}`);
    for (const m of text.matchAll(new RegExp(EMAIL_RE.source, EMAIL_RE.flags))) assert.ok(isAllowedEmail(m[0]), `${file}: email`);
    for (const m of text.matchAll(/"((?:\/work\/toollib)[^"]*)"/g)) assert.ok(!m[1].includes('\\'), `${file}: path uses forward slashes after scrubbing`);
  }
});

for (const { file, input } of all) {
  const want = expected[file];
  test(`fixture ${file}: shaped and decided as expected`, () => {
    assert.ok(want, `no expectation for ${file} in test/fixtures/tools/expected.json`);
    const shaped = toAction(input.tool_name, input.tool_input);
    assert.equal(shaped.ok, true, shaped.ok ? '' : shaped.reason);
    const a = shaped.action;
    assert.equal(a.tool, input.tool_name);
    const ti = input.tool_input;
    switch (input.tool_name) {
      case 'Read':
      case 'Write':
      case 'Edit':
        assert.deepEqual(a.paths, [ti.file_path]);
        break;
      case 'Glob':
      case 'Grep':
        assert.deepEqual(a.paths, ti.path === undefined ? [] : [ti.path]);
        assert.equal(a.implicitRoot === true, ti.path === undefined);
        break;
      case 'Bash':
        assert.equal(a.command, ti.command);
        assert.deepEqual(a.paths, []);
        break;
      default:
        assert.deepEqual(a.paths, []);
    }
    if (input.tool_name === 'Write') assert.equal(a.content, ti.content);
    if (input.tool_name === 'Edit') assert.equal(a.content, ti.new_string);
    const got = evaluateToolCall(testConfig('/work/toollib'), presetState(want.preset), input.tool_name, input.tool_input);
    assert.equal(got.decision, want.decision, got.reason);
    assert.equal(got.rule, want.rule);
  });
}

/**
 * @param {string} tool @param {Record<string, unknown>} ti the captured tool_input
 * @param {string} field @param {unknown} value
 */
const withField = (tool, ti, field, value) => evaluateToolCall(testConfig('/work/toollib'), presetState('approved-all-tests'), tool, { ...ti, [field]: value });

test('the verdict follows the real path field of each file tool (mutated captures)', () => {
  let checked = 0;
  for (const { file, input } of all) {
    const tool = input.tool_name;
    if (!['Read', 'Write', 'Edit', 'Glob', 'Grep'].includes(tool)) continue;
    const field = input.tool_input.file_path !== undefined ? 'file_path' : 'path';
    assert.ok(input.tool_input[field] !== undefined, `${file}: expected a path field`);
    assert.equal(withField(tool, input.tool_input, field, '../outside.txt').rule, 'path-escape', `${file} escape`);
    if (tool === 'Write' || tool === 'Edit') {
      assert.equal(withField(tool, input.tool_input, field, '/work/toollib/pom.xml').rule, 'protected-path', `${file} pom.xml`);
      assert.equal(withField(tool, input.tool_input, field, '/work/toollib/.specgate/approvals.json').rule, 'protected-path', `${file} approvals`);
    }
    if (tool === 'Read') assert.equal(withField(tool, input.tool_input, field, '/work/toollib/.env').rule, 'protected-path');
    if (tool === 'Grep' || tool === 'Glob') assert.equal(withField(tool, input.tool_input, field, '/work/toollib/.git').rule, 'protected-path');
    checked++;
  }
  assert.ok(checked >= 5);
});

test('the verdict follows the real command field of the Bash capture', () => {
  const bash = all.find((f) => f.input.tool_name === 'Bash');
  assert.ok(bash);
  const cases = [['git push', 'bash-git-write'], ['ls; git push', 'bash-not-allowlisted'], ['pwd', 'allowed']];
  for (const [command, rule] of cases) assert.equal(withField('Bash', bash.input.tool_input, 'command', command).rule, rule, command);
});

test('write fixtures are held by the gate before a spec exists once the path is under src (the captured shape reaches rule 6)', () => {
  const write = all.find((f) => f.input.tool_name === 'Write');
  assert.ok(write);
  const input = { ...write.input.tool_input, file_path: '/work/toollib/src/main/java/A.java' };
  assert.equal(evaluateToolCall(testConfig('/work/toollib'), presetState('no-spec'), 'Write', input).rule, 'no-spec');
  assert.equal(evaluateToolCall(testConfig('/work/toollib'), presetState('approved-no-tests'), 'Write', input).rule, 'tests-first');
  assert.equal(evaluateToolCall(testConfig('/work/toollib'), presetState('approved-all-tests'), 'Write', input).rule, 'allowed');
});
