// spec.mjs: parsing and lint. Fixtures are synthetic (test/fixtures/spec/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSpec, parseAcceptance, lintFeature, REQUIREMENT_KINDS } from '../plugin/gate/spec.mjs';
import { canApprove } from '../plugin/gate/approval.mjs';

/** @param {string} dir @param {string} file */
const fx = (dir, file) => readFileSync(new URL(`./fixtures/spec/${dir}/${file}`, import.meta.url), 'utf8');

const SPEC = `# Spec: T
## Requirements
- R-1 [functional] first
- R-2 [constraint] second
## Questions
None.
`;
const AC = `# Acceptance: T
## AC-1 (covers R-1)
- Given a
- When b
- Then c
## AC-2 (covers R-2)
- Given a
- When b
- Then c
`;
/** @param {import('../plugin/gate/types.js').LintResult} r */
const codes = (r) => r.errors.map((e) => e.code);

test('1 valid fixture parses and lints clean', () => {
  const spec = parseSpec(fx('overdue', 'spec.md'));
  assert.equal(spec.title, 'Overdue loans block borrowing');
  assert.equal(spec.ticket, 'T-1');
  assert.deepEqual(spec.requirements.map((r) => [r.id, r.kind]), [['R-1', 'functional'], ['R-2', 'functional'], ['R-3', 'constraint']]);
  assert.equal(spec.assumptions.length, 1);
  assert.equal(spec.questions.length, 2);
  const acc = parseAcceptance(fx('overdue', 'acceptance.md'));
  assert.equal(acc.title, 'Overdue loans block borrowing');
  assert.deepEqual(acc.criteria.map((c) => c.id), ['AC-1', 'AC-2', 'AC-3']);
  assert.deepEqual(lintFeature(fx('overdue', 'spec.md'), fx('overdue', 'acceptance.md')), { errors: [], openQuestions: [], warnings: [] });
});

test('2 And lines continue the previous keyword', () => {
  const acc = parseAcceptance(fx('overdue', 'acceptance.md'));
  const ac2 = acc.criteria[1];
  assert.deepEqual(ac2.then, ['the list has one row per overdue loan', 'each row names the member and the tool']);
  assert.equal(ac2.hasGwt, true);
});

test('3 question parsing keeps status, proposed and answer', () => {
  const spec = parseSpec(fx('open-questions', 'spec.md'));
  assert.equal(spec.questions[0].status, 'OPEN');
  assert.equal(spec.questions[0].proposed, 'fewer reminders');
  assert.match(spec.questions[0].text, /^What does "less painful" mean/);
  const resolved = parseSpec(fx('overdue', 'spec.md')).questions[0];
  assert.equal(resolved.status, 'RESOLVED');
  assert.equal(resolved.answer, 'No, only open days count.');
  assert.equal(resolved.proposed, undefined);
});

test('4 open questions are reported, not errors', () => {
  const lint = lintFeature(fx('open-questions', 'spec.md'), fx('open-questions', 'acceptance.md'));
  assert.deepEqual(lint.openQuestions, ['Q-1', 'Q-2']);
  assert.deepEqual(lint.errors, []);
});

test('5 lint code requirement-without-ac', () => {
  const lint = lintFeature(SPEC + '- R-3 [data] third\n', AC);
  assert.deepEqual(codes(lint), ['requirement-without-ac']);
  assert.equal(lint.errors[0].id, 'R-3');
});

test('6 lint code ac-unknown-requirement', () => {
  const lint = lintFeature(SPEC, AC + '## AC-3 (covers R-9)\n- Given a\n- When b\n- Then c\n');
  assert.deepEqual(codes(lint), ['ac-unknown-requirement']);
  assert.match(lint.errors[0].message, /AC-3 covers R-9/);
});

test('7 lint code ac-missing-gwt names what is missing', () => {
  const lint = lintFeature(SPEC, AC.replace('- Then c\n## AC-2', '## AC-2'));
  assert.deepEqual(codes(lint), ['ac-missing-gwt']);
  assert.match(lint.errors[0].message, /missing: Then/);
});

test('8 an AC with no steps at all is missing Given, When and Then', () => {
  const lint = lintFeature(SPEC, AC + '## AC-3 (covers R-1)\n');
  assert.match(lint.errors[0].message, /missing: Given, When, Then/);
});

