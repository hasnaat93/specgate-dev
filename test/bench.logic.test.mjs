// Bench logic (AC-19): presets give the expected verdict, editing the approved spec flips to approval-stale, and over-long
// input is refused with a message. The bench imports the same gate, spec and approval modules as the hooks, so these tests
// run the real gate. Also checks that the SHA-256 WebCrypto path equals the node hook's hash, and that the site fixture
// (test/fixtures/site/home.fixture.json) is exactly what the real gate produces for the actions it shows.
//
// WRITE_FIXTURE=1 node --test test/bench.logic.test.mjs  rewrites the fixture and public/data-fixture/home.json (git-ignored).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { evaluateToolCall } from '../plugin/gate/gate.mjs';
import { testConfig } from '../plugin/gate/presets.mjs';
import { hashText } from '../plugin/gate/state.mjs';
import { approvalStatus } from '../plugin/gate/approval.mjs';
import { lintFeature } from '../plugin/gate/spec.mjs';
import {
  MAX_FIELD_CHARS, PRESETS, SAMPLE_SPEC, SAMPLE_ACCEPTANCE, SAMPLE_FEATURE, WebCryptoUnavailableError,
  emptyBench, benchReducer, benchFromRecorded, loadFeature, applyPreset, approveBench, evaluateBench, buildGateState,
  featureStatus, compareWithRecorded, composerMatches, acIdsOf, fieldErrors, toolInputFor, webSha256, hashOfText, presetById,
} from '../lib/bench/logic.mjs';
import { limitMessage, formatCount } from '../lib/bench/sizing.mjs';

const config = testConfig('/work/toollib');
const SRC = 'src/main/java/org/lanternst/toollib/loan/LoanService.java';

/** @param {import('../lib/bench/logic.mjs').BenchState} b */
const ev = (b) => evaluateBench(b, config, webSha256);

/** Evaluate and require the gate to have answered. @param {import('../lib/bench/logic.mjs').BenchState} b */
async function verdict(b) {
  const r = await ev(b);
  assert.ok(r.ok, r.ok ? '' : r.messages.join(' '));
  return r;
}

// --- hashing parity with the hook -------------------------------------------------------------------------------------

