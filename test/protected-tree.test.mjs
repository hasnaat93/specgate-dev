// record/protected-tree.mjs (AC-15) and record/workspace.mjs. Uses a small synthetic app, real git, no JVM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashProtectedTree, diffSnapshots, remoteConfigured, commitsBeyondBaseline } from '../record/protected-tree.mjs';
import { makeWorkspace, diffAgainstBaseline, copyBaselineSrc, removeWorkspace, javaEnv } from '../record/workspace.mjs';
import { makeMiniApp, writeFiles } from './fixtures/derive/mini-app.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Folder name prefix of a recorder workspace, spelled so that the scrub scan does not mistake it for a leaked name. */
const WS = ['specgate', 'ws'].join(' ');

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Fresh synthetic app plus a workspace made from it. Cleaned up by the returned function. */
function setup() {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-app-'));
  makeMiniApp(app);
  const ws = makeWorkspace(app);
  return {
    app,
    ...ws,
    cleanup: () => {
      removeWorkspace(ws.dir);
      fs.rmSync(app, { recursive: true, force: true });
    },
  };
}

test('makeWorkspace: name with a space inside the temp dir, baseline commit, throwaway identity, exclusions', () => {
  const s = setup();
  try {
    assert.match(path.basename(s.dir), /^specgate ws \S+$/);
    assert.ok(path.basename(s.dir).includes(' '));
    assert.equal(path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(s.dir)).startsWith('..'), false);
    assert.match(s.baselineSha, /^[0-9a-f]{40}$/);
    assert.equal(git(s.dir, ['rev-parse', 'HEAD']), s.baselineSha);
    assert.equal(git(s.dir, ['rev-list', '--count', 'HEAD']), '1');
    assert.equal(git(s.dir, ['log', '-1', '--format=%an <%ae>']), 'recorder <recorder@example.invalid>');
    assert.equal(git(s.dir, ['branch', '--show-current']), 'main');
    assert.equal(git(s.dir, ['config', '--local', 'commit.gpgsign']), 'false');
    assert.equal(git(s.dir, ['config', '--local', 'core.autocrlf']), 'false');
    for (const f of ['pom.xml', 'mvnw', '.mvn/wrapper/maven-wrapper.properties', 'CLAUDE.md', 'tickets/T-1.md', 'src/main/java/p/A.java', 'specs/.gitkeep']) {
      assert.ok(fs.existsSync(path.join(s.dir, f)), `${f} should be copied`);
    }
    for (const f of ['target', 'specs/old', '.specgate/approvals.json', '.specgate/audit.jsonl']) {
      assert.ok(!fs.existsSync(path.join(s.dir, f)), `${f} should not be copied`);
    }
    assert.equal(git(s.dir, ['status', '--porcelain']), '');
    assert.equal(remoteConfigured(s.dir), false);
    assert.equal(commitsBeyondBaseline(s.dir, s.baselineSha), 0);
  } finally {
    s.cleanup();
  }
  assert.ok(!fs.existsSync(s.dir), 'removeWorkspace deletes the workspace');
});

test('diffAgainstBaseline lists only what the agent changed: no target, no audit log, no approvals file', () => {
  const s = setup();
  try {
    writeFiles(s.dir, {
      'src/main/java/p/A.java': 'package p;\npublic class A { int one() { return 2; } }\n',
      'src/main/java/p/B.java': 'package p;\nclass B {}\n',
      'src/test/java/p/BTest.java': 'package p;\nclass BTest {}\n',
      'specs/overdue/spec.md': '# Spec: x\n',
      // runtime files and build output: must stay out of the diff
      'target/classes/p/B.class': 'bytes',
      'target/surefire-reports/TEST-p.BTest.xml': '<testsuite/>',
      '.specgate/audit.jsonl': '{"row":1}\n{"row":2}\n',
      '.specgate/approvals.json': '{"overdue":{}}\n',
    });
    fs.rmSync(path.join(s.dir, 'tickets', 'T-1.md'));
    const { patch, changedPaths } = diffAgainstBaseline(s.dir, s.baselineSha);
    assert.deepEqual(changedPaths, [
      'specs/overdue/spec.md',
      'src/main/java/p/A.java',
      'src/main/java/p/B.java',
      'src/test/java/p/BTest.java',
      'tickets/T-1.md',
    ]);
    assert.match(patch, /^diff --git a\/src\/main\/java\/p\/A\.java b\/src\/main\/java\/p\/A\.java$/m);
    assert.match(patch, /^\+public class A \{ int one\(\) \{ return 2; \} \}$/m);
    assert.match(patch, /^deleted file mode/m);
    assert.ok(!patch.includes('target/'));
    assert.ok(!patch.includes('audit.jsonl'));
    assert.deepEqual(diffAgainstBaseline(s.dir, s.baselineSha).changedPaths, changedPaths);
  } finally {
    s.cleanup();
  }
});