test('9 lint code duplicate-id for requirement, question, assumption and AC', () => {
  const spec = `# Spec: T
- R-1 [functional] a
- R-1 [functional] b
- A-1 x
- A-1 y
- Q-1 [RESOLVED] q | answer: a
- Q-1 [RESOLVED] q | answer: a
`;
  const ac = AC.replace('## AC-2 (covers R-2)', '## AC-1 (covers R-1)');
  const dup = lintFeature(spec, ac).errors.filter((e) => e.code === 'duplicate-id').map((e) => e.id);
  assert.deepEqual(dup, ['R-1', 'A-1', 'Q-1', 'AC-1']);
});

test('10 R-1 and AC-1 and Q-1 are different id spaces, not duplicates', () => {
  const spec = '# Spec: T\n- R-1 [functional] a\n- A-1 x\n- Q-1 [RESOLVED] q | answer: a\n';
  const ac = '# Acceptance: T\n## AC-1 (covers R-1)\n- Given a\n- When b\n- Then c\n';
  assert.deepEqual(lintFeature(spec, ac).errors, []);
});

test('11 lint code no-requirements and no-criteria for empty documents', () => {
  const lint = lintFeature('# Spec: T\n\n## Requirements\n\nNone.\n', '# Acceptance: T\n');
  assert.deepEqual(codes(lint), ['no-requirements', 'no-criteria']);
});

test('12 missing files (null) are reported and never throw', () => {
  const lint = lintFeature(null, null);
  assert.deepEqual(codes(lint), ['no-requirements', 'no-criteria']);
  assert.match(lint.errors[0].message, /missing/);
  assert.deepEqual(codes(lintFeature(SPEC, null)).includes('no-criteria'), true);
});

test('13 malformed-line: requirement without a kind', () => {
  const lint = lintFeature(SPEC + '- R-3 third without a kind\n', AC);
  assert.ok(codes(lint).includes('malformed-line'));
  assert.match(lint.errors.find((e) => e.code === 'malformed-line')?.message ?? '', /spec\.md line \d+/);
});

test('14 malformed-line: unknown requirement kind, and every known kind is accepted', () => {
  assert.ok(codes(lintFeature(SPEC + '- R-3 [wish] third\n', AC)).includes('malformed-line'));
  for (const kind of REQUIREMENT_KINDS) {
    assert.deepEqual(codes(lintFeature(SPEC.replace('[constraint]', `[${kind}]`), AC)), []);
  }
});

test('15 malformed-line: question without OPEN or RESOLVED, assumption without text', () => {
  assert.ok(codes(lintFeature(SPEC + '- Q-1 what now?\n', AC)).includes('malformed-line'));
  assert.ok(codes(lintFeature(SPEC + '- Q-1 [MAYBE] what now?\n', AC)).includes('malformed-line'));
  assert.ok(codes(lintFeature(SPEC + '- A-1\n', AC)).includes('malformed-line'));
});

test('16 malformed-line: AC heading without covers, with a bad covers list, And before any keyword', () => {
  assert.ok(codes(lintFeature(SPEC, AC + '## AC-3\n- Given a\n- When b\n- Then c\n')).includes('malformed-line'));
  assert.ok(codes(lintFeature(SPEC, AC + '## AC-3 (covers everything)\n- Given a\n')).includes('malformed-line'));
  assert.ok(codes(lintFeature(SPEC, AC.replace('- Given a\n- When b', '- And x\n- Given a\n- When b'))).includes('malformed-line'));
});

test('17 CRLF input and a BOM parse the same as LF', () => {
  const lf = lintFeature(fx('overdue', 'spec.md'), fx('overdue', 'acceptance.md'));
  /** @param {string} t */
  const crlf = (t) => '\uFEFF' + t.replace(/\n/g, '\r\n');
  assert.deepEqual(lintFeature(crlf(fx('overdue', 'spec.md')), crlf(fx('overdue', 'acceptance.md'))), lf);
  assert.deepEqual(parseSpec(crlf(fx('overdue', 'spec.md'))).requirements, parseSpec(fx('overdue', 'spec.md')).requirements);
  assert.equal(parseSpec(crlf(fx('overdue', 'spec.md'))).title, 'Overdue loans block borrowing');
});

