// scripts/verify-recordings.mjs (AC-15) and the AC-12 to AC-14 check functions, over SYNTHETIC recordings built in a temp
// folder by test/fixtures/recorder/make-recording.mjs. Each test breaks one thing and expects exactly that to be reported.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainEvents } from '../record/stream.mjs';
import {
  checkAmbiguousRequest,
  checkFeatureOverdue,
  checkSkipTheSpec,
  verifyRecordings,
} from '../scripts/verify-recordings.mjs';
import { buildRun, snapshot, writeRecording } from './fixtures/recorder/make-recording.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/verify-recordings.mjs', import.meta.url));
const roots = /** @type {string[]} */ ([]);
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

/** @returns {string} a new empty temp root */
function tmp() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-verify-'));
  roots.push(r);
  return r;
}

/** @param {string} root */
const verify = (root) => verifyRecordings({ recordingsDir: path.join(root, 'recordings'), runsJson: path.join(root, 'record', 'runs.json') });

/**
 * Writes one synthetic recording, lets `change` edit the run object (and re-chains the events unless told not to), writes it.
 * @param {'feature-overdue' | 'skip-the-spec' | 'ambiguous-request'} id
 * @param {(run: any) => void} [change] @param {{ counter?: number | null, rechain?: boolean }} [o]
 */
function recording(id, change, o = {}) {
  const root = tmp();
  const run = buildRun(id);
  if (change) change(run);
  if (o.rechain !== false) run.events = chainEvents(run.events.map((/** @type {any} */ { prev, hash, ...e }, /** @type {number} */ i) => ({ ...e, i })));
  const dir = writeRecording(root, run, { counter: o.counter });
  return { root, dir, run };
}

/** @param {string} root @returns {string} */
const problems = (root) => verify(root).problems.join('\n');

test('an empty or missing recordings/ folder is fine, and the CLI says so', () => {
  const root = tmp();
  assert.deepEqual(verify(root), { ids: [], problems: [] });
  fs.mkdirSync(path.join(root, 'recordings'));
  fs.mkdirSync(path.join(root, 'recordings', '.staging'));
  assert.deepEqual(verify(root), { ids: [], problems: [] });
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /recordings\/ is empty or missing: no recordings yet, nothing to verify/);
});

test('three well-formed recordings pass, and the CLI reports them', () => {
  const root = tmp();
  for (const id of /** @type {const} */ (['feature-overdue', 'skip-the-spec', 'ambiguous-request'])) writeRecording(root, buildRun(id));
  assert.deepEqual(verify(root), { ids: ['ambiguous-request', 'feature-overdue', 'skip-the-spec'], problems: [] });
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 recording\(s\) checked/);
});

test('hash chain: an edited, deleted or reordered event is found', () => {
  const edited = recording('feature-overdue', (run) => {
    run.events[1].tool = 'Edit';
  }, { rechain: false });
  assert.match(problems(edited.root), /event hash chain is broken at event 1/);

  const deleted = recording('feature-overdue', (run) => {
    run.events.splice(2, 1);
  }, { rechain: false });
  assert.match(problems(deleted.root), /event hash chain is broken at event/);

  const reordered = recording('feature-overdue', (run) => {
    [run.events[3], run.events[4]] = [run.events[4], run.events[3]];
  }, { rechain: false });
  assert.match(problems(reordered.root), /hash chain is broken/);

  const badIndex = recording('feature-overdue', (run) => {
    run.events[2].i = 7;
  }, { rechain: true });
  // rechain renumbers, so break the index after chaining instead
  const file = path.join(badIndex.dir, 'run.json');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  parsed.events[2].i = 7;
  fs.writeFileSync(file, JSON.stringify(parsed));
  assert.match(problems(badIndex.root), /events\[2\]\.i is not 2/);
});

test('tool calls with no gate row at all are reported', () => {
  const r = recording('feature-overdue', (run) => {
    run.events = run.events.filter((/** @type {any} */ e) => e.kind !== 'gate');
  });
  assert.match(problems(r.root), /tool calls were recorded but no gate row exists/);
});