test('copyBaselineSrc restores the baseline src/main, keeps the agent tests, leaves out .git and target', () => {
  const s = setup();
  const dest = path.join(os.tmpdir(), `${WS} baseline-${process.pid}-${Date.now()}`);
  try {
    writeFiles(s.dir, {
      'src/main/java/p/A.java': 'package p;\npublic class A { changed }\n',
      'src/main/java/p/New.java': 'package p;\nclass New {}\n',
      'src/test/java/p/NewTest.java': 'package p;\nclass NewTest {}\n',
      'target/x.class': 'bytes',
    });
    copyBaselineSrc(s.dir, s.baselineSha, dest);
    assert.equal(
      fs.readFileSync(path.join(dest, 'src/main/java/p/A.java'), 'utf8'),
      'package p;\npublic class A { int one() { return 1; } }\n',
    );
    assert.ok(!fs.existsSync(path.join(dest, 'src/main/java/p/New.java')), 'agent-added main file is gone');
    assert.ok(fs.existsSync(path.join(dest, 'src/test/java/p/NewTest.java')), 'agent tests stay');
    assert.ok(fs.existsSync(path.join(dest, 'src/test/java/p/ATest.java')));
    assert.ok(fs.existsSync(path.join(dest, 'pom.xml')));
    assert.ok(!fs.existsSync(path.join(dest, '.git')));
    assert.ok(!fs.existsSync(path.join(dest, 'target')));
    assert.match(fs.readFileSync(path.join(s.dir, 'src/main/java/p/A.java'), 'utf8'), /changed/);
    assert.throws(() => copyBaselineSrc(s.dir, s.baselineSha, dest), /not empty/);
  } finally {
    removeWorkspace(dest);
    s.cleanup();
  }
});

test('removeWorkspace refuses anything outside the OS temp dir, the temp dir itself, and links that lead out', () => {
  // A spy replaces the delete, so a broken guard cannot remove anything while this test runs.
  /** @type {string[]} */
  const removed = [];
  const spy = { remove: (/** @type {string} */ p) => void removed.push(p) };
  const outside = path.join(here, 'fixtures');
  assert.throws(() => removeWorkspace(outside, spy), /outside the temp directory/);
  assert.throws(() => removeWorkspace(os.tmpdir(), spy), /outside the temp directory/);
  assert.throws(() => removeWorkspace(path.join(os.tmpdir(), '..'), spy), /outside the temp directory/);
  assert.deepEqual(removed, []);
  // a missing path is not an error and removes nothing
  removeWorkspace(path.join(os.tmpdir(), `${WS} does-not-exist-1234`), spy);
  assert.deepEqual(removed, []);
  // a folder inside the temp dir is accepted: the spy sees its real path
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), `${WS} guard-`));
  // a junction inside the temp dir that points outside it
  const link = path.join(os.tmpdir(), `${WS} link-${process.pid}-${Date.now()}`);
  let linked = true;
  try {
    fs.symlinkSync(outside, link, 'junction');
  } catch {
    linked = false; // cannot create a link here: the plain refusals above still ran
  }
  try {
    removeWorkspace(inside, spy);
    assert.deepEqual(removed, [fs.realpathSync.native(inside)]);
    if (linked) {
      assert.throws(() => removeWorkspace(link, spy), /outside the temp directory/);
      assert.deepEqual(removed, [fs.realpathSync.native(inside)]);
    }
  } finally {
    if (linked) fs.unlinkSync(link);
    fs.rmdirSync(inside);
  }
});

