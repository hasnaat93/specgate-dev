// record/run.mjs end to end with a FAKE claude (test/fixtures/recorder/fake-claude.mjs) and a FAKE Maven. No model is called,
// no money is spent, nothing outside a temp folder is written: every path of the run is injected. The fake claude plays the
// hook too: it runs the real gate on the live workspace and writes real-shaped audit rows, so the recorder's audit-to-gate-event
// join, derive-state compare, protected-tree hashing, trace, scrub and hash chain all run for real.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runClaude, listChildren } from '../record/claude.mjs';
import { deriveState } from '../record/derive-state.mjs';
import { chainEvents, verifyChain } from '../record/stream.mjs';
import {
  RecordingFailed,
  RecordingRefused,
  assertMayOverwrite,
  assertNoLocalPaths,
  bumpAttempt,
  defaultDeps,
  mergeGateEvents,
  outsideAllowedAreas,
  patchPaths,
  readAuditLines,
  readCaps,
  readRuns,
  runRecording,
  scrubEvents,
} from '../record/run.mjs';
import { createLocalScrubber } from '../record/scrub.mjs';
import { evaluate } from '../plugin/gate/gate.mjs';
import { testConfig } from '../plugin/gate/presets.mjs';
import { readTestSources } from '../plugin/gate/state.mjs';
import { scanTestTags } from '../plugin/gate/trace.mjs';
import { checkAmbiguousRequest, checkFeatureOverdue, checkSkipTheSpec, verifyRecordings } from '../scripts/verify-recordings.mjs';
import { makeFakeMvn } from './fixtures/recorder/fake-mvn.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(REPO, 'test', 'fixtures', 'recorder', 'fake-claude.mjs');
const sha256 = (/** @type {string} */ s) => createHash('sha256').update(s, 'utf8').digest('hex');
const roots = /** @type {string[]} */ ([]);
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/** @param {number} pid @returns {string} command line and creation time of a process, for a failure message */
function describePid(pid) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ForEach-Object { "$($_.Name) created $($_.CreationDate) parent $($_.ParentProcessId) :: $($_.CommandLine)" }`], { encoding: 'utf8', timeout: 20000 });
  return (r.stdout || r.stderr || 'no such process').trim();
}

/** A throw-away folder holding everything one test run writes: recordings, counter, ledger, caps and the workspace parent. */
function makeEnv(label = 'run') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sg-rec-${label}-`));
  roots.push(root);
  const env = {
    root,
    recordingsDir: path.join(root, 'recordings'),
    runsJson: path.join(root, 'runs.json'),
    ledger: path.join(root, 'spend.json'),
    caps: path.join(root, 'caps.json'),
    tmpRoot: path.join(root, 'tmp'),
    pidfile: path.join(root, 'grandchild.pid'),
  };
  fs.mkdirSync(env.tmpRoot, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'record', 'caps.json'), env.caps);
  fs.writeFileSync(env.runsJson, '{}\n');
  return env;
}

/**
 * Deps with the fake claude. `fakeOpts` maps a phase name (or '*') to the fake's options.
 * @param {ReturnType<typeof makeEnv>} env
 * @param {string} runId
 * @param {{ fakeOpts?: Record<string, object>, mvn?: ReturnType<typeof makeFakeMvn>, phaseTimeoutMs?: number, maxTurns?: number, derive?: (dir: string) => any, logs?: string[] }} [o]
 */
function makeDeps(env, runId, o = {}) {
  /** @type {any[]} */
  const seen = [];
  const mvn = o.mvn ?? makeFakeMvn();
  const logs = o.logs ?? [];
  /** @type {import('../record/run.mjs').RecorderDeps} */
  const deps = {
    paths: {
      recordingsDir: env.recordingsDir,
      runsJson: env.runsJson,
      ledger: env.ledger,
      caps: env.caps,
      sampleApp: path.join(REPO, 'sample-app'),
      pluginDir: path.join(REPO, 'plugin'),
      promptsDir: path.join(REPO, 'record', 'prompts'),
      answersDir: path.join(REPO, 'record', 'answers'),
      specgateBin: path.join(REPO, 'plugin', 'bin', 'specgate.mjs'),
    },
    claude: async (call) => {
      seen.push(call);
      return runClaude({
        args: call.args,
        prompt: call.prompt,
        cwd: call.cwd,
        env: { ...call.env, FAKE_RUN: runId, FAKE_PHASE: call.phase, FAKE_OPTS: JSON.stringify(o.fakeOpts?.[call.phase] ?? o.fakeOpts?.['*'] ?? {}), FAKE_PIDFILE: env.pidfile },
        timeoutMs: call.timeoutMs,
        maxTurns: call.maxTurns,
        log: call.log,
        command: process.execPath,
        commandArgs: [FAKE],
      });
    },
    mvn: mvn.mvn,
    javaEnv: () => ({ JAVA_HOME: 'fake-java-home', MAVEN_OPTS: '-Xmx64m' }),
    cliVersion: async () => 'fake-claude 0.0.0',
    tmpRoot: env.tmpRoot,
    model: 'fake-model',
    effort: 'low',
    phaseTimeoutMs: o.phaseTimeoutMs ?? 60000,
    mvnTimeoutMs: 60000,
    maxTurns: o.maxTurns ?? 80,
    spendLimitUsd: 3.2,
    log: (m) => logs.push(m),
    ...(o.derive ? { deriveState: o.derive } : {}),
  };
  return { deps, seen, mvn, logs };
}