test('18 questions: status words are case-insensitive, a stray open question still counts', () => {
  const spec = SPEC + '- Q-1 [open] is it? | proposed: yes\n';
  assert.deepEqual(lintFeature(spec, AC).openQuestions, ['Q-1']);
});

test('19 question text may contain a pipe before the proposed part', () => {
  const q = parseSpec('- Q-1 [OPEN] a | b or c? | proposed: b\n').questions[0];
  assert.equal(q.proposed, 'b');
  assert.equal(q.text, 'a | b or c?');
});

test('20 requirements inside a code fence are ignored; an indented bullet is reported, not ignored', () => {
  const spec = '# Spec: T\n```\n- R-9 [functional] shown as an example\n```\n- R-1 [functional] real\n  - R-2 [functional] indented\n';
  const parsed = parseSpec(spec);
  assert.deepEqual(parsed.requirements.map((r) => r.id), ['R-1']);
  assert.deepEqual(parsed.malformed.map((m) => m.line), [6]);
});

test('21 a RESOLVED question with no answer, or an empty one, is an error: OPEN cannot be flipped silently', () => {
  for (const line of ['- Q-1 [RESOLVED] done?', '- Q-1 [RESOLVED] done? | answer:', '- Q-1 [RESOLVED] done? | proposed: yes']) {
    const lint = lintFeature(SPEC + line + '\n', AC);
    assert.deepEqual(codes(lint), ['malformed-line'], line);
    assert.match(lint.errors[0].message, /Q-1 is \[RESOLVED\] but has no "\| answer/);
    assert.deepEqual(lint.openQuestions, []);
  }
  assert.deepEqual(codes(lintFeature(SPEC + '- Q-1 [RESOLVED] done? | answer: yes\n', AC)), []);
});

test('22 an AC covering several requirements covers each', () => {
  const ac = '# Acceptance: T\n## AC-1 (covers R-1, R-2)\n- Given a\n- When b\n- Then c\n';
  assert.deepEqual(codes(lintFeature(SPEC, ac)), []);
  assert.deepEqual(parseAcceptance(ac).criteria[0].covers, ['R-1', 'R-2']);
});

test('23 pure module: no node builtins and no input mutation', () => {
  const src = readFileSync(new URL('../plugin/gate/spec.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /from\s+['"]node:/);
  const text = SPEC;
  parseSpec(text);
  assert.equal(text, SPEC);
});

const readRepo = (/** @type {string} */ p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('24 the shipped templates parse: no lint errors, one open question', () => {
  const lint = lintFeature(readRepo('plugin/templates/spec.md'), readRepo('plugin/templates/acceptance.md'));
  assert.deepEqual(lint.errors, []);
  assert.deepEqual(lint.openQuestions, ['Q-1']);
  const spec = parseSpec(readRepo('plugin/templates/spec.md'));
  assert.equal(spec.ticket, 'T-<n>');
  assert.equal(spec.requirements.length, 1);
  assert.equal(spec.assumptions.length, 1);
});

test('25 the worked example in the requirements-and-acceptance skill parses clean', () => {
  const skill = readRepo('plugin/skills/requirements-and-acceptance/SKILL.md');
  const blocks = [...skill.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]);
  const specBlock = blocks.find((b) => b.startsWith('# Spec:'));
  const acBlock = blocks.find((b) => b.startsWith('# Acceptance:'));
  assert.ok(specBlock && acBlock, 'the skill has a spec example and an acceptance example');
  const lint = lintFeature(specBlock, acBlock);
  assert.deepEqual(lint.errors, []);
  assert.deepEqual(lint.openQuestions, ['Q-1']);
  assert.equal(parseSpec(specBlock).requirements.length, 2);
  assert.equal(parseAcceptance(acBlock).criteria.length, 2);
});

test('26 a question, requirement or assumption in another bullet style is malformed, so an open question cannot hide', () => {
  const forms = ['* Q-1 [OPEN] which?', '+ Q-1 [OPEN] which?', '1. Q-1 [OPEN] which?', '  - Q-1 [OPEN] which?', '- **Q-1** [OPEN] which?', '* R-3 [functional] hidden', '* A-1 hidden'];
  for (const form of forms) {
    const r = lintFeature(`${SPEC.replace('None.', form)}`, AC);
    assert.ok(codes(r).includes('malformed-line'), `${form} should be reported`);
  }
});

test('27 an unclosed code fence is reported, not silently hiding what follows', () => {
  const r = lintFeature(SPEC.replace('## Questions', '```\n## Questions').replace('None.', '- Q-1 [OPEN] which?'), AC);
  assert.ok(r.errors.some((e) => e.code === 'malformed-line' && /never closed/.test(e.message)), JSON.stringify(r.errors));
  assert.ok(lintFeature(SPEC, AC.replace('## AC-1', '```\n## AC-1')).errors.some((e) => /never closed/.test(e.message)));
});

test('28 prose that mentions an id mid-line and a closed fence are not malformed', () => {
  const spec = SPEC.replace('None.', 'See R-1 and Q-9 for context.\n```\n* Q-5 [OPEN] inside a fence\n```');
  assert.deepEqual(lintFeature(spec, AC).errors, []);
});

test('29 an open question in any style is seen: an error, never a silent zero', () => {
  const forms = [
    '### Q-1 [OPEN] which currency?',
    '- q-2 [OPEN] which timezone?',
    '- r-2 [functional] hidden',
    'Q-1 [OPEN] which?',
    '**Q-1** [OPEN] which?',
    '| Q-1 | [OPEN] |',
    '> - Q-1 [OPEN] which?',
    '- Q1 [OPEN] which?',
    '-Q-1 [OPEN] which?',
    '- A-1 [OPEN] which?',
    '- A-2 a note [open] here',
    '- R-3 [functional] show [ OPEN ] items',
    'Anything at all [OPEN]',
    '<!-- - Q-1 [OPEN] which? -->',
  ];
  for (const form of forms) {
    const r = lintFeature(SPEC.replace('None.', form), AC);
    assert.ok(codes(r).includes('malformed-line'), `${form} should be reported`);
    assert.equal(canApprove(r).ok, false, `${form} must not be approvable`);
  }
});

test('30 an [OPEN] marker is reported once, and a well-formed question is still just an open question', () => {
  const r = lintFeature(SPEC.replace('None.', '- Q-1 [OPEN]'), AC);
  assert.equal(codes(r).filter((c) => c === 'malformed-line').length, 1);
  const ok = lintFeature(SPEC.replace('None.', '- Q-1 [OPEN] which? | proposed: yes'), AC);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.openQuestions, ['Q-1']);
});

test('31 words that only look like ids are prose, and an indented fence still hides its lines', () => {
  for (const prose of ['R2D2 is a robot.', 'AC-1 is covered below.', 'Ask Q about it later.']) {
    assert.deepEqual(lintFeature(SPEC.replace('None.', prose), AC).errors, [], prose);
  }
  const fenced = SPEC.replace('None.', '  ```\n  * Q-5 [OPEN] inside an indented fence\n  ```');
  assert.deepEqual(lintFeature(fenced, AC).errors, []);
});

test('an AC with Given and Then but no When is missing When, and one with When and Then but no Given is missing Given', () => {
  const noWhen = lintFeature(SPEC, AC.replace('- When b\n- Then c\n## AC-2', '- Then c\n## AC-2'));
  assert.deepEqual(codes(noWhen), ['ac-missing-gwt']);
  assert.match(noWhen.errors[0].message, /\(missing: When\)$/);
  const noGiven = lintFeature(SPEC, AC.replace('- Given a\n- When b\n- Then c\n## AC-2', '- When b\n- Then c\n## AC-2'));
  assert.match(noGiven.errors[0].message, /\(missing: Given\)$/);
});

test('prose that starts with R, A or Q and a number is reported as a malformed item, and the message says to reword it', () => {
  for (const line of ['- A4 paper is used for the printout.', '- Q3 numbers are due in March.', '1. A1 steak sauce']) {
    const lint = lintFeature(SPEC.replace('None.', line), AC);
    const err = lint.errors.find((e) => e.code === 'malformed-line');
    assert.ok(err, `${line}: expected a malformed-line error, got ${codes(lint)}`);
    assert.match(err.message, /reword it/);
  }
});