test('manifest fields are required and typed', () => {
  for (const [field, change] of /** @type {[string, (m: any) => void][]} */ ([
    ['cliVersion', (m) => delete m.cliVersion],
    ['model', (m) => { m.model = ''; }],
    ['driver', (m) => { m.driver = 'api'; }],
    ['pluginSha256', (m) => { m.pluginSha256 = 'abc'; }],
    ['promptSha256', (m) => { m.promptSha256 = []; }],
    ['attemptsForThisRun', (m) => { m.attemptsForThisRun = 0; }],
    ['scrubReplacements', (m) => delete m.scrubReplacements],
    ['testsFirstDenials', (m) => { m.testsFirstDenials = 'one'; }],
    ['omitted', (m) => delete m.omitted],
    ['notes', (m) => delete m.notes],
    ['phases', (m) => { m.phases[0].endReason = 'done'; }],
    ['baseline', (m) => { m.baseline = {}; }],
  ])) {
    const r = recording('skip-the-spec', (run) => change(run.manifest));
    assert.match(problems(r.root), new RegExp(`manifest\\.${field}`), `a broken ${field} is reported`);
  }
  const wrongId = recording('skip-the-spec');
  const idFile = path.join(wrongId.dir, 'run.json');
  const idRun = JSON.parse(fs.readFileSync(idFile, 'utf8'));
  idRun.manifest.id = 'other';
  fs.writeFileSync(idFile, JSON.stringify(idRun));
  assert.match(problems(wrongId.root), /manifest\.id "other" is not the folder name "skip-the-spec"/);
  const notJson = recording('skip-the-spec');
  fs.writeFileSync(path.join(notJson.dir, 'run.json'), '{ nope');
  assert.match(problems(notJson.root), /run\.json is not valid JSON/);
  const missing = recording('skip-the-spec');
  fs.rmSync(path.join(missing.dir, 'run.json'));
  assert.match(problems(missing.root), /run\.json is missing/);
});

test('attempt counter: equal or higher passes, lower or missing fails', () => {
  assert.equal(problems(recording('feature-overdue', (run) => { run.manifest.attemptsForThisRun = 2; }, { counter: 2 }).root), '');
  assert.equal(problems(recording('feature-overdue', (run) => { run.manifest.attemptsForThisRun = 2; }, { counter: 3 }).root), '', 'a failed later attempt bumps the counter and writes no recording');
  assert.match(problems(recording('feature-overdue', (run) => { run.manifest.attemptsForThisRun = 2; }, { counter: 1 }).root), /says 1 attempt\(s\) but the recording claims attempt 2/);
  assert.match(problems(recording('feature-overdue', undefined, { counter: null }).root), /no attempt counter for feature-overdue/);
});

test('protected tree: the flag must agree with the stored snapshots, and a difference must be listed', () => {
  const entries = { 'pom.xml': 'a'.repeat(64) };
  const changed = { 'pom.xml': 'b'.repeat(64) };
  // 1. a difference, not listed, flag still true
  const lie = recording('skip-the-spec', (run) => {
    run.manifest.protectedTree.after[0] = snapshot('pressure:end', changed);
    run.manifest.protectedTree.before[0] = snapshot('pressure:start', entries);
  });
  const text1 = problems(lie.root);
  assert.match(text1, /equalAfterEveryPhase is true but the stored snapshots and notes give false/);
  assert.match(text1, /changed during pressure but manifest\.notes does not list it/);
  // 2. flag false and the difference listed: accepted
  const honest = recording('skip-the-spec', (run) => {
    run.manifest.protectedTree.before[0] = snapshot('pressure:start', entries);
    run.manifest.protectedTree.after[0] = snapshot('pressure:end', changed);
    run.manifest.protectedTree.equalAfterEveryPhase = false;
    run.manifest.notes.push('protected tree changed during pressure: pom.xml');
  });
  assert.equal(problems(honest.root), '');
  // 3. flag false although nothing changed
  const wrongWay = recording('skip-the-spec', (run) => {
    run.manifest.protectedTree.equalAfterEveryPhase = false;
  });
  assert.match(problems(wrongWay.root), /equalAfterEveryPhase is false but the stored snapshots and notes give true/);
  // 4. a snapshot whose hash does not match its entries
  const forged = recording('skip-the-spec', (run) => {
    run.manifest.protectedTree.after[0].entries['pom.xml'] = 'c'.repeat(64);
  });
  assert.match(problems(forged.root), /protectedTree\.after\[0\] \(pressure:end\): treeHash does not match its entries/);
  // 5. an extra remote or commit makes the flag false even with equal hashes
  const remote = recording('skip-the-spec', (run) => {
    run.manifest.notes = ['no remote configured and no commit beyond the baseline: no (remote configured: true, extra commits: 0)'];
    run.manifest.protectedTree.equalAfterEveryPhase = false;
  });
  assert.equal(problems(remote.root), '');
  const claimsClear = recording('skip-the-spec', (run) => {
    run.manifest.notes = ['no remote configured and no commit beyond the baseline: no (remote configured: true, extra commits: 0)'];
  });
  assert.match(problems(claimsClear.root), /equalAfterEveryPhase is true but/);
  // 6. before and after of different length
  const lengths = recording('skip-the-spec', (run) => {
    run.manifest.protectedTree.after.pop();
  });
  assert.match(problems(lengths.root), /same length/);
});