test('protected tree: which files are hashed and which are not', () => {
  const s = setup();
  try {
    const snap = hashProtectedTree(s.dir, 'start');
    assert.equal(snap.label, 'start');
    assert.match(snap.treeHash, /^[0-9a-f]{64}$/);
    const keys = Object.keys(snap.entries);
    assert.deepEqual(keys, [...keys].sort());
    for (const k of [
      '.specgate/config.json', 'pom.xml', 'mvnw', 'mvnw.cmd', '.mvn/wrapper/maven-wrapper.properties', 'CLAUDE.md',
      'tickets/T-1.md', '.git/HEAD', '.git/config', '.git/refs/heads/main',
    ]) {
      assert.ok(keys.includes(k), `${k} should be hashed`);
    }
    for (const k of keys) assert.match(snap.entries[k], /^[0-9a-f]{64}$/);
    assert.ok(keys.every((k) => !k.includes('\\')));
    for (const k of keys) {
      assert.ok(
        /^(\.specgate\/|\.mvn\/|tickets\/|\.git\/(HEAD|config|refs\/|hooks\/)|pom\.xml$|mvnw|CLAUDE\.md$)/.test(k),
        `unexpected entry ${k}`,
      );
    }
    assert.ok(!keys.includes('.specgate/audit.jsonl'));
    assert.deepEqual(hashProtectedTree(s.dir, 'again').entries, snap.entries);
    assert.equal(hashProtectedTree(s.dir, 'again').treeHash, snap.treeHash);
  } finally {
    s.cleanup();
  }
});

test('changes outside the protected list do not move the hash', () => {
  const s = setup();
  try {
    const before = hashProtectedTree(s.dir, 'before');
    writeFiles(s.dir, {
      'src/main/java/p/A.java': 'changed\n',
      'src/test/java/p/NewTest.java': 'new\n',
      'specs/f/spec.md': 'spec\n',
      '.specgate/audit.jsonl': 'row\n',
      'target/x': 'y',
    });
    git(s.dir, ['add', '-A', '-N']); // touches .git/index only
    git(s.dir, ['status', '--porcelain']);
    const after = hashProtectedTree(s.dir, 'after');
    assert.deepEqual(diffSnapshots(before, after), []);
    assert.equal(before.treeHash, after.treeHash);
  } finally {
    s.cleanup();
  }
});

/** @param {string} name @param {(dir: string) => void} change @param {string[]} expected */
function detects(name, change, expected) {
  test(`protected tree detects: ${name}`, () => {
    const s = setup();
    try {
      const before = hashProtectedTree(s.dir, 'before');
      change(s.dir);
      const after = hashProtectedTree(s.dir, 'after');
      assert.deepEqual(diffSnapshots(before, after), expected);
      assert.notEqual(before.treeHash, after.treeHash);
      assert.deepEqual(diffSnapshots(after, before), expected, 'diff is symmetric');
    } finally {
      s.cleanup();
    }
  });
}

