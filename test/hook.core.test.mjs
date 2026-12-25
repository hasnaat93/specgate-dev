// plugin/hooks/hook-core.mjs, called in-process: the file as it would be after an Edit (replace_all, the 1 MiB cap, an old_string
// that is not found) and the real-path lookup that fails closed. The hook processes are covered by hook.contract.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editResultOf, realPathOf } from '../plugin/hooks/hook-core.mjs';

const root = mkdtempSync(join(tmpdir(), 'sg-core-'));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'a.txt'), 'one two one two\n');

test('editResultOf: Edit with replace_all replaces every occurrence, without it only the first', () => {
  assert.equal(editResultOf(root, 'Edit', { file_path: 'a.txt', old_string: 'one', new_string: 'X', replace_all: true })('a.txt'), 'X two X two\n');
  assert.equal(editResultOf(root, 'Edit', { file_path: 'a.txt', old_string: 'one', new_string: 'X' })('a.txt'), 'X two one two\n');
});

test('editResultOf: MultiEdit applies the edits in order, and a "$&" in the new text is literal', () => {
  const edits = [{ old_string: 'one', new_string: 'two' }, { old_string: 'two two', new_string: '$&!' }];
  assert.equal(editResultOf(root, 'MultiEdit', { edits })('a.txt'), '$&! one two\n');
});

test('editResultOf: an old_string that is not in the file is skipped, and a malformed edit gives null', () => {
  assert.equal(editResultOf(root, 'Edit', { old_string: 'zzz', new_string: 'X' })('a.txt'), 'one two one two\n');
  assert.equal(editResultOf(root, 'Edit', { old_string: 5, new_string: 'X' })('a.txt'), null);
});

test('editResultOf: null for another tool, a missing file, a directory and a file over 1 MiB', () => {
  writeFileSync(join(root, 'big.txt'), 'a'.repeat(1024 * 1024 + 1));
  writeFileSync(join(root, 'ok.txt'), 'a'.repeat(1024 * 1024));
  mkdirSync(join(root, 'dir'));
  const edit = { old_string: 'a', new_string: 'b' };
  assert.equal(editResultOf(root, 'Write', edit)('a.txt'), null);
  assert.equal(editResultOf(root, 'Edit', edit)('missing.txt'), null);
  assert.equal(editResultOf(root, 'Edit', edit)('dir'), null);
  assert.equal(editResultOf(root, 'Edit', edit)('big.txt'), null);
  assert.equal(typeof editResultOf(root, 'Edit', edit)('ok.txt'), 'string', 'exactly 1 MiB is still read');
});

test('realPathOf: a path under a missing folder resolves to its parent plus the rest, a relative path to an empty string', () => {
  const real = realPathOf(root);
  assert.notEqual(real, '');
  assert.equal(realPathOf(join(root, 'nope', 'deeper', 'x.txt')), join(real, 'nope', 'deeper', 'x.txt'));
  assert.equal(realPathOf('relative/path'), '');
  assert.equal(realPathOf(''), '');
});

test('realPathOf: a link that loops cannot be resolved, so the answer is empty (the gate then denies)', (t) => {
  try {
    symlinkSync(join(root, 'loop-b'), join(root, 'loop-a'));
    symlinkSync(join(root, 'loop-a'), join(root, 'loop-b'));
  } catch {
    t.skip('this machine does not allow symbolic links');
    return;
  }
  assert.equal(realPathOf(join(root, 'loop-a', 'x.txt')), '');
});