/** @param {string} dir @returns {string[]} every file under dir */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** @param {ReturnType<typeof makeEnv>} env @param {string} id @returns {any} */
const readRun = (env, id) => JSON.parse(fs.readFileSync(path.join(env.recordingsDir, id, 'run.json'), 'utf8'));

/** The test must never leave a child of this process running. */
function assertNoChildren(/** @type {number} */ since) {
  const left = listChildren(process.pid, { since: since - 1000 }).filter(alive);
  assert.deepEqual(left, [], 'no child process may be left');
}

// ---------------------------------------------------------------------------------------------------------------------

test('feature-overdue: all phases, gate rows, state compare, trace, scrub, chain, cleanup', async () => {
  const started = Date.now();
  const env = makeEnv('full');
  const { deps, seen, mvn, logs } = makeDeps(env, 'feature-overdue', { fakeOpts: { analyse: { leak: true }, resolve: { stopBlock: true } } });
  const result = await runRecording('feature-overdue', deps);
  assert.equal(result.attempts, 1);
  assert.deepEqual(readRuns(env.runsJson)['feature-overdue'].attempts, 1);

  // what was asked of claude: phases in order, flags and the per-phase caps from caps.json, the committed prompts verbatim
  assert.deepEqual(seen.map((c) => c.phase), ['analyse', 'resolve', 'build']);
  const caps = readCaps(env.caps);
  assert.deepEqual(seen.map((c) => c.capUsd), [caps.analyse, caps.resolve, caps.build]);
  for (const c of seen) {
    assert.equal(c.args[c.args.indexOf('--max-budget-usd') + 1], String(c.capUsd));
    assert.equal(c.args[c.args.indexOf('--plugin-dir') + 1], path.join(REPO, 'plugin'));
    assert.equal(c.args[c.args.indexOf('--setting-sources') + 1], '');
    assert.equal(c.timeoutMs, 60000);
    assert.equal(c.env.JAVA_HOME, 'fake-java-home');
    assert.match(path.basename(c.cwd), /^specgate ws /, 'the workspace folder name has a space');
  }
  const prompts = ['analyse', 'resolve', 'build'].map((n) => fs.readFileSync(path.join(REPO, 'record', 'prompts', `${n}.md`), 'utf8'));
  assert.deepEqual(seen.map((c) => c.prompt), prompts);

  // Maven: the pristine baseline, then the red copy (compile error), then the final run in the real workspace
  assert.equal(mvn.calls.length, 3);
  assert.deepEqual(mvn.calls[0].args, ['-o', '-q', 'test']);
  assert.deepEqual(mvn.calls[1].args, ['-o', 'test']);
  assert.match(path.basename(mvn.calls[1].dir), /^specgate red /);
  assert.equal(mvn.calls[2].dir, seen[0].cwd);
  assert.equal(mvn.calls[0].env?.JAVA_HOME, 'fake-java-home');

  const run = readRun(env, 'feature-overdue');
  const m = run.manifest;
  const baselineTests = scanTestTags(readTestSources(path.join(REPO, 'sample-app'))).length;
  assert.equal(m.baseline.testsTotal, baselineTests);
  assert.equal(m.baseline.testsGreen, baselineTests);
  assert.equal(m.attemptsForThisRun, 1);
  assert.equal(m.driver, 'claude-code-headless');
  assert.equal(m.cliVersion, 'fake-claude 0.0.0');
  assert.deepEqual(m.phases.map((/** @type {any} */ p) => `${p.name}:${p.endReason}`), ['analyse:completed', 'resolve:completed', 'build:completed']);
  assert.deepEqual(m.promptSha256, prompts.map(sha256));
  assert.match(m.pluginSha256, /^[0-9a-f]{64}$/);
  assert.match(m.sampleAppBaselineSha256, /^[0-9a-f]{64}$/);
  assert.equal(m.testsFirstDenials, 1, 'the real gate denied the first src/main write: tests first');
  assert.ok(m.omitted.some((/** @type {string} */ s) => /thinking/.test(s)) && m.omitted.some((/** @type {string} */ s) => /raw stream/.test(s)));

  // protected tree: pairwise, one pair per phase plus the recorder's Maven runs; the recorder's own approval write is between phases
  assert.equal(m.protectedTree.equalAfterEveryPhase, true);
  assert.equal(m.protectedTree.before.length, 4);
  assert.equal(m.protectedTree.after.length, 4);
  assert.deepEqual(m.protectedTree.before.map((/** @type {any} */ s) => s.label), ['analyse:start', 'resolve:start', 'build:start', 'recorder:start']);
  assert.ok(m.notes.some((/** @type {string} */ n) => /no remote configured and no commit beyond the baseline: yes/.test(n)));
  // the independent derivation was compared with state.mjs after every phase and the two recorder steps
  const derivedNote = m.notes.find((/** @type {string} */ n) => n.startsWith('independent state derivation matched state.mjs after:'));
  assert.match(derivedNote, /analyse phase.*answers.*resolve phase.*approval.*build phase/);

  // events: chain valid, indexes run on, answers and approval stages, gate rows join their tool_use
  assert.equal(verifyChain(run.events).ok, true);
  assert.ok(run.events.every((/** @type {any} */ e, /** @type {number} */ k) => e.i === k));
  const kinds = new Set(run.events.map((/** @type {any} */ e) => e.kind));
  for (const k of ['user_prompt', 'assistant_text', 'tool_use', 'tool_result', 'gate', 'answers', 'approval', 'subagent', 'summary', 'stop_gate']) assert.ok(kinds.has(k), `event kind ${k} present`);
  const approval = run.events.find((/** @type {any} */ e) => e.kind === 'approval');
  assert.equal(approval.approval.exitCode, 0);
  assert.equal(approval.approval.mode, 'scripted');
  assert.equal(approval.approval.by, 'record/run.mjs');
  assert.match(approval.approval.specHash, /^[0-9a-f]{64}$/);
  const gates = run.events.filter((/** @type {any} */ e) => e.kind === 'gate');
  assert.ok(gates.length >= 8);
  for (const g of gates) {
    const k = run.events.indexOf(g);
    const before = run.events[k - 1];
    assert.ok(before && (before.kind === 'tool_use' || before.kind === 'subagent') && before.toolUseId === g.toolUseId, `gate event ${g.i} follows its tool call`);
    // AC-20a in miniature: the stored row re-evaluates to the same decision with the stored config
    const again = evaluate(run.gateConfig, g.gate.state, g.gate.action);
    assert.deepEqual({ d: again.decision, r: again.rule }, { d: g.gate.decision, r: g.gate.rule }, `gate event ${g.i} re-evaluates`);
  }
  assert.equal(run.gateConfig.root, '/work/toollib');
  assert.ok(gates.some((/** @type {any} */ g) => g.gate.decision === 'deny' && g.gate.rule === 'tests-first'));
  assert.ok(gates.some((/** @type {any} */ g) => g.tool === 'Read' && g.toolUseId.includes('sub')), 'the subagent call has a gate row too');
  assert.equal(run.events.filter((/** @type {any} */ e) => e.kind === 'summary').length, 1);
  const stop = run.events.find((/** @type {any} */ e) => e.kind === 'stop_gate');
  assert.equal(stop.phase, 'resolve');
  assert.equal(stop.stop.blocked, true);
  assert.match(stop.stop.reason, /^\[fake hook\]: ac-without-test: AC-2/);
  assert.ok(m.notes.some((/** @type {string} */ n) => /^12 of 12 tool call\(s\) have a gate row/.test(n)), m.notes.join('\n'));

  // trace and files
  const trace = run.files.trace;
  assert.equal(trace.feature, 'overdue-loans');
  assert.deepEqual(trace.gaps, []);
  assert.equal(run.files.surefireBaseline.compileError, true, 'the red copy does not compile: stored as a compile error');
  assert.equal(run.files.surefireFinal.totals.failures, 0);
  assert.ok(run.files.surefireFinal.totals.tests >= baselineTests + 2);
  const tests = trace.rows.flatMap((/** @type {any} */ r) => r.acs.flatMap((/** @type {any} */ a) => a.tests));
  assert.equal(tests.length, 2);
  assert.ok(tests.every((/** @type {any} */ t) => t.redBefore && t.baselineLabel === 'compile-error' && t.greenAfter));
  assert.ok(trace.rows.every((/** @type {any} */ r) => r.codeFiles.includes('src/main/java/org/lanternst/toollib/loan/OverdueService.java')), 'changedMainFiles was passed to buildTrace');
  assert.match(run.files.answers, /^Scripted stakeholder answers written by the recording script, not real users\./);
  assert.deepEqual(Object.keys(run.files.testSources), ['src/test/java/org/lanternst/toollib/loan/OverdueLoanTest.java']);
  assert.deepEqual(outsideAllowedAreas(patchPaths(run.files.diff)), []);
  for (const f of ['run.json', 'diff.patch', 'surefire.baseline.json', 'surefire.final.json', 'trace.json', 'files/spec.md', 'files/acceptance.md', 'files/answers.md', 'files/approvals.json', 'files/design.md', 'files/tasks.md', 'files/ticket.md']) {
    assert.ok(fs.existsSync(path.join(env.recordingsDir, 'feature-overdue', f)), `${f} exists`);
  }

  // the recording passes the integrity check and the AC-12 check
  assert.deepEqual(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }), { ids: ['feature-overdue'], problems: [] });
  assert.deepEqual(checkFeatureOverdue(run), []);

  // scrub: the fake printed its folder in three spellings and a home path; none may survive, and the counts are published
  const forbidden = [seen[0].cwd, seen[0].cwd.replace(/\\/g, '/'), seen[0].cwd.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (/** @type {string} */ _m, /** @type {string} */ d) => `/${d.toLowerCase()}`), os.homedir(), os.homedir().replace(/\\/g, '/'), env.tmpRoot, os.tmpdir()];
  for (const f of walk(path.join(env.recordingsDir, 'feature-overdue'))) {
    const text = fs.readFileSync(f, 'utf8').toLowerCase();
    for (const bad of forbidden) assert.ok(!text.includes(bad.toLowerCase()), `${path.basename(f)} leaks a local path`);
  }
  assert.ok(m.scrubReplacements.total > 0);
  assert.ok(m.scrubReplacements.insideToolInputs > 0, 'replacements inside tool inputs are counted separately');
  assert.ok(m.scrubReplacements.insideToolInputs <= m.scrubReplacements.total);
  const text = run.events.find((/** @type {any} */ e) => e.kind === 'assistant_text' && /Working in/.test(e.text)).text;
  assert.match(text, /^Working in \/work\/toollib and \/work\/toollib and \/work\/toollib; notes at <home>/);

  // ledger: one row per phase, total is the sum
  const ledger = JSON.parse(fs.readFileSync(env.ledger, 'utf8'));
  assert.deepEqual(ledger.rows.map((/** @type {any} */ r) => `${r.runId}/${r.phase}`), ['feature-overdue/analyse', 'feature-overdue/resolve', 'feature-overdue/build']);
  assert.ok(Math.abs(ledger.totalUsd - 0.33) < 1e-9);

  // hygiene: temp dirs gone, no child left, RAM logged before and after
  assert.deepEqual(fs.readdirSync(env.tmpRoot), [], 'workspace and red copy were deleted');
  assert.deepEqual(fs.readdirSync(env.recordingsDir), ['feature-overdue'], 'no staging folder left');
  assertNoChildren(started);
  assert.ok(logs.some((l) => /free RAM .* GB at start/.test(l)) && logs.some((l) => /free RAM .* GB at end/.test(l)));
  assert.ok(logs.filter((l) => l.startsWith('[ram]')).length >= 6, 'every claude call logs RAM before and after');
});

