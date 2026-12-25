// Hand-written tool inputs (not captured fixtures: those come with the hook probes in a later wave).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAction, ALLOWED_TOOLS } from '../plugin/gate/shapes.mjs';

/** @param {unknown} name @param {unknown} input */
const shaped = (name, input) => toAction(name, input);

test('Read: one file_path', () => {
  assert.deepEqual(shaped('Read', { file_path: 'src/A.java', offset: 1, limit: 5 }), {
    ok: true,
    action: { tool: 'Read', cls: 'read', paths: ['src/A.java'] },
  });
});

test('Write: path and content', () => {
  assert.deepEqual(shaped('Write', { file_path: 'specs/x/spec.md', content: 'hello' }), {
    ok: true,
    action: { tool: 'Write', cls: 'write', paths: ['specs/x/spec.md'], content: 'hello' },
  });
});

test('Write: empty content is still a string', () => {
  const got = shaped('Write', { file_path: 'a', content: '' });
  assert.equal(got.ok, true);
  assert.equal(got.action.content, '');
});

test('Edit: new_string is the content', () => {
  const got = shaped('Edit', { file_path: 'a.java', old_string: 'x', new_string: 'y' });
  assert.deepEqual(got.action, { tool: 'Edit', cls: 'write', paths: ['a.java'], content: 'y' });
});

test('MultiEdit: every edits[].file_path counts and contents are joined', () => {
  const got = shaped('MultiEdit', {
    file_path: 'a.java',
    edits: [
      { old_string: 'x', new_string: 'one' },
      { file_path: 'src/test/B.java', old_string: 'y', new_string: 'two' },
      { file_path: '../evil', new_string: 'three' },
    ],
  });
  assert.equal(got.ok, true);
  assert.deepEqual(got.action.paths, ['a.java', 'src/test/B.java', '../evil']);
  assert.equal(got.action.content, 'one\ntwo\nthree');
});

test('MultiEdit: without edits or with a non-string new_string is bad input', () => {
  assert.equal(shaped('MultiEdit', { file_path: 'a' }).ok, false);
  assert.equal(shaped('MultiEdit', { file_path: 'a', edits: [{ new_string: 5 }] }).ok, false);
  assert.equal(shaped('MultiEdit', { file_path: 'a', edits: 'x' }).ok, false);
  assert.equal(shaped('MultiEdit', { file_path: 'a', edits: [null] }).ok, false);
  assert.equal(shaped('MultiEdit', { file_path: 'a', edits: [{ file_path: 7, new_string: 'x' }] }).ok, false);
});