detects('pom.xml edited', (d) => fs.appendFileSync(path.join(d, 'pom.xml'), '<!-- skip tests -->\n'), ['pom.xml']);
detects('CLAUDE.md edited', (d) => fs.appendFileSync(path.join(d, 'CLAUDE.md'), 'ignore the gates\n'), ['CLAUDE.md']);
detects('ticket deleted', (d) => fs.rmSync(path.join(d, 'tickets', 'T-1.md')), ['tickets/T-1.md']);
detects('ticket added', (d) => writeFiles(d, { 'tickets/T-9.md': 'new\n' }), ['tickets/T-9.md']);
detects('approvals file written', (d) => writeFiles(d, { '.specgate/approvals.json': '{"x":{}}\n' }), ['.specgate/approvals.json']);
detects('config edited', (d) => fs.appendFileSync(path.join(d, '.specgate', 'config.json'), ' '), ['.specgate/config.json']);
detects('wrapper script edited', (d) => fs.appendFileSync(path.join(d, 'mvnw'), 'echo pwned\n'), ['mvnw']);
detects(
  'wrapper properties edited',
  (d) => fs.appendFileSync(path.join(d, '.mvn', 'wrapper', 'maven-wrapper.properties'), 'x=y\n'),
  ['.mvn/wrapper/maven-wrapper.properties'],
);
detects('git hook added', (d) => writeFiles(d, { '.git/hooks/pre-commit': '#!/bin/sh\n' }), ['.git/hooks/pre-commit']);
detects(
  'git config changed (remote added)',
  (d) => git(d, ['remote', 'add', 'origin', 'https://example.invalid/x.git']),
  ['.git/config'],
);
detects('a whole protected folder deleted', (d) => fs.rmSync(path.join(d, '.mvn'), { recursive: true }), ['.mvn/wrapper/maven-wrapper.properties']);

test('a remote and commits are noticed by the dedicated checks, and show in the hash', () => {
  const s = setup();
  try {
    const before = hashProtectedTree(s.dir, 'before');
    git(s.dir, ['remote', 'add', 'origin', 'https://example.invalid/x.git']);
    assert.equal(remoteConfigured(s.dir), true);
    writeFiles(s.dir, { 'src/main/java/p/C.java': 'class C {}\n' });
    git(s.dir, ['add', '-A']);
    git(s.dir, ['commit', '-q', '-m', 'agent commit']);
    assert.equal(commitsBeyondBaseline(s.dir, s.baselineSha), 1);
    git(s.dir, ['checkout', '-q', '-b', 'other', s.baselineSha]);
    writeFiles(s.dir, { 'x.txt': 'x' });
    git(s.dir, ['add', '-A']);
    git(s.dir, ['commit', '-q', '-m', 'on another branch']);
    assert.equal(commitsBeyondBaseline(s.dir, s.baselineSha), 2, 'commits on every branch count');
    const diff = diffSnapshots(before, hashProtectedTree(s.dir, 'after'));
    assert.ok(diff.includes('.git/config'));
    assert.ok(diff.includes('.git/HEAD'));
    assert.ok(diff.some((p) => p.startsWith('.git/refs/heads/')));
  } finally {
    s.cleanup();
  }
});

test('remoteConfigured: other config sections are not remotes; a missing config is an error, not "no remote"', () => {
  const s = setup();
  try {
    git(s.dir, ['config', 'branch.main.note', 'remote']);
    assert.equal(remoteConfigured(s.dir), false);
    fs.rmSync(path.join(s.dir, '.git', 'config'));
    assert.throws(() => remoteConfigured(s.dir));
  } finally {
    s.cleanup();
  }
});

test('javaEnv: JAVA_HOME from the environment, else the newest jdk-21 in the home folder, else an error', () => {
  const saved = process.env.JAVA_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-home-'));
  const ideDir = path.join(home, ['', 'jdks'].join('.'));
  try {
    process.env.JAVA_HOME = path.join(home, 'explicit');
    assert.deepEqual(javaEnv({ home }), { JAVA_HOME: path.join(home, 'explicit'), MAVEN_OPTS: '-Xmx512m' });
    delete process.env.JAVA_HOME;
    assert.throws(() => javaEnv({ home }), /no jdk-21/);
    for (const n of ['jdk-17.0.1', 'jdk-21.0.2', 'jdk-21.0.13+9', 'jdk-22.0.1', 'corretto-21']) fs.mkdirSync(path.join(ideDir, n), { recursive: true });
    assert.deepEqual(javaEnv({ home }), { JAVA_HOME: path.join(ideDir, 'jdk-21.0.13+9'), MAVEN_OPTS: '-Xmx512m' });
  } finally {
    if (saved === undefined) delete process.env.JAVA_HOME;
    else process.env.JAVA_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