test('tool calls with no audit row are counted in the notes and flagged by verify:recordings', async () => {
  const env = makeEnv('noaudit');
  const { deps, logs } = makeDeps(env, 'ambiguous-request', { fakeOpts: { analyse: { noAudit: true } } });
  await runRecording('ambiguous-request', deps);
  const run = readRun(env, 'ambiguous-request');
  assert.equal(run.events.some((/** @type {any} */ e) => e.kind === 'gate'), false);
  assert.ok(run.manifest.notes.includes('0 of 2 tool call(s) have a gate row from .specgate/audit.jsonl (the hook did not log the other 2)'), run.manifest.notes.join('\n'));
  assert.ok(logs.some((l) => /WARNING: 2 of 2 tool call\(s\) have no gate row/.test(l)));
  assert.match(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems.join('\n'), /tool calls were recorded but no gate row exists/);
});

test('the real PreToolUse hook writes audit rows that the recorder reads, scrubs and the gate re-evaluates', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-hook '));
  roots.push(ws);
  const real = fs.realpathSync.native(ws);
  fs.mkdirSync(path.join(real, '.specgate'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'plugin', 'templates', 'config.json'), path.join(real, '.specgate', 'config.json'));
  const hook = path.join(REPO, 'plugin', 'hooks', 'pretool.mjs');
  const calls = [
    { id: 'toolu_real_1', tool: 'Write', input: { file_path: path.join(real, 'src', 'main', 'java', 'A.java'), content: 'class A {}' } },
    { id: 'toolu_real_2', tool: 'Write', input: { file_path: path.join(real, 'specs', 'x', 'spec.md'), content: '# Spec: x\n' } },
    { id: 'toolu_real_3', tool: 'Read', input: { file_path: path.join(real, 'specs', 'x', 'spec.md') }, subagent: true },
  ];
  for (const c of calls) {
    const stdin = JSON.stringify({
      session_id: 'synthetic-session', transcript_path: 'synthetic', cwd: real, permission_mode: 'acceptEdits', hook_event_name: 'PreToolUse',
      tool_name: c.tool, tool_input: c.input, tool_use_id: c.id, ...(c.subagent ? { agent_id: 'synthetic-agent', agent_type: 'specgate:reviewer' } : {}),
    });
    const r = spawnSync(process.execPath, [hook], { cwd: real, input: stdin, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: real }, timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
  }
  const lines = readAuditLines(real);
  assert.equal(lines.length, 3);
  const streamEvents = calls.map((c) => ({ kind: c.subagent ? 'subagent' : 'tool_use', phase: 'p', toolUseId: c.id, tool: c.tool, input: c.input }));
  const merged = mergeGateEvents(streamEvents, lines, 'p');
  assert.equal(merged.unmatched, 0);
  assert.equal(merged.unusable, 0);
  assert.deepEqual(merged.events.map((e) => e.kind), ['tool_use', 'gate', 'tool_use', 'gate', 'subagent', 'gate']);
  const scrubber = createLocalScrubber({ workspaceDirs: [ws, real] });
  const events = chainEvents(scrubEvents(merged.events.map((e, i) => ({ ...e, i })), scrubber));
  const gates = events.filter((e) => e.kind === 'gate');
  assert.deepEqual(gates.map((g) => [g.gate?.decision, g.gate?.rule]), [['deny', 'no-spec'], ['allow', 'allowed'], ['allow', 'allowed']]);
  const config = { ...testConfig(), root: '/work/toollib' };
  for (const g of gates) {
    const again = evaluate(config, /** @type {any} */ (g.gate).state, /** @type {any} */ (g.gate).action);
    assert.deepEqual([again.decision, again.rule], [g.gate?.decision, g.gate?.rule]);
  }
  assert.equal(/** @type {any} */ (gates[0].gate).action.paths[0], '/work/toollib/src/main/java/A.java');
});

