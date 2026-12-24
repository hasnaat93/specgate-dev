// AC-18: recorder hygiene. A fake child (a node script that sleeps) with a grandchild is killed by process-tree kill on
// timeout, abort or turn limit; afterwards no child of the recorder remains; free RAM is logged before and after.
// Also covers runMvnw (tree kill of a fake mvnw that sleeps; no JVM, no Maven). No model call, no spend.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runClaude, killTree, listChildren, findDescendants } from '../record/claude.mjs';
import { runMvnw, findBash } from '../record/workspace.mjs';

const isWin = process.platform === 'win32';

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/** Pids this test started. Anything still alive at the end is killed (by pid) so a failing test leaves nothing behind. */
const started = new Set(/** @type {number[]} */ ([]));
test.after(() => {
  for (const pid of started) {
    if (alive(pid)) {
      try {
        killTree(pid);
      } catch {
        // gone
      }
    }
  }
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder proc '));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Parent that starts a grandchild, prints both pids as a JSON line, then does `tail`. @param {string} name @param {string} tail @param {'ignore' | 'inherit'} stdio */
function fakeParent(name, tail, stdio = 'ignore') {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    `import { spawn } from 'node:child_process';
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: '${stdio}' });
console.log(JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));
${tail}
`,
  );
  return file;
}

/** @param {{ lines: string[] }} result @returns {{ parent: number, grandchild: number }} */
function pids(result) {
  const found = JSON.parse(result.lines[0]);
  started.add(found.parent);
  started.add(found.grandchild);
  return found;
}

test('timeout: parent and grandchild are killed, nothing is left, RAM is logged before and after', async () => {
  const script = fakeParent('sleeper.mjs', 'setInterval(() => {}, 1000);');
  /** @type {string[]} */
  const logs = [];
  const result = await runClaude({ args: [], command: process.execPath, commandArgs: [script], prompt: 'x', cwd: dir, timeoutMs: 3000, log: (m) => logs.push(m) });
  const { parent, grandchild } = pids(result);
  assert.equal(result.timedOut, true);
  assert.equal(result.aborted, false);
  assert.equal(result.pid, parent);
  assert.ok(parent !== grandchild && parent > 0 && grandchild > 0);
  assert.ok(!alive(parent), 'parent still running');
  assert.ok(!alive(grandchild), 'grandchild still running');
  assert.deepEqual(result.childrenLeft, []);
  assert.deepEqual(listChildren(parent), []);
  assert.ok(result.durationMs >= 2500 && result.durationMs < 20000, `took ${result.durationMs} ms`);
  const ram = logs.filter((l) => l.startsWith('[ram]'));
  assert.equal(ram.length, 2);
  assert.match(ram[0], /free [\d.]+ GB before/);
  assert.match(ram[1], /free [\d.]+ GB after/);
  assert.ok(result.ramBeforeGb > 0 && result.ramAfterGb > 0);
});

test('a callback abort kills the whole tree too', async () => {
  const script = fakeParent('abort.mjs', 'console.log("second line");\nsetInterval(() => {}, 1000);');
  const result = await runClaude({
    args: [], command: process.execPath, commandArgs: [script], prompt: '', cwd: dir, timeoutMs: 60000, log: () => {},
    onLine: (line) => (line === 'second line' ? 'abort' : undefined),
  });
  const { parent, grandchild } = pids(result);
  assert.equal(result.aborted, true);
  assert.equal(result.abortReason, 'callback');
  assert.equal(result.timedOut, false);
  assert.ok(!alive(parent) && !alive(grandchild));
  assert.deepEqual(result.childrenLeft, []);
  assert.ok(result.durationMs < 30000);
});

test('the turn limit aborts a runaway child and kills its tree', async () => {
  const script = fakeParent(
    'turns.mjs',
    `for (const id of ['m1', 'm2', 'm3', 'm4']) console.log(JSON.stringify({ type: 'assistant', message: { id, content: [] }, parent_tool_use_id: null }));
console.log(JSON.stringify({ type: 'assistant', message: { id: 'sub', content: [] }, parent_tool_use_id: 'toolu_x' }));
setInterval(() => {}, 1000);`,
  );
  const result = await runClaude({
    args: [], command: process.execPath, commandArgs: [script], prompt: '', cwd: dir, timeoutMs: 60000, maxTurns: 3, log: () => {},
  });
  const { parent, grandchild } = pids(result);
  assert.equal(result.aborted, true);
  assert.equal(result.abortReason, 'turns');
  assert.ok(!alive(parent) && !alive(grandchild));
  // stopped at the 4th main-thread message, so the sub-agent line after it was not needed
  assert.ok(result.lines.filter((l) => l.includes('"m')).length >= 4);
});

test('a child that exits normally and leaves a grandchild holding its output is not waited on for ever, and the grandchild is killed', { skip: !isWin && 'orphans are re-parented outside the recorded tree on POSIX' }, async () => {
  const script = fakeParent('orphan.mjs', 'process.exit(0);', 'inherit');
  const result = await runClaude({ args: [], command: process.execPath, commandArgs: [script], prompt: '', cwd: dir, timeoutMs: 60000, log: () => {} });
  const { parent, grandchild } = pids(result);
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0);
  assert.ok(!alive(parent));
  assert.ok(!alive(grandchild), 'the orphan was left running');
  assert.deepEqual(result.childrenLeft, []);
  assert.ok(result.durationMs < 30000, `took ${result.durationMs} ms`);
});

