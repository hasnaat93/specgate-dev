// approval.mjs: normalisation, hash binding, canApprove. Fixtures are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normaliseForHash, approvalStatus, canApprove } from '../plugin/gate/approval.mjs';
import { lintFeature } from '../plugin/gate/spec.mjs';
import { sha256Hex } from '../plugin/gate/hash.mjs';

const spec = readFileSync(new URL('./fixtures/spec/overdue/spec.md', import.meta.url), 'utf8');
const acceptance = readFileSync(new URL('./fixtures/spec/overdue/acceptance.md', import.meta.url), 'utf8');
/** @param {string} t */
const h = (t) => sha256Hex(normaliseForHash(t));
/** @param {string} s @param {string} a */
const approvalFor = (s, a) => ({ specHash: h(s), acHash: h(a), by: 'test', mode: /** @type {const} */ ('scripted') });
/** @param {string} s @param {string} a @param {any} approval */
const status = (s, a, approval) => approvalStatus({ specHash: h(s), acHash: h(a), approval });

test('normalise: CRLF, trailing spaces and tabs, trailing blank lines, BOM, one final newline', () => {
  assert.equal(normaliseForHash('a  \r\nb\t\r\n\r\n\r\n'), 'a\nb\n');
  assert.equal(normaliseForHash('\uFEFFa\nb'), 'a\nb\n');
  assert.equal(normaliseForHash('a\n   \n\t\n'), 'a\n');
  assert.equal(normaliseForHash(''), '\n');
});

test('normalise keeps case, inner spacing, leading spaces and inner blank lines', () => {
  assert.equal(normaliseForHash('A  b\n\n  c\n'), 'A  b\n\n  c\n');
  assert.notEqual(h('a b\n'), h('a  b\n'));
  assert.notEqual(h('Abc\n'), h('abc\n'));
  assert.notEqual(h('a\n\nb\n'), h('a\nb\n'));
});

test('CRLF and trailing-space edits keep an approval clear', () => {
  const approval = approvalFor(spec, acceptance);
  /** @param {string} t */
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  /** @param {string} t */
  const padded = (t) => t.replace(/\n/g, '   \n') + '\n\n\n';
  assert.equal(status(spec, acceptance, approval), 'clear');
  assert.equal(status(crlf(spec), crlf(acceptance), approval), 'clear');
  assert.equal(status(padded(spec), padded(acceptance), approval), 'clear');
});

test('any content change to the spec makes the approval stale', () => {
  const approval = approvalFor(spec, acceptance);
  /** @type {((t: string) => string)[]} */
  const edits = [
    (t) => t.replace('cannot borrow', 'can borrow'),
    (t) => t.replace('R-1', 'R-9'),
    (t) => t + '- R-4 [functional] one more\n',
    (t) => t.replace('overdue loan', 'Overdue loan'),
    (t) => t.replace('A member', 'A  member'),
  ];
  for (const edit of edits) {
    const edited = edit(spec);
    assert.notEqual(edited, spec);
    assert.equal(status(edited, acceptance, approval), 'stale');
  }
});

test('any content change to the acceptance criteria makes the approval stale', () => {
  const approval = approvalFor(spec, acceptance);
  assert.equal(status(spec, acceptance.replace('is refused', 'is allowed'), approval), 'stale');
  assert.equal(status(spec, acceptance + '\n## AC-4 (covers R-1)\n- Given x\n- When y\n- Then z\n', approval), 'stale');
});

test('no approval is held; a hash-less or malformed approval is held, never clear', () => {
  assert.equal(status(spec, acceptance, null), 'held');
  assert.equal(approvalStatus({ specHash: h(spec), acHash: h(acceptance), approval: { specHash: '', acHash: '', by: 'x', mode: 'human' } }), 'held');
  assert.equal(approvalStatus({ specHash: h(spec), acHash: h(acceptance), approval: /** @type {any} */ ({ specHash: 5, acHash: null }) }), 'held');
  assert.equal(approvalStatus({ specHash: h(spec), acHash: h(acceptance), approval: /** @type {any} */ ('yes') }), 'held');
});

test('an approval never matches a missing file (empty current hash)', () => {
  const approval = approvalFor(spec, acceptance);
  assert.equal(approvalStatus({ specHash: '', acHash: h(acceptance), approval }), 'stale');
  assert.equal(approvalStatus({ specHash: h(spec), acHash: '', approval }), 'stale');
  assert.equal(approvalStatus({ specHash: '', acHash: '', approval: { specHash: '', acHash: '', by: 'x', mode: 'human' } }), 'held');
});

test('one hash matching is not enough', () => {
  const approval = approvalFor(spec, acceptance);
  assert.equal(approvalStatus({ specHash: h(spec), acHash: h('other\n'), approval }), 'stale');
  assert.equal(approvalStatus({ specHash: h('other\n'), acHash: h(acceptance), approval }), 'stale');
});

test('canApprove refuses lint errors and open questions, with reasons', () => {
  assert.deepEqual(canApprove(lintFeature(spec, acceptance)), { ok: true });
  const open = readFileSync(new URL('./fixtures/spec/open-questions/spec.md', import.meta.url), 'utf8');
  const openAc = readFileSync(new URL('./fixtures/spec/open-questions/acceptance.md', import.meta.url), 'utf8');
  const r = canApprove(lintFeature(open, openAc));
  assert.equal(r.ok, false);
  assert.deepEqual(r.reasons, ['open-question: Q-1 is still [OPEN]', 'open-question: Q-2 is still [OPEN]']);
  const bad = canApprove(lintFeature(spec, null));
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some((x) => x.startsWith('no-criteria')));
});

test('pure module: no node builtins', () => {
  assert.doesNotMatch(readFileSync(new URL('../plugin/gate/approval.mjs', import.meta.url), 'utf8'), /from\s+['"]node:/);
});