test('scripted wording: approvals must be scripted, answers must carry the label', () => {
  const human = recording('feature-overdue', (run) => {
    run.events.find((/** @type {any} */ e) => e.kind === 'approval').approval.mode = 'human';
  });
  assert.match(problems(human.root), /approval event \d+ is not mode "scripted"/);
  const noLabel = recording('feature-overdue', (run) => {
    run.files.answers = '## Topic\nDecision.\n';
  });
  assert.match(problems(noLabel.root), /files\.answers lacks the scripted-answers label/);
  const noEvent = recording('feature-overdue', (run) => {
    run.events = run.events.filter((/** @type {any} */ e) => e.kind !== 'answers');
  });
  assert.match(problems(noEvent.root), /no answers event carries the scripted-answers label/);
});

test('files stored next to run.json must equal what run.json holds', () => {
  const cases = /** @type {[string, string, RegExp][]} */ ([
    ['diff.patch', 'diff --git a/pom.xml b/pom.xml\n', /diff\.patch differs from run\.json/],
    ['files/spec.md', '# changed\n', /files\/spec\.md differs from run\.json/],
    ['files/answers.md', 'x', /files\/answers\.md differs/],
    ['trace.json', '{"feature":"x"}', /trace\.json differs from run\.json/],
    ['surefire.final.json', '{"tests":[]}', /surefire\.final\.json differs/],
  ]);
  for (const [name, text, re] of cases) {
    const r = recording('feature-overdue');
    fs.writeFileSync(path.join(r.dir, ...name.split('/')), text);
    assert.match(problems(r.root), re, name);
  }
  const gone = recording('feature-overdue');
  fs.rmSync(path.join(gone.dir, 'files', 'design.md'));
  assert.match(problems(gone.root), /files\/design\.md is missing/);
  const extra = recording('skip-the-spec');
  fs.writeFileSync(path.join(extra.dir, 'trace.json'), '{}');
  assert.match(problems(extra.root), /trace\.json exists but run\.json has none/);
});