test('a normal run reports its exit code and all lines, and starts no leftover', async () => {
  const script = path.join(dir, 'normal.mjs');
  fs.writeFileSync(script, `console.log('one');\nconsole.log('two\\r');\nprocess.stdout.write('three-without-newline');\nconsole.error('warn');\nprocess.exit(3);\n`);
  const result = await runClaude({ args: [], command: process.execPath, commandArgs: [script], prompt: '', cwd: dir, timeoutMs: 30000, log: () => {} });
  started.add(result.pid);
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.lines, ['one', 'two', 'three-without-newline']);
  assert.match(result.stderr, /warn/);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.deepEqual(result.childrenLeft, []);
});

test('killTree refuses the recorder itself and nonsense pids', () => {
  for (const bad of [process.pid, 0, 1, -5, 1.5, NaN]) assert.throws(() => killTree(bad), /refusing/, String(bad));
  assert.ok(alive(process.pid));
});

test('listChildren sees a descendant of a live child, and nothing for a dead pid', async () => {
  const script = fakeParent('list.mjs', 'setInterval(() => {}, 1000);');
  /** @type {number | undefined} */
  let seenParent;
  /** @type {number[]} */
  let kids = [];
  const result = await runClaude({
    args: [], command: process.execPath, commandArgs: [script], prompt: '', cwd: dir, timeoutMs: 20000, log: () => {},
    onLine: (line) => {
      const p = JSON.parse(line);
      seenParent = p.parent;
      started.add(p.parent);
      started.add(p.grandchild);
      kids = listChildren(p.parent);
      assert.ok(kids.includes(p.grandchild), 'grandchild not listed');
      // the creation time is read from the real process table and used as a filter
      assert.ok(listChildren(p.parent, { since: Date.now() - 60000 }).includes(p.grandchild));
      assert.deepEqual(listChildren(p.parent, { since: Date.now() + 60000 }), []);
      return 'abort';
    },
  });
  assert.equal(result.aborted, true);
  assert.ok(seenParent);
  assert.ok(kids.length >= 1);
  assert.deepEqual(listChildren(/** @type {number} */ (seenParent)), []);
});

test('findDescendants: only processes younger than the child count, so a reused pid cannot hit a stranger', () => {
  const rows = [
    { pid: 100, ppid: 1, createdMs: 5000 }, // the child we started
    { pid: 101, ppid: 100, createdMs: 5100 },
    { pid: 102, ppid: 101, createdMs: 5200 },
    { pid: 400, ppid: 100, createdMs: 5300 }, // orphan still naming its dead parent
    { pid: 500, ppid: 102, createdMs: 0 }, // creation time unknown: accepted
    { pid: 300, ppid: 100, createdMs: 1000 }, // OLDER: an unrelated process that names a dead parent with the same pid
    { pid: 301, ppid: 300, createdMs: 6000 }, // child of that stranger: never reached
    { pid: 7, ppid: 7, createdMs: 5000 }, // self-parented row
    { pid: 8, ppid: 9, createdMs: 5000 },
    { pid: 9, ppid: 8, createdMs: 5000 }, // a cycle elsewhere
  ];
  assert.deepEqual(findDescendants(rows, 100, 4000), [101, 102, 400, 500]);
  assert.deepEqual(findDescendants(rows, 100, 0), [101, 102, 300, 301, 400, 500]);
  assert.deepEqual(findDescendants(rows, 101, 4000), [102, 500]);
  assert.deepEqual(findDescendants(rows, 555, 0), []);
  assert.deepEqual(findDescendants(rows, 8, 0), [9]);
});

test('runMvnw: runs ./mvnw through Git Bash in a workspace whose path has a space, with the env it was given', async () => {
  const ws = path.join(dir, 'ws with space');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'mvnw'), '#!/bin/sh\necho "args=$*"\necho "opts=$MAVEN_OPTS"\necho "cdb=$(basename "$PWD")"\nexit 3\n');
  const out = await runMvnw(ws, ['-q', '-o', 'test'], { timeoutMs: 60000, env: { MAVEN_OPTS: '-Xmx512m' }, log: () => {} });
  assert.equal(out.exitCode, 3);
  assert.equal(out.timedOut, false);
  assert.match(out.output, /args=-q -o test/);
  assert.match(out.output, /opts=-Xmx512m/);
  assert.match(out.output, /cdb=ws with space/);
  assert.ok(findBash().length > 0);
});

test('runMvnw: a hung maven is killed with its children after the timeout', async () => {
  const ws = path.join(dir, 'ws hung');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'mvnw'), '#!/bin/sh\necho "started $$"\nsleep 300\n');
  const out = await runMvnw(ws, ['test'], { timeoutMs: 4000, env: { MAVEN_OPTS: '-Xmx512m' }, log: () => {} });
  assert.equal(out.timedOut, true);
  assert.match(out.output, /started/);
  // runProcess throws if any descendant is left, so reaching this line means the tree is gone
});