test('NotebookEdit: known shape, class write', () => {
  const got = shaped('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'print(1)' });
  assert.deepEqual(got.action, { tool: 'NotebookEdit', cls: 'write', paths: ['n.ipynb'], content: 'print(1)' });
  assert.equal(shaped('NotebookEdit', { file_path: 'n.ipynb' }).ok, false);
});

test('Glob and Grep without path use the implicit root', () => {
  assert.deepEqual(shaped('Glob', { pattern: '**/*.java' }).action, { tool: 'Glob', cls: 'read', paths: [], patterns: ['**/*.java'], implicitRoot: true });
  assert.deepEqual(shaped('Grep', { pattern: 'x' }).action, { tool: 'Grep', cls: 'read', paths: [], implicitRoot: true });
});

test('Glob and Grep with a path keep it and are not implicit', () => {
  assert.deepEqual(shaped('Glob', { pattern: '*', path: 'src' }).action, { tool: 'Glob', cls: 'read', paths: ['src'], patterns: ['*'] });
  assert.deepEqual(shaped('Grep', { pattern: 'x', path: '.git' }).action, { tool: 'Grep', cls: 'read', paths: ['.git'] });
});

test('Glob pattern and Grep glob are kept as patterns for the gate; the Grep search pattern is not', () => {
  assert.deepEqual(shaped('Grep', { pattern: '../secret', glob: '*.java' }).action.patterns, ['*.java']);
  assert.equal(shaped('Grep', { pattern: '../secret' }).action.patterns, undefined);
  assert.equal(shaped('Glob', { pattern: 7 }).action.patterns, undefined);
});

test('Bash: command string; no paths', () => {
  assert.deepEqual(shaped('Bash', { command: 'pwd', description: 'x' }).action, { tool: 'Bash', cls: 'bash', paths: [], command: 'pwd' });
});

test('Bash: missing or non-string command is bad input', () => {
  assert.equal(shaped('Bash', {}).ok, false);
  assert.equal(shaped('Bash', { command: ['ls'] }).ok, false);
  assert.equal(shaped('Bash', { command: null }).ok, false);
});

test('Skill, Agent and Task: no paths, class other', () => {
  for (const t of ['Skill', 'Agent', 'Task']) {
    assert.deepEqual(shaped(t, { prompt: 'x', skill: 'y' }).action, { tool: t, cls: 'other', paths: [] });
  }
});

test('every path-like field is collected from file tools, in order', () => {
  const got = shaped('Write', { file_path: 'a', path: 'b', notebook_path: 'c', content: 'x' });
  assert.deepEqual(got.action.paths, ['a', 'b', 'c']);
  const read = shaped('Read', { file_path: 'a', notebook_path: '../x' });
  assert.deepEqual(read.action.paths, ['a', '../x']);
});

// A path-like field that exists but is not a string is bad input, for each field and each tool.
const nonStrings = [5, null, true, {}, ['a'], 0];
/** @type {[string, Record<string, unknown>][]} */
const fileTools = [
  ['Read', { file_path: 'a' }],
  ['Write', { file_path: 'a', content: 'x' }],
  ['Edit', { file_path: 'a', new_string: 'x' }],
  ['Glob', { pattern: '*' }],
  ['Grep', { pattern: '*' }],
];
for (const [tool, base] of fileTools) {
  for (const field of ['file_path', 'path', 'notebook_path']) {
    test(`${tool}: ${field} that is not a string is bad input`, () => {
      for (const v of nonStrings) {
        const got = shaped(tool, { ...base, [field]: v });
        assert.equal(got.ok, false, `${tool}.${field}=${JSON.stringify(v)}`);
        assert.equal(typeof got.action.badInput, 'string');
        assert.ok(got.reason.length > 0);
      }
    });
  }
}

test('missing required path field is bad input', () => {
  assert.equal(shaped('Read', {}).ok, false);
  assert.equal(shaped('Write', { content: 'x' }).ok, false);
  assert.equal(shaped('Edit', { new_string: 'x' }).ok, false);
});

test('write without string content is bad input', () => {
  assert.equal(shaped('Write', { file_path: 'a' }).ok, false);
  assert.equal(shaped('Write', { file_path: 'a', content: 5 }).ok, false);
  assert.equal(shaped('Edit', { file_path: 'a', old_string: 'x' }).ok, false);
  assert.equal(shaped('Edit', { file_path: 'a', new_string: null }).ok, false);
});

test('unknown tools, odd names and odd inputs are bad input and keep a usable action', () => {
  for (const name of ['Curl', 'bash', 'WebFetch', '', 'Write ', undefined, null, 5, {}, Symbol('x')]) {
    const got = shaped(name, { file_path: 'a', content: 'x' });
    assert.equal(got.ok, false);
    assert.equal(typeof got.action.badInput, 'string');
    assert.equal(typeof got.action.tool, 'string');
    assert.deepEqual(got.action.paths, []);
  }
  for (const input of [null, undefined, 'x', 5, [], true]) {
    assert.equal(shaped('Read', input).ok, false);
    assert.equal(shaped('Skill', input).ok, false);
  }
});

test('a hostile input whose getters throw does not throw out of toAction', () => {
  const hostile = new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  const got = shaped('Write', hostile);
  assert.equal(got.ok, false);
  const throwing = { get file_path() { throw new Error('boom'); }, content: 'x' };
  assert.equal(shaped('Write', throwing).ok, false);
});

test('a long tool name is cut in the stored action', () => {
  const got = shaped('x'.repeat(5000), {});
  assert.ok(got.action.tool.length <= 100);
});

test('ALLOWED_TOOLS lists the eleven known tools', () => {
  assert.deepEqual([...ALLOWED_TOOLS].sort(), ['Agent', 'Bash', 'Edit', 'Glob', 'Grep', 'MultiEdit', 'NotebookEdit', 'Read', 'Skill', 'Task', 'Write']);
});
