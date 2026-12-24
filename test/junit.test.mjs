// record/junit.mjs: surefire XML -> totals and per-test rows. Fixtures in test/fixtures/surefire-xml are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSurefire, attachTags, readSurefireDir, compileErrorResult } from '../record/junit.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'surefire-xml');
/** @param {string} name */
const xml = (name) => fs.readFileSync(path.join(dir, name), 'utf8');

test('one suite: statuses, totals, time in ms, and the properties block is never stored', () => {
  const r = parseSurefire([xml('TEST-org.example.LoanServiceTest.xml')]);
  assert.deepEqual(r.totals, { tests: 5, failures: 1, errors: 1, skipped: 1 });
  assert.equal(r.compileError, undefined);
  const byMethod = Object.fromEntries(r.tests.map((t) => [t.method, t]));
  assert.deepEqual(Object.keys(byMethod).sort(), ['borrowLimit', 'dueDateIsComputed', 'explodes', 'notYet', 'returnTwice']);
  assert.equal(byMethod.borrowLimit.status, 'passed');
  assert.equal(byMethod.returnTwice.status, 'failed');
  assert.equal(byMethod.explodes.status, 'error');
  assert.equal(byMethod.notYet.status, 'skipped');
  assert.equal(byMethod.dueDateIsComputed.ms, 300);
  assert.equal(byMethod.borrowLimit.class, 'org.example.LoanServiceTest');
  assert.deepEqual(byMethod.borrowLimit.tags, []);
  const stored = JSON.stringify(r);
  assert.ok(!stored.includes('PROPERTIES-MARKER'), 'properties value leaked');
  assert.ok(!stored.includes('synthetic.marker'), 'properties name leaked');
  assert.ok(!stored.includes('hidden'));
  // text inside CDATA and system-out is not read as test cases
  assert.ok(!stored.includes('inside-cdata'));
  assert.ok(!stored.includes('in-system-out'));
  // failure messages and stack traces are not stored either
  assert.ok(!stored.includes('AssertionFailedError'));
  assert.ok(!stored.includes('boom'));
});

test('several files: merged, sorted by class then method, entities decoded, nested class name kept', () => {
  const r = parseSurefire([
    xml('TEST-org.example.MemberControllerTest.xml'),
    xml('TEST-org.example.LoanServiceTest.xml'),
    xml('TEST-empty-suite.xml'),
  ]);
  assert.equal(r.totals.tests, 10);
  assert.deepEqual(r.totals, { tests: 10, failures: 1, errors: 1, skipped: 1 });
  const keys = r.tests.map((t) => `${t.class}#${t.method}`);
  assert.deepEqual(keys, [...keys].sort((a, b) => {
    const [ca, ma] = a.split('#');
    const [cb, mb] = b.split('#');
    return ca === cb ? ma.localeCompare(mb) : ca.localeCompare(cb);
  }));
  assert.ok(keys.includes('org.example.MemberControllerTest#[1] name=<none>'));
  assert.ok(keys.includes('org.example.MemberControllerTest$Nested#rejectsBlankName'));
  assert.equal(r.tests.find((t) => t.method === 'rejectsBlankName')?.ms, 51);
});

test('no input and an empty suite give zero totals and are not a compile error', () => {
  assert.deepEqual(parseSurefire([]), { tests: [], totals: { tests: 0, failures: 0, errors: 0, skipped: 0 } });
  assert.deepEqual(parseSurefire([xml('TEST-empty-suite.xml')]).totals, { tests: 0, failures: 0, errors: 0, skipped: 0 });
});

test('a compile error result is labelled and empty', () => {
  const r = compileErrorResult();
  assert.equal(r.compileError, true);
  assert.deepEqual(r.tests, []);
  assert.deepEqual(r.totals, { tests: 0, failures: 0, errors: 0, skipped: 0 });
});

test('attachTags matches on class simple name and method, also for nested classes and "()" forms', () => {
  const r = parseSurefire([xml('TEST-org.example.LoanServiceTest.xml'), xml('TEST-org.example.MemberControllerTest.xml')]);
  const out = attachTags(r, [
    { class: 'LoanServiceTest', method: 'borrowLimit', tags: ['AC-1'] },
    { class: 'LoanServiceTest', method: 'returnTwice()', tags: ['AC-2', 'AC-3'] },
    { class: 'Nested', method: 'rejectsBlankName', tags: ['AC-9'] },
    { class: 'OtherTest', method: 'createsMember', tags: ['AC-7'] },
    { class: 'MemberControllerTest', method: 'pagesThrough', tags: ['AC-5'] },
  ]);
  assert.equal(out, r);
  const tags = (/** @type {string} */ m) => r.tests.find((t) => t.method === m)?.tags;
  assert.deepEqual(tags('borrowLimit'), ['AC-1']);
  assert.deepEqual(tags('returnTwice'), ['AC-2', 'AC-3']);
  assert.deepEqual(tags('rejectsBlankName'), ['AC-9']);
  // each invocation of a parameterized test row gets the tags of the method
  assert.deepEqual(r.tests.filter((t) => t.method === 'pagesThrough').map((t) => t.tags), [['AC-5'], ['AC-5']]);
  // a different class with the same method name does not match; untagged tests stay empty
  assert.deepEqual(tags('createsMember'), []);
  assert.deepEqual(tags('explodes'), []);
  // tags are copies, so later edits of the input do not change the result
  const source = [{ class: 'LoanServiceTest', method: 'borrowLimit', tags: ['AC-1'] }];
  attachTags(r, source);
  source[0].tags.push('AC-99');
  assert.deepEqual(tags('borrowLimit'), ['AC-1']);
});

test('readSurefireDir reads TEST-*.xml from a workspace or from the reports folder', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'junit-dir-'));
  try {
    const reports = path.join(tmp, 'target', 'surefire-reports');
    fs.mkdirSync(reports, { recursive: true });
    fs.copyFileSync(path.join(dir, 'TEST-org.example.LoanServiceTest.xml'), path.join(reports, 'TEST-org.example.LoanServiceTest.xml'));
    fs.writeFileSync(path.join(reports, 'org.example.LoanServiceTest.txt'), 'not xml, ignored');
    const viaWorkspace = readSurefireDir(tmp);
    const viaReports = readSurefireDir(reports);
    assert.equal(viaWorkspace.totals.tests, 5);
    assert.deepEqual(viaReports, viaWorkspace);
    // a folder with no reports gives zero totals (the caller decides if that means a compile error)
    assert.equal(readSurefireDir(path.join(tmp, 'missing')).totals.tests, 0);
    assert.equal(readSurefireDir(tmp).compileError, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