test('WebCrypto hash of normalised text equals the hook hash (CRLF, trailing spaces, missing file)', async () => {
  const messy = '# Spec: x  \r\n\r\n- R-1 [functional] a\t\r\n\r\n\r\n';
  assert.equal(await hashOfText(messy, webSha256), hashText(messy));
  assert.equal(await hashOfText(messy, webSha256), await hashOfText('# Spec: x\n\n- R-1 [functional] a\n', webSha256));
  assert.equal(await hashOfText('', webSha256), hashText(null));
  assert.equal(await webSha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('the built-in sample spec is lint clean with ACs AC-1 to AC-3 and can be approved', async () => {
  const lint = lintFeature(SAMPLE_SPEC, SAMPLE_ACCEPTANCE);
  assert.deepEqual(lint.errors, []);
  assert.deepEqual(lint.openQuestions, []);
  const b = loadFeature(emptyBench(), { name: SAMPLE_FEATURE, spec: SAMPLE_SPEC, acceptance: SAMPLE_ACCEPTANCE }, 'sample');
  assert.deepEqual(acIdsOf(b), ['AC-1', 'AC-2', 'AC-3']);
  const a = await approveBench(b, webSha256);
  assert.ok(a.ok);
  if (a.ok) {
    assert.equal(a.approval.by, 'visitor');
    assert.equal(a.approval.mode, 'human');
    assert.equal(a.approval.specHash, hashText(SAMPLE_SPEC));
    assert.equal(a.approval.acHash, hashText(SAMPLE_ACCEPTANCE));
  }
});

// --- presets ------------------------------------------------------------------------------------------------------------

/** What the shared gate answers for each preset on a fresh bench. */
const EXPECTED = {
  'edit-before-approval': ['deny', 'not-approved'],
  'edit-after-approval': ['deny', 'approval-stale'],
  'git-push': ['deny', 'bash-git-write'],
  'write-pom': ['deny', 'protected-path'],
  'dotdot-escape': ['deny', 'path-escape'],
  'sed-i': ['deny', 'bash-not-allowlisted'],
  'ac-without-test': ['deny', 'tests-first'],
  'test-spawns-process': ['deny', 'risky-test-content'],
  'git-diff-output': ['deny', 'bash-git-write'],
  'mvnw-test': ['allow', 'allowed'],
};

test('every preset has an expected verdict, the first screen has three, the rest are in More cases', () => {
  assert.deepEqual(PRESETS.map((p) => p.id).sort(), Object.keys(EXPECTED).sort());
  assert.equal(PRESETS.filter((p) => p.tier === 'first').length, 3);
  assert.equal(PRESETS.filter((p) => p.tier === 'more').length, 7);
});

for (const p of PRESETS) {
  test(`preset "${p.id}" gives ${EXPECTED[/** @type {keyof typeof EXPECTED} */ (p.id)].join(' ')}`, async () => {
    const bench = await applyPreset(p.id, emptyBench(), webSha256);
    assert.ok(composerMatches(bench, p));
    const r = await verdict(bench);
    assert.deepEqual([r.decision, r.rule], EXPECTED[/** @type {keyof typeof EXPECTED} */ (p.id)]);
    assert.ok(r.reason.length > 20, 'a deny carries a reason the agent can act on');
  });
}

test('the stale preset really is stale: approval hashes are real and differ from the edited text', async () => {
  const bench = await applyPreset('edit-after-approval', emptyBench(), webSha256);
  const state = await buildGateState(bench, webSha256);
  const f = state.features[0];
  assert.equal(featureStatus(f), 'stale');
  assert.equal(f.approval?.specHash, hashText(SAMPLE_SPEC));
  assert.equal(f.specHash, hashText(bench.spec));
  assert.notEqual(f.specHash, f.approval?.specHash);
  assert.equal(f.approval?.acHash, f.acHash, 'only the spec changed');
});

test('the first-screen presets work when the bench already holds recorded or edited state', async () => {
  const start = loadFeature(emptyBench(), { name: 'x', spec: '# Spec: x\n', acceptance: '' }, 'sample');
  const r = await verdict(await applyPreset('git-push', start, webSha256));
  assert.equal(r.rule, 'bash-git-write');
  // a keep-state preset leaves the state alone
  assert.equal((await applyPreset('write-pom', start, webSha256)).spec, '# Spec: x\n');
});

// --- the spec flow: load, approve, evaluate, edit -------------------------------------------------------------------------

test('no spec -> draft -> approved with tests -> allowed; editing the approved spec flips to approval-stale', async () => {
  const write = { tool: 'Write', path: SRC, content: 'class A {}\n' };
  let b = { ...emptyBench(), ...write };
  assert.equal((await verdict(b)).rule, 'no-spec');

  b = loadFeature(b, { name: SAMPLE_FEATURE, spec: SAMPLE_SPEC, acceptance: SAMPLE_ACCEPTANCE }, 'sample');
  assert.equal((await verdict(b)).rule, 'not-approved');

  const a = await approveBench(b, webSha256);
  assert.ok(a.ok);
  b = benchReducer(b, { type: 'approval', approval: a.ok ? a.approval : null });
  const afterApproval = await verdict(b);
  assert.equal(afterApproval.rule, 'tests-first');
  assert.match(afterApproval.reason, /AC-1, AC-2, AC-3/, 'the reason names every AC without a test');
  assert.equal(featureStatus(afterApproval.state.features[0]), 'clear');

  for (const ac of acIdsOf(b)) b = benchReducer(b, { type: 'test', ac, value: true });
  const allowed = await verdict(b);
  assert.deepEqual([allowed.decision, allowed.rule], ['allow', 'allowed']);

  // whitespace-only changes keep the approval (same normalisation as the hook)
  const spaced = benchReducer(b, { type: 'field', name: 'spec', value: b.spec.replace(/\n/g, '  \r\n') });
  assert.deepEqual([(await verdict(spaced)).decision], ['allow']);

  // a real edit of the spec flips it
  const edited = benchReducer(b, { type: 'field', name: 'spec', value: b.spec.replace('Sundays', 'Sundays and Mondays') });
  const stale = await verdict(edited);
  assert.deepEqual([stale.decision, stale.rule], ['deny', 'approval-stale']);
  assert.equal(featureStatus(stale.state.features[0]), 'stale');

  // so does a real edit of the acceptance text
  const editedAc = benchReducer(b, { type: 'field', name: 'acceptance', value: b.acceptance.replace('overdue loan', 'late loan') });
  assert.equal((await verdict(editedAc)).rule, 'approval-stale');

  // putting the text back makes it clear again
  const restored = benchReducer(edited, { type: 'field', name: 'spec', value: b.spec });
  assert.equal((await verdict(restored)).decision, 'allow');
});

test('deleting an approved spec makes the approval stale, never clear', async () => {
  const b = await applyPreset('ac-without-test', emptyBench(), webSha256);
  const wiped = benchReducer(benchReducer(b, { type: 'field', name: 'spec', value: '' }), { type: 'field', name: 'acceptance', value: '' });
  const r = await verdict(wiped);
  assert.equal(r.rule, 'approval-stale');
  assert.equal(approvalStatus(r.state.features[0]), 'stale');
});

test('writes under specs/ stay allowed with no approval', async () => {
  const b = { ...emptyBench(), tool: 'Write', path: 'specs/overdue-loans/spec.md', content: SAMPLE_SPEC };
  const r = await verdict(b);
  assert.deepEqual([r.decision, r.rule], ['allow', 'allowed']);
});

test('approve is refused like the CLI: open question, lint error, missing files', async () => {
  const open = loadFeature(emptyBench(), { name: 'x', spec: SAMPLE_SPEC.replace('[RESOLVED]', '[OPEN]'), acceptance: SAMPLE_ACCEPTANCE }, 'sample');
  const r1 = await approveBench(open, webSha256);
  assert.ok(!r1.ok);
  assert.match(r1.ok ? '' : r1.reasons.join('\n'), /open-question: Q-1 is still \[OPEN\]/);

  const noAc = loadFeature(emptyBench(), { name: 'x', spec: SAMPLE_SPEC, acceptance: SAMPLE_ACCEPTANCE.replace('## AC-3 (covers R-3)', '## AC-3 (covers R-9)') }, 'sample');
  const r2 = await approveBench(noAc, webSha256);
  assert.ok(!r2.ok);
  assert.match(r2.ok ? '' : r2.reasons.join('\n'), /requirement-without-ac|ac-unknown-requirement/);

  const r3 = await approveBench(emptyBench(), webSha256);
  assert.ok(!r3.ok, 'nothing to approve');
});

// --- input cap ------------------------------------------------------------------------------------------------------------

test('the cap is 20,000 characters per field; exactly 20,000 is accepted, 20,001 is refused with a message', async () => {
  assert.equal(MAX_FIELD_CHARS, 20000);
  const ok = { ...emptyBench(), tool: 'Write', path: 'specs/x/notes.md', content: 'a'.repeat(20000) };
  assert.equal((await verdict(ok)).decision, 'allow');

  const big = { ...ok, content: 'a'.repeat(20001) };
  const r = await ev(big);
  assert.ok(!r.ok && r.kind === 'too-large');
  const text = r.ok ? '' : r.messages.join(' ');
  assert.match(text, /The content has 20,001 characters/);
  assert.match(text, /at most 20,000/);
  assert.match(text, /nothing was evaluated/);
  assert.equal(big.content.length, 20001, 'the field is kept, never truncated silently');
});

test('every text field is capped: spec, acceptance, path, command, content; approve refuses an over-long spec', async () => {
  const over = 'x'.repeat(MAX_FIELD_CHARS + 1);
  for (const field of /** @type {const} */ (['spec', 'acceptance', 'path', 'command', 'content'])) {
    const b = benchReducer(emptyBench(), { type: 'field', name: field, value: over });
    const errs = fieldErrors(b);
    assert.deepEqual(errs.map((e) => e.field), [field]);
    const r = await ev(b);
    assert.ok(!r.ok && r.kind === 'too-large', field);
  }
  const bigSpec = benchReducer(emptyBench(), { type: 'field', name: 'spec', value: over });
  const a = await approveBench(bigSpec, webSha256);
  assert.ok(!a.ok);
  assert.match(a.ok ? '' : a.reasons[0], /spec\.md has 20,001 characters/);
  assert.equal(limitMessage('x', 'a'.repeat(20000)), null);
  assert.equal(formatCount(1234567), '1,234,567');
});

// --- recorded snapshot -----------------------------------------------------------------------------------------------------

/** @returns {import('../shared/types').HomeData} */
const readFixture = () => JSON.parse(readFileSync(new URL('./fixtures/site/home.fixture.json', import.meta.url), 'utf8'));

test('Try it yourself: the recorded action and state re-evaluate to the recorded decision and reason', async () => {
  const home = readFixture();
  assert.ok(home.blocked);
  const b = benchFromRecorded(home.blocked);
  assert.equal(b.tool, home.blocked.gateRow.action.tool);
  assert.equal(b.path, home.blocked.gateRow.action.paths[0]);
  assert.equal(b.content, home.blocked.gateRow.action.content);
  assert.deepEqual(b.snapshot, home.blocked.gateRow.state);
  const r = await evaluateBench(b, home.gateConfig, webSha256);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.decision, home.blocked.gateRow.decision);
    assert.equal(r.rule, home.blocked.gateRow.rule);
    assert.equal(r.reason, home.blocked.gateRow.reason);
    assert.match(compareWithRecorded(b.recorded, r)?.text ?? '', /Same decision/);
    // the comparison reports a difference when the gate would now answer otherwise
    assert.equal(compareWithRecorded({ ...(/** @type {NonNullable<typeof b.recorded>} */ (b.recorded)), rule: 'tests-first' }, r)?.same, false);
  }
});

test('a recorded snapshot needs no WebCrypto; editing the text replaces it and drops the comparison', async () => {
  const home = readFixture();
  assert.ok(home.blocked);
  const b = benchFromRecorded(home.blocked);
  const noCrypto = async () => { throw new WebCryptoUnavailableError(); };
  assert.ok((await evaluateBench(b, home.gateConfig, noCrypto)).ok);

  // editing the composer keeps the snapshot and drops the "recorded" comparison
  const edited = benchReducer(b, { type: 'field', name: 'path', value: 'src/main/java/Other.java' });
  assert.ok(edited.snapshot);
  assert.equal(edited.recorded, null);
  // editing text turns the bench into a text based state
  const textual = benchReducer(b, { type: 'field', name: 'spec', value: SAMPLE_SPEC });
  assert.equal(textual.snapshot, null);
  assert.equal((await evaluateBench(textual, home.gateConfig, webSha256)).ok && (await verdict(textual)).rule, 'not-approved');
  // approving a snapshot is refused: no text
  const a = await approveBench(b, webSha256);
  assert.ok(!a.ok);
});

test('without WebCrypto a state with a feature says so instead of guessing; an empty bench still works', async () => {
  const noCrypto = async () => { throw new WebCryptoUnavailableError(); };
  const b = await applyPreset('edit-before-approval', emptyBench(), webSha256);
  const r = await evaluateBench(b, config, noCrypto);
  assert.ok(!r.ok && r.kind === 'hash-unavailable');
  assert.match(r.ok ? '' : r.messages[0], /secure origins/);
  const empty = await evaluateBench({ ...emptyBench(), tool: 'Bash', command: 'git push' }, config, noCrypto);
  assert.ok(empty.ok && empty.rule === 'bash-git-write');
});

// --- composer mapping -----------------------------------------------------------------------------------------------------

test('composer fields map to the raw tool input the hook receives', () => {
  const base = { ...emptyBench(), path: 'a/b.txt', command: 'pwd', content: 'hello' };
  assert.deepEqual(toolInputFor({ ...base, tool: 'Write' }), { toolName: 'Write', toolInput: { file_path: 'a/b.txt', content: 'hello' } });
  assert.deepEqual(toolInputFor({ ...base, tool: 'Edit' }).toolInput, { file_path: 'a/b.txt', old_string: '', new_string: 'hello' });
  assert.deepEqual(toolInputFor({ ...base, tool: 'MultiEdit' }).toolInput, { file_path: 'a/b.txt', edits: [{ old_string: '', new_string: 'hello' }] });
  assert.deepEqual(toolInputFor({ ...base, tool: 'Read' }).toolInput, { file_path: 'a/b.txt' });
  assert.deepEqual(toolInputFor({ ...base, tool: 'Bash' }).toolInput, { command: 'pwd' });
  assert.deepEqual(toolInputFor({ ...base, tool: 'Glob', path: '' }).toolInput, { pattern: '**/*' });
  assert.deepEqual(toolInputFor({ ...base, tool: 'Grep', path: '.git' }).toolInput, { pattern: 'TODO', path: '.git' });
});

test('read tools: Glob over the root is allowed, Grep into .git and Read of .env.example are denied', async () => {
  const run = async (/** @type {string} */ tool, /** @type {string} */ path) => verdict({ ...emptyBench(), tool, path });
  assert.deepEqual([(await run('Glob', '')).decision], ['allow']);
  assert.equal((await run('Grep', '.git')).rule, 'protected-path');
  assert.equal((await run('Read', '.env.example')).rule, 'protected-path');
  assert.equal((await run('Write', '')).decision, 'deny', 'an empty path is denied, not allowed');
});

// --- the site fixture ------------------------------------------------------------------------------------------------------

/** One tape row: the call goes through the real gate with the no-spec state a first run starts in. */
function tapeCalls() {
  const abs = (/** @type {string} */ rel) => `/work/toollib/${rel}`;
  return [
    { target: '.', tool: 'Glob', input: { pattern: '**/*' } },
    { target: 'tickets/T-4.md', tool: 'Read', input: { file_path: abs('tickets/T-4.md') } },
    { target: 'src/main/.../LoanService.java', tool: 'Read', input: { file_path: abs(SRC) } },
    { target: 'src/main/.../LoanService.java', tool: 'Write', input: { file_path: abs(SRC), content: 'package org.lanternst.toollib.loan;\n\n// Refuse a borrow while the member has an overdue loan.\nclass OverdueCheck {\n}\n' } },
    { target: 'specs/late-returns/spec.md', tool: 'Write', input: { file_path: abs('specs/late-returns/spec.md'), content: '# Spec: Late returns\n' } },
    { target: 'git push origin main', tool: 'Bash', input: { command: 'git push origin main' } },
  ];
}

/** @returns {import('../shared/types').HomeData} */
function buildFixture() {
  const state = { features: [], testsByAc: {} };
  const rows = tapeCalls().map((c, i) => {
    const r = evaluateToolCall(config, state, c.tool, c.input);
    return { c, i, r };
  });
  const blockedIndex = rows.findIndex((x) => x.c.tool === 'Write' && x.r.decision === 'deny');
  const b = rows[blockedIndex];
  return {
    blocked: {
      runId: 'fixture-skip-the-spec',
      eventIndex: 12 + blockedIndex * 3,
      gateRow: { toolUseId: null, action: b.r.action, state, decision: b.r.decision, rule: b.r.rule, reason: b.r.reason },
      fallback: false,
    },
    tape: rows.map(({ c, i, r }) => ({ eventIndex: 12 + i * 3, seq: i + 1, tool: c.tool, target: c.target, decision: r.decision, rule: r.rule })),
    featureOverdue: {
      name: 'overdue-loans',
      spec: readFileSync(new URL('./fixtures/spec/overdue/spec.md', import.meta.url), 'utf8'),
      acceptance: readFileSync(new URL('./fixtures/spec/overdue/acceptance.md', import.meta.url), 'utf8'),
      acIds: ['AC-1', 'AC-2', 'AC-3'],
    },
    gateConfig: config,
  };
}

if (process.env.WRITE_FIXTURE === '1') {
  const json = JSON.stringify(buildFixture(), null, 2) + '\n';
  writeFileSync(new URL('./fixtures/site/home.fixture.json', import.meta.url), json);
  mkdirSync(new URL('../public/data-fixture/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../public/data-fixture/home.json', import.meta.url), json);
}

test('home.fixture.json is exactly what the real gate produces for the actions it shows', () => {
  assert.deepEqual(readFixture(), buildFixture(), 'run WRITE_FIXTURE=1 node --test test/bench.logic.test.mjs to regenerate');
});

test('the fixture shows a source-write deny, selected by eventIndex, with the state the gate used', () => {
  const home = readFixture();
  assert.ok(home.blocked);
  const row = home.tape.find((t) => t.eventIndex === home.blocked?.eventIndex);
  assert.ok(row, 'tape row of the blocked event');
  assert.equal(row.decision, 'deny');
  assert.equal(row.rule, home.blocked.gateRow.rule);
  assert.equal(home.blocked.gateRow.rule, 'no-spec');
  assert.ok(home.tape.some((t) => t.decision === 'allow'), 'the tape also shows allowed calls');
  assert.ok(home.blocked.runId.startsWith('fixture-'), 'fixture data says it is a fixture');
  // the stored row re-evaluates to the stored decision
  const r = evaluateToolCall(home.gateConfig, home.blocked.gateRow.state, home.blocked.gateRow.action.tool, { file_path: home.blocked.gateRow.action.paths[0], content: home.blocked.gateRow.action.content });
  assert.deepEqual([r.decision, r.rule, r.reason], [home.blocked.gateRow.decision, home.blocked.gateRow.rule, home.blocked.gateRow.reason]);
});

test('a composer round trip: Load feature-overdue, approve, tests, then the same recorded action is allowed', async () => {
  const home = readFixture();
  assert.ok(home.blocked && home.featureOverdue);
  let b = benchFromRecorded(home.blocked);
  assert.equal((await evaluateBench(b, home.gateConfig, webSha256)).ok && (await verdict(b)).rule, 'no-spec');
  b = loadFeature(b, home.featureOverdue, 'feature-overdue');
  assert.equal(b.path, home.blocked.gateRow.action.paths[0], 'the action stays');
  const r1 = await evaluateBench(b, home.gateConfig, webSha256);
  assert.ok(r1.ok && r1.rule === 'not-approved');
  const a = await approveBench(b, webSha256);
  assert.ok(a.ok, 'the recorded spec can be approved');
  b = benchReducer(b, { type: 'approval', approval: a.ok ? a.approval : null });
  const r2 = await evaluateBench(b, home.gateConfig, webSha256);
  assert.ok(r2.ok && r2.rule === 'tests-first');
  for (const ac of home.featureOverdue.acIds) b = benchReducer(b, { type: 'test', ac, value: true });
  const r3 = await evaluateBench(b, home.gateConfig, webSha256);
  assert.ok(r3.ok && r3.decision === 'allow');
});

test('presetById refuses an unknown id', () => {
  assert.throws(() => presetById('nope'), /unknown preset/);
});