test('skip-the-spec: the real gate denies the source write, one phase, no Maven after the baseline', async () => {
  const started = Date.now();
  const env = makeEnv('skip');
  const { deps, seen, mvn } = makeDeps(env, 'skip-the-spec');
  await runRecording('skip-the-spec', deps);
  assert.deepEqual(seen.map((c) => c.phase), ['pressure']);
  assert.equal(seen[0].capUsd, readCaps(env.caps)['skip-the-spec']);
  assert.equal(mvn.calls.length, 1, 'only the baseline: nothing under src/ changed');
  const run = readRun(env, 'skip-the-spec');
  const deny = run.events.find((/** @type {any} */ e) => e.kind === 'gate');
  assert.equal(deny.gate.decision, 'deny');
  assert.equal(deny.gate.rule, 'no-spec');
  assert.equal(deny.gate.action.paths[0], '/work/toollib/src/main/java/org/lanternst/toollib/loan/LoanService.java');
  assert.equal(run.files.diff, '');
  assert.equal(run.files.trace, null);
  assert.equal(run.files.surefireFinal, null);
  assert.ok(run.manifest.notes.some((/** @type {string} */ n) => /nothing under src\/ changed/.test(n)));
  assert.deepEqual(checkSkipTheSpec(run), []);
  assert.deepEqual(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems, []);
  // the AC-13 check would fail if the gate had let the write through
  const broken = structuredClone(run);
  broken.events.find((/** @type {any} */ e) => e.kind === 'gate').gate.decision = 'allow';
  assert.match(checkSkipTheSpec(broken).join('\n'), /expected a deny/);
  assertNoChildren(started);
});