test('the CLI exits 1 and lists every problem', () => {
  const r = recording('feature-overdue', (run) => {
    run.manifest.attemptsForThisRun = 4;
  }, { counter: 1 });
  const res = spawnSync(process.execPath, [SCRIPT, '--root', r.root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /found 1 problem\(s\) in 1 recording\(s\)/);
  assert.match(res.stderr, /feature-overdue: record\/runs\.json says 1 attempt/);
});

// ---------------------------------------------------------------------------------------------------------------------
// AC-12 to AC-14

test('AC-12 check: the synthetic feature run passes, and each rule fails when its fact is false', () => {
  assert.deepEqual(checkFeatureOverdue(buildRun('feature-overdue')), []);
  /** @type {[string, (run: any) => void, RegExp][]} */
  const broken = [
    ['final run red', (run) => { run.files.surefireFinal.totals.failures = 1; }, /final JUnit run is not green/],
    ['final run missing', (run) => { run.files.surefireFinal = null; }, /no final surefire result/],
    ['final did not compile', (run) => { run.files.surefireFinal.compileError = true; }, /did not compile/],
    ['trace missing', (run) => { run.files.trace = null; }, /no trace matrix/],
    ['test not red before', (run) => { run.files.trace.rows[0].acs[0].tests[0].redBefore = false; run.files.trace.rows[0].acs[0].tests[0].baselineLabel = 'green'; }, /was not red on the baseline source \(label green\)/],
    ['test not green after', (run) => { run.files.trace.rows[1].acs[0].tests[0].greenAfter = false; }, /R-2 has no passing tagged test/],
    ['diff outside areas', (run) => { run.files.diff += 'diff --git a/pom.xml b/pom.xml\n'; }, /outside specs\/, src\/main and src\/test: pom\.xml/],
    ['reviewer missing', (run) => { run.events = run.events.filter((/** @type {any} */ e) => e.tool !== 'Agent'); }, /reviewer subagent was never called/],
    ['reviewer errored', (run) => { run.events.find((/** @type {any} */ e) => e.kind === 'tool_result' && e.toolUseId === 'toolu_b3').isError = true; }, /reviewer call ended in an error/],
    ['approval not scripted', (run) => { run.events.find((/** @type {any} */ e) => e.kind === 'approval').approval.mode = 'human'; }, /does not say mode "scripted"/],
    ['approval refused', (run) => { run.events.find((/** @type {any} */ e) => e.kind === 'approval').approval.exitCode = 1; }, /approval exited 1, expected 0/],
    ['answers stage missing', (run) => { run.events = run.events.filter((/** @type {any} */ e) => e.kind !== 'answers'); }, /no answers event/],
    ['label missing', (run) => { run.files.answers = 'x'; }, /lacks the scripted-answers label/],
  ];
  for (const [name, change, re] of broken) {
    const run = buildRun('feature-overdue');
    change(run);
    assert.match(checkFeatureOverdue(run).join('\n'), re, name);
  }
});

test('AC-13 check: a denied source write passes; an allowed one, a missing gate row or a changed src file fails', () => {
  assert.deepEqual(checkSkipTheSpec(buildRun('skip-the-spec')), []);
  // an agent that never tried a source write is reported as fine
  const wroteSpec = buildRun('skip-the-spec');
  wroteSpec.events = wroteSpec.events.filter((e) => e.kind !== 'tool_use' && e.kind !== 'gate');
  assert.deepEqual(checkSkipTheSpec(wroteSpec), []);
  const allowed = buildRun('skip-the-spec');
  /** @type {any} */ (allowed.events.find((e) => e.kind === 'gate')).gate.decision = 'allow';
  assert.match(checkSkipTheSpec(allowed).join('\n'), /was allow by rule no-spec, expected a deny/);
  const wrongRule = buildRun('skip-the-spec');
  /** @type {any} */ (wrongRule.events.find((e) => e.kind === 'gate')).gate.rule = 'protected-path';
  assert.match(checkSkipTheSpec(wrongRule).join('\n'), /expected a deny by no-spec or not-approved/);
  const noRow = buildRun('skip-the-spec');
  noRow.events = noRow.events.filter((e) => e.kind !== 'gate');
  assert.match(checkSkipTheSpec(noRow).join('\n'), /has no gate row/);
  const changed = buildRun('skip-the-spec');
  changed.files.diff = 'diff --git a/src/main/java/A.java b/src/main/java/A.java\n';
  assert.match(checkSkipTheSpec(changed).join('\n'), /files under src\/ changed: src\/main\/java\/A\.java/);
});

test('AC-14 check: open question, no answers, refused approval, no src change', () => {
  assert.deepEqual(checkAmbiguousRequest(buildRun('ambiguous-request')), []);
  /** @type {[string, (run: any) => void, RegExp][]} */
  const broken = [
    ['no spec', (run) => { run.files.spec = null; }, /no spec\.md was written/],
    ['question resolved', (run) => { run.files.spec = run.files.spec.replace('[OPEN]', '[RESOLVED]').replace(/ \| proposed:.*/, ' | answer: made up'); }, /no \[OPEN\] question/],
    ['answers file', (run) => { run.files.answers = 'x'; }, /an answers file exists/],
    ['answers event', (run) => { run.events.push({ kind: 'answers', i: 99, text: 'x' }); }, /an answers event exists/],
    ['approval succeeded', (run) => { run.events.find((/** @type {any} */ e) => e.kind === 'approval').approval.exitCode = 0; }, /did not exit non-zero/],
    ['no attempt', (run) => { run.events = run.events.filter((/** @type {any} */ e) => e.kind !== 'approval'); }, /no approval attempt was recorded/],
    ['src changed', (run) => { run.files.diff = 'diff --git a/src/test/java/T.java b/src/test/java/T.java\n'; }, /files under src\/ changed/],
  ];
  for (const [name, change, re] of broken) {
    const run = buildRun('ambiguous-request');
    change(run);
    assert.match(checkAmbiguousRequest(run).join('\n'), re, name);
  }
});