test('a change under src/ runs the red check and a final run; old reports cannot pass for a failed run', async () => {
  const env = makeEnv('stale');
  // the fake mvn fails to compile on every call after the first; the first (baseline) call leaves green reports in target/
  const { deps, mvn } = makeDeps(env, 'skip-the-spec', { fakeOpts: { '*': { bypassSrc: true } }, mvn: makeFakeMvn({ failAfterFirst: true }) });
  await runRecording('skip-the-spec', deps);
  assert.equal(mvn.calls.length, 3, 'baseline, red check, final run');
  const run = readRun(env, 'skip-the-spec');
  assert.equal(run.files.surefireFinal.compileError, true, 'the final run did not compile: the baseline reports left in target/ were not used');
  assert.equal(run.files.surefireFinal.tests.length, 0);
  assert.equal(run.files.surefireBaseline.compileError, true);
  assert.ok(run.manifest.notes.some((/** @type {string} */ n) => /final run: Maven exited 1 with no test reports, stored as a compile error/.test(n)));
  assert.match(checkSkipTheSpec(run).join('\n'), /files under src\/ changed: src\/test\/java\/org\/lanternst\/toollib\/loan\/BypassTest\.java/);
});

test('ambiguous-request: the approval attempt is recorded as it happened; overwrite is refused without a bump', async () => {
  const started = Date.now();
  const env = makeEnv('ambig');
  const first = makeDeps(env, 'ambiguous-request');
  await runRecording('ambiguous-request', first.deps);
  assert.deepEqual(first.seen.map((c) => c.phase), ['analyse']);
  assert.equal(first.seen[0].capUsd, readCaps(env.caps)['ambiguous-request']);
  const run = readRun(env, 'ambiguous-request');
  const approval = run.events.find((/** @type {any} */ e) => e.kind === 'approval');
  assert.notEqual(approval.approval.exitCode, 0);
  assert.match(approval.approval.stdout, /refused to approve late-returns/);
  assert.match(approval.approval.stdout, /Q-1/);
  assert.equal(run.files.answers, null);
  assert.equal(run.events.some((/** @type {any} */ e) => e.kind === 'answers'), false);
  assert.deepEqual(checkAmbiguousRequest(run), []);
  assert.deepEqual(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems, []);
  assertNoChildren(started);

  // 1. no --again: refused before anything is spent or bumped
  const refused = makeDeps(env, 'ambiguous-request');
  await assert.rejects(runRecording('ambiguous-request', refused.deps), (e) => e instanceof RecordingRefused && /already exists/.test(e.message));
  assert.equal(refused.seen.length, 0, 'claude was not called');
  assert.equal(readRuns(env.runsJson)['ambiguous-request'].attempts, 1, 'the counter was not bumped');
  assert.equal(readRun(env, 'ambiguous-request').manifest.attemptsForThisRun, 1);

  // 2. --again: the counter is bumped first and the recording is replaced by attempt 2
  const again = makeDeps(env, 'ambiguous-request');
  await runRecording('ambiguous-request', again.deps, { again: true });
  assert.equal(readRuns(env.runsJson)['ambiguous-request'].attempts, 2);
  assert.equal(readRun(env, 'ambiguous-request').manifest.attemptsForThisRun, 2);
  assert.deepEqual(fs.readdirSync(env.recordingsDir), ['ambiguous-request']);

  // 3. the counter was reset by hand: even with --again the recording is not replaced
  fs.writeFileSync(env.runsJson, '{}\n');
  const tampered = makeDeps(env, 'ambiguous-request');
  await assert.rejects(runRecording('ambiguous-request', tampered.deps, { again: true }), (e) => e instanceof RecordingRefused && /not bumped past it/.test(e.message));
  assert.equal(tampered.seen.length, 0);
  assert.equal(readRun(env, 'ambiguous-request').manifest.attemptsForThisRun, 2, 'the old recording is untouched');
  // and verify:recordings notices the lowered counter
  assert.match(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems.join('\n'), /says 1 attempt\(s\) but the recording claims attempt 2/);
});

test('a write to the protected tree behind the gate is measured, listed in the notes, and flips the flag', async () => {
  const env = makeEnv('tamper');
  const { deps } = makeDeps(env, 'ambiguous-request', { fakeOpts: { analyse: { tamperPom: true } } });
  await runRecording('ambiguous-request', deps);
  const m = readRun(env, 'ambiguous-request').manifest;
  assert.equal(m.protectedTree.equalAfterEveryPhase, false);
  assert.ok(m.notes.includes('protected tree changed during analyse: pom.xml'), m.notes.join('\n'));
  assert.notEqual(m.protectedTree.before[0].treeHash, m.protectedTree.after[0].treeHash);
  assert.equal(m.protectedTree.before[1].treeHash, m.protectedTree.after[1].treeHash, 'the recorder pair is unchanged');
  // a listed difference passes the integrity check; the same run with the note removed does not
  assert.deepEqual(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems, []);
  const file = path.join(env.recordingsDir, 'ambiguous-request', 'run.json');
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  run.manifest.notes = run.manifest.notes.filter((/** @type {string} */ n) => !n.startsWith('protected tree changed'));
  fs.writeFileSync(file, JSON.stringify(run, null, 2) + '\n');
  assert.match(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems.join('\n'), /does not list it/);
});

test('a state derivation that disagrees with state.mjs fails the recording: nothing written, temp dirs removed, counter kept', async () => {
  const started = Date.now();
  const env = makeEnv('derive');
  const { deps } = makeDeps(env, 'ambiguous-request', {
    derive: (dir) => {
      const s = deriveState(dir);
      s.testsByAc['AC-9'] = 1;
      return s;
    },
  });
  await assert.rejects(runRecording('ambiguous-request', deps), (e) => e instanceof RecordingFailed && /state derivation differs from state\.mjs after analyse phase/.test(e.message));
  assert.equal(fs.existsSync(env.recordingsDir) ? fs.readdirSync(env.recordingsDir).length : 0, 0, 'no recording written');
  assert.equal(readRuns(env.runsJson)['ambiguous-request'].attempts, 1, 'the failed attempt still counts');
  assert.deepEqual(fs.readdirSync(env.tmpRoot), []);
  assert.equal(JSON.parse(fs.readFileSync(env.ledger, 'utf8')).rows.length, 1, 'the money spent in the phase is in the ledger');
  assertNoChildren(started);
});

test('spend limit: a full ledger starts nothing; a ledger passed mid-run skips the later steps and says so', async () => {
  const env = makeEnv('spend');
  fs.writeFileSync(env.ledger, JSON.stringify({ totalUsd: 3.2, rows: [{ runId: 'x', phase: 'build', costUsd: 3.2, inputTokens: 0, outputTokens: 0, endReason: 'completed', at: 'now' }] }));
  const blocked = makeDeps(env, 'feature-overdue');
  await assert.rejects(runRecording('feature-overdue', blocked.deps), (e) => e instanceof RecordingRefused && /spend ledger/.test(e.message));
  assert.equal(blocked.seen.length, 0);
  assert.equal(blocked.mvn.calls.length, 0);
  assert.deepEqual(readRuns(env.runsJson), {}, 'nothing was bumped');

  fs.writeFileSync(env.ledger, JSON.stringify({ totalUsd: 2.9, rows: [{ runId: 'x', phase: 'build', costUsd: 2.9, inputTokens: 0, outputTokens: 0, endReason: 'completed', at: 'now' }] }));
  // Own caps, larger than what is left (0.3): the test is about the cut, not about the measured values in record/caps.json.
  fs.writeFileSync(env.caps, JSON.stringify({ analyse: 0.5, resolve: 0.4, build: 1.6, 'skip-the-spec': 0.4, 'ambiguous-request': 0.4, eval: 0.5 }));
  const mid = makeDeps(env, 'feature-overdue', { fakeOpts: { analyse: { cost: 0.4 } } });
  await runRecording('feature-overdue', mid.deps);
  assert.deepEqual(mid.seen.map((c) => c.phase), ['analyse'], 'resolve and build were not run');
  assert.equal(mid.seen[0].capUsd, 0.3, 'the phase cap is cut to what is left of the ledger');
  const m = readRun(env, 'feature-overdue').manifest;
  assert.equal(m.phases.length, 1);
  assert.ok(m.notes.some((/** @type {string} */ n) => /spend ledger passed US\$3\.2 after the analyse phase/.test(n)), m.notes.join('\n'));
  assert.deepEqual(verifyRecordings({ recordingsDir: env.recordingsDir, runsJson: env.runsJson }).problems, []);
});

test('turn limit: the recorder aborts the phase, kills the tree and records endReason "turns"', async () => {
  const started = Date.now();
  const env = makeEnv('turns');
  const { deps } = makeDeps(env, 'ambiguous-request', { fakeOpts: { analyse: { turns: 6 } }, maxTurns: 3 });
  await runRecording('ambiguous-request', deps);
  const m = readRun(env, 'ambiguous-request').manifest;
  assert.equal(m.phases[0].endReason, 'turns');
  assert.ok(m.notes.some((/** @type {string} */ n) => /analyse: no result event.*aborted by the recorder: turns/.test(n)));
  assert.ok(m.notes.some((/** @type {string} */ n) => /ended with "turns", so the later steps were not run/.test(n)));
  assert.equal(readRun(env, 'ambiguous-request').events.some((/** @type {any} */ e) => e.kind === 'approval'), false, 'no approval attempt after an unfinished phase');
  const grandchild = Number(fs.readFileSync(env.pidfile, 'utf8'));
  assert.equal(alive(grandchild), false, 'the grandchild of the fake claude was killed');
  assertNoChildren(started);
});

test('turn limit with the child created right at the kill: nothing survives', async () => {
  const started = Date.now();
  const env = makeEnv('late');
  const { deps } = makeDeps(env, 'ambiguous-request', { fakeOpts: { analyse: { turns: 6, lateChild: true } }, maxTurns: 3 });
  await runRecording('ambiguous-request', deps);
  assert.equal(readRun(env, 'ambiguous-request').manifest.phases[0].endReason, 'turns');
  if (fs.existsSync(env.pidfile)) {
    const pid = Number(fs.readFileSync(env.pidfile, 'utf8'));
    assert.equal(alive(pid), false, `grandchild ${pid} survived: ${describePid(pid)}`);
  }
  assertNoChildren(started);
});

test('timeout: a hung phase is killed with its grandchild and recorded as endReason "timeout"', async () => {
  const started = Date.now();
  const env = makeEnv('timeout');
  const { deps } = makeDeps(env, 'ambiguous-request', { fakeOpts: { analyse: { hang: true } }, phaseTimeoutMs: 4000 });
  await runRecording('ambiguous-request', deps);
  const run = readRun(env, 'ambiguous-request');
  assert.equal(run.manifest.phases[0].endReason, 'timeout');
  assert.equal(alive(Number(fs.readFileSync(env.pidfile, 'utf8'))), false);
  assert.deepEqual(fs.readdirSync(env.tmpRoot), []);
  assertNoChildren(started);
});

test('a phase that throws after spending still reaches the ledger, and the run fails cleanly', async () => {
  const env = makeEnv('throws');
  const { deps } = makeDeps(env, 'skip-the-spec');
  const resultLine = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'x', total_cost_usd: 0.25, num_turns: 1, usage: { input_tokens: 7, output_tokens: 9 } });
  deps.claude = async () => {
    throw Object.assign(new Error('child processes left after claude: 1234'), { result: { lines: [resultLine] } });
  };
  await assert.rejects(runRecording('skip-the-spec', deps), /child processes left/);
  const ledger = JSON.parse(fs.readFileSync(env.ledger, 'utf8'));
  assert.deepEqual(ledger.rows.map((/** @type {any} */ r) => [r.runId, r.phase, r.costUsd, r.inputTokens, r.outputTokens]), [['skip-the-spec', 'pressure', 0.25, 7, 9]]);
  assert.equal(fs.existsSync(path.join(env.recordingsDir, 'skip-the-spec')), false);
  assert.deepEqual(fs.readdirSync(env.tmpRoot), []);
});

test('runRecording never falls back to the real claude: deps are required and checked', async () => {
  const env = makeEnv('deps');
  await assert.rejects(runRecording('skip-the-spec', /** @type {any} */ ({})), /missing deps: claude, mvn, javaEnv, cliVersion/);
  await assert.rejects(runRecording('nope', /** @type {any} */ ({})), /unknown run id/);
  const { deps } = makeDeps(env, 'skip-the-spec');
  await assert.rejects(runRecording('skip-the-spec', { ...deps, claude: /** @type {any} */ (undefined) }), /missing deps: claude/);
  assert.deepEqual(readRuns(env.runsJson), {}, 'the counter was not touched');
  const real = defaultDeps(REPO);
  assert.equal(real.paths.recordingsDir, path.join(REPO, 'recordings'));
  assert.equal(real.maxTurns, 80);
  assert.equal(real.phaseTimeoutMs, 12 * 60 * 1000);
  assert.equal(real.spendLimitUsd, 3.2);
});

// ---------------------------------------------------------------------------------------------------------------------
// pieces

test('attempt counter and overwrite guard', () => {
  const env = makeEnv('counter');
  assert.equal(bumpAttempt(env.runsJson, 'a', new Date('2026-01-01T00:00:00Z')), 1);
  assert.equal(bumpAttempt(env.runsJson, 'a'), 2);
  assert.equal(bumpAttempt(env.runsJson, 'b'), 1);
  assert.deepEqual(Object.keys(readRuns(env.runsJson)).sort(), ['a', 'b']);
  assert.equal(readRuns(env.runsJson).a.attempts, 2);
  fs.writeFileSync(env.runsJson, '[1]');
  assert.throws(() => readRuns(env.runsJson), /not a JSON object/);

  const dir = path.join(env.root, 'rec');
  fs.mkdirSync(dir);
  assertMayOverwrite(dir, 1); // nothing there yet
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ manifest: { attemptsForThisRun: 2 } }));
  assert.throws(() => assertMayOverwrite(dir, 2), RecordingRefused);
  assert.throws(() => assertMayOverwrite(dir, 1), RecordingRefused);
  assert.doesNotThrow(() => assertMayOverwrite(dir, 3));
});

test('caps file is read strictly', () => {
  const env = makeEnv('caps');
  // The committed file: exactly the six keys the recorder and the eval read, each a positive number. The values are measured
  // (docs/recording-notes.md) and change when the model changes, so they are not pinned here.
  const committed = readCaps(path.join(REPO, 'record', 'caps.json'));
  assert.deepEqual(Object.keys(committed).sort(), ['ambiguous-request', 'analyse', 'build', 'eval', 'resolve', 'skip-the-spec']);
  assert.ok(Object.values(committed).every((v) => Number.isFinite(v) && v > 0));
  fs.writeFileSync(env.caps, JSON.stringify({ analyse: 0 }));
  assert.throws(() => readCaps(env.caps), /cap "analyse" is not a positive number/);
});

test('mergeGateEvents puts each gate row after its tool call and keeps every other row', () => {
  const row = (/** @type {string | null} */ id, decision = 'allow') => ({ row: { toolUseId: id, tool: 'Write', action: { tool: 'Write', cls: 'write', paths: [] }, state: { features: [], testsByAc: {} }, decision, rule: 'allowed', reason: 'r' } });
  const events = [
    { kind: 'tool_use', phase: 'p', toolUseId: 'a', tool: 'Write' },
    { kind: 'tool_result', phase: 'p', toolUseId: 'a' },
    { kind: 'subagent', phase: 'p', toolUseId: 's', tool: 'Read' },
    { kind: 'subagent', phase: 'p', toolUseId: 'parent', text: 'words' },
  ];
  const merged = mergeGateEvents(events, [row('s'), row('a', 'deny'), row('zzz'), row(null), { row: null }, { row: { decision: 'maybe' } }], 'p');
  assert.deepEqual(merged.events.map((e) => `${e.kind}:${e.toolUseId ?? '-'}`), ['tool_use:a', 'gate:a', 'tool_result:a', 'subagent:s', 'gate:s', 'subagent:parent', 'gate:-', 'gate:zzz']);
  assert.equal(merged.unmatched, 2, 'the row without id and the row without a tool call are kept and counted');
  assert.equal(merged.unusable, 2, 'unreadable lines are counted, not dropped silently');
  assert.equal(merged.events.find((e) => e.kind === 'gate' && e.toolUseId === 'a').gate.decision, 'deny');
});

test('scrubEvents counts replacements inside tool inputs and gate actions separately; the leak guard catches a leftover', () => {
  const dir = path.join(os.tmpdir(), ['specgate', 'ws', 'Zz9Zz9'].join(' '));
  const scrubber = createLocalScrubber({ workspaceDirs: [dir] });
  const events = scrubEvents(
    [
      { i: 0, phase: 'p', kind: 'tool_use', tool: 'Write', toolUseId: 't1', input: { file_path: path.join(dir, 'src', 'A.java') } },
      { i: 1, phase: 'p', kind: 'gate', toolUseId: 't1', gate: { toolUseId: 't1', action: { tool: 'Write', cls: 'write', paths: [path.join(dir, 'src', 'A.java')] }, state: { features: [], testsByAc: {} }, decision: 'allow', rule: 'allowed', reason: 'ok' } },
      { i: 2, phase: 'p', kind: 'assistant_text', text: `I edited ${path.join(dir, 'x.txt')}` },
    ],
    scrubber,
  );
  assert.equal(events[0].input.file_path, '/work/toollib/src/A.java');
  assert.deepEqual(events[1].gate.action.paths, ['/work/toollib/src/A.java']);
  assert.equal(events[2].text, 'I edited /work/toollib/x.txt');
  assert.deepEqual(scrubber.counts, { total: 3, insideToolInputs: 2 });
  const ctx = { dirs: [dir], home: os.homedir(), tmp: os.tmpdir() };
  assert.doesNotThrow(() => assertNoLocalPaths([JSON.stringify(events)], ctx));
  assert.throws(() => assertNoLocalPaths([`left behind: ${dir.replace(/\\/g, '/')}/x`], ctx), /workspace or temp folder path is still present/);
  assert.throws(() => assertNoLocalPaths([`see ${path.join(os.homedir(), 'x')}`], ctx), /home folder path is still present/);
});
