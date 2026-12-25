// trace.mjs: Java tag scan, trace matrix, Stop check. Fixtures are synthetic (test/fixtures/spec, test/fixtures/surefire).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanTestTags, buildTrace, stopCheck } from '../plugin/gate/trace.mjs';

/** @param {string} p */
const read = (p) => readFileSync(new URL(`./fixtures/${p}`, import.meta.url), 'utf8');
/** @param {string} p */
const json = (p) => JSON.parse(read(p));
const specText = read('spec/overdue/spec.md');
const acceptanceText = read('spec/overdue/acceptance.md');
const javaSource = { path: 'src/test/java/org/lanternst/toollib/loan/LoanOverdueTest.java', text: read('spec/java/LoanOverdueTest.java') };
const base = { feature: 'feature-overdue', specText, acceptanceText, testSources: [javaSource], changedMainFiles: [] };

test('scan: class-level and method-level tags, nested classes inherit', () => {
  const tests = scanTestTags([javaSource]);
  const by = Object.fromEntries(tests.map((t) => [`${t.class}#${t.method}`, t]));
  assert.deepEqual(by['LoanOverdueTest#borrowIsRefusedWhenOverdue'].tags, ['AC-1']);
  assert.deepEqual(by['LoanOverdueTest#untaggedHelperTest'].tags, []);
  // class-level @Tag on the @Nested class applies to both of its methods
  assert.deepEqual(by['LoanOverdueTest$WhenReturned#blockIsLiftedAtOnce'].tags, ['AC-1']);
  // plus the method-level @Tags({...}) container
  assert.deepEqual(by['LoanOverdueTest$WhenReturned#listAndCalendarTogether'].tags.sort(), ['AC-1', 'AC-2', 'AC-3']);
  assert.equal(tests.length, 6);
  assert.equal(tests[0].package, 'org.lanternst.toollib.loan');
});

test('scan: a fake @Test inside a string literal is not a test', () => {
  const names = scanTestTags([javaSource]).map((t) => t.method);
  assert.ok(!names.includes('notATest'));
});

test('scan: ParameterizedTest and RepeatedTest are tests; other methods and annotations are not', () => {
  const text = `
    @Tag("AC-7")
    class A {
      @BeforeEach void setUp() { }
      @RepeatedTest(3) void again() { assertTrue(true); }
      @ParameterizedTest @ValueSource(ints = {1, 2}) void many(int i) { assertTrue(i > 0); }
      void helper() { }
      @Test @Disabled("later") void skippedOne() { fail("x"); }
    }`;
  const found = scanTestTags([{ path: 'A.java', text }]);
  assert.deepEqual(found.map((t) => t.method), ['again', 'many', 'skippedOne']);
  assert.ok(found.every((t) => t.tags.join() === 'AC-7'));
});

test('scan: fully qualified annotation names and multi-line annotations', () => {
  const text = `class B {
    @org.junit.jupiter.api.Test
    @org.junit.jupiter.api.Tag(
        "AC-4")
    void q() throws java.io.IOException {
      org.junit.jupiter.api.Assertions.assertTrue(true);
    }
  }`;
  const [t] = scanTestTags([{ path: 'B.java', text }]);
  assert.equal(t.method, 'q');
  assert.deepEqual(t.tags, ['AC-4']);
  assert.equal(t.noAssertion, false);
});

test('scan: no-assertion heuristic ignores comments and strings, accepts assert, verify, andExpect, fail(', () => {
  const by = Object.fromEntries(scanTestTags([javaSource]).map((t) => [t.method, t.noAssertion]));
  assert.equal(by.overdueListHasOneRowPerLoan, true); // only comments mention assert and verify
  assert.equal(by.borrowIsRefusedWhenOverdue, false); // assertThrows
  assert.equal(by.blockIsLiftedAtOnce, false); // fail(
  assert.equal(by.listAndCalendarTogether, false); // verify
  const mvc = scanTestTags([{ path: 'M.java', text: 'class M { @Test void x() { mvc.perform(get("/a")).andExpect(status().isOk()); } @Test void y() { String s = "assert"; } }' }]);
  assert.deepEqual(mvc.map((t) => t.noAssertion), [false, true]);
});

test('scan: empty and garbage input never throw', () => {
  assert.deepEqual(scanTestTags([{ path: 'x', text: '' }]), []);
  assert.doesNotThrow(() => scanTestTags([{ path: 'x', text: 'class { @Test void ( { ' }, { path: 'y', text: '@' }, { path: 'z', text: '"unterminated' }]));
});

test('trace: compile-error baseline counts as red and is labelled; final green', () => {
  const m = buildTrace({ ...base, baseline: json('surefire/baseline-compile-error.json'), final: json('surefire/final-green.json') });
  assert.equal(m.statement, 'tests exist and passed, not that behaviour is verified');
  assert.deepEqual(m.rows.map((r) => r.req), ['R-1', 'R-2', 'R-3']);
  const ac1 = m.rows[0].acs[0];
  assert.equal(ac1.ac, 'AC-1');
  assert.ok(ac1.tests.length >= 2);
  for (const t of ac1.tests) {
    assert.equal(t.redBefore, true);
    assert.equal(t.baselineLabel, 'compile-error');
    assert.equal(t.greenAfter, true);
  }
});

test('trace: red baseline and green final; a test that already passed before is flagged', () => {
  const m = buildTrace({ ...base, baseline: json('surefire/baseline-red.json'), final: json('surefire/final-green.json') });
  const ac1 = m.rows[0].acs[0].tests.find((t) => t.method === 'borrowIsRefusedWhenOverdue');
  assert.ok(ac1);
  assert.deepEqual([ac1.redBefore, ac1.baselineLabel, ac1.greenAfter], [true, 'red', true]);
  const ac3 = m.rows[2].acs[0].tests.find((t) => t.method === 'sundayDoesNotCount');
  assert.ok(ac3);
  assert.deepEqual([ac3.redBefore, ac3.baselineLabel, ac3.greenAfter], [false, 'green', true]);
  const notRed = m.gaps.filter((g) => g.kind === 'test-not-red-before');
  assert.deepEqual(notRed.map((g) => g.id), ['LoanOverdueTest#sundayDoesNotCount']);
});

test('trace: a parameterised test is red if any run failed, green only if all passed', () => {
  const m = buildTrace({ ...base, baseline: json('surefire/baseline-red.json'), final: json('surefire/final-one-red.json') });
  const t = m.rows[2].acs[0].tests.find((x) => x.method === 'sundayDoesNotCount');
  assert.ok(t);
  assert.equal(t.greenAfter, false);
  assert.ok(m.gaps.some((g) => g.kind === 'test-red-after' && g.id === 'LoanOverdueTest#sundayDoesNotCount'));
});

test('trace: no results at all gives not-run labels and test-red-after gaps, never a green claim', () => {
  const m = buildTrace({ ...base, baseline: null, final: null });
  const t = m.rows[0].acs[0].tests[0];
  assert.deepEqual([t.redBefore, t.baselineLabel, t.greenAfter], [false, 'not-run', false]);
  assert.ok(m.gaps.some((g) => g.kind === 'test-red-after' && /no final test result/.test(g.message)));
  assert.ok(!m.gaps.some((g) => g.kind === 'test-not-red-before'));
});

test('trace: no-assertion gap names the test', () => {
  const m = buildTrace({ ...base, baseline: json('surefire/baseline-red.json'), final: json('surefire/final-green.json') });
  assert.deepEqual(m.gaps.filter((g) => g.kind === 'no-assertion').map((g) => g.id), ['LoanOverdueTest#overdueListHasOneRowPerLoan']);
});

test('trace: gaps for requirement without AC, AC without test, unknown requirement, unknown tag', () => {
  const spec = specText + '- R-4 [data] A fourth requirement nobody covers.\n';
  const ac = acceptanceText + '\n## AC-4 (covers R-3)\n- Given a\n- When b\n- Then c\n\n## AC-5 (covers R-8)\n- Given a\n- When b\n- Then c\n';
  const src = { path: 'T.java', text: 'class T { @Test @Tag("AC-1") void a() { assertTrue(true); } @Test @Tag("AC-9") void b() { assertTrue(true); } }' };
  const m = buildTrace({ feature: 'f', specText: spec, acceptanceText: ac, testSources: [src], baseline: null, final: null });
  /** @param {string} kind @param {string} id */
  const has = (kind, id) => m.gaps.some((g) => g.kind === kind && g.id === id);
  assert.ok(has('requirement-without-ac', 'R-4'));
  assert.ok(has('ac-without-test', 'AC-2'));
  assert.ok(has('ac-without-test', 'AC-4'));
  assert.ok(has('ac-unknown-requirement', 'AC-5'));
  assert.ok(has('tag-unknown-ac', 'AC-9'));
  assert.ok(!has('ac-without-test', 'AC-1'));
  assert.equal(m.rows.find((r) => r.req === 'R-4')?.acs.length, 0);
});

test('trace: codeFiles is a heuristic over feature-name words, and lists all changed files when there is no word', () => {
  const files = [
    { path: 'src/main/java/x/LoanService.java', text: 'boolean overdue() { }' },
    { path: 'src/main/java/x/Member.java', text: 'record Member() {}' },
  ];
  const m = buildTrace({ ...base, changedMainFiles: files, baseline: null, final: null });
  assert.deepEqual(m.rows[0].codeFiles, ['src/main/java/x/LoanService.java']);
  const all = buildTrace({ ...base, feature: 'a-b', changedMainFiles: files, baseline: null, final: null });
  assert.equal(all.rows[0].codeFiles.length, 2);
});

test('trace: a test tagged with two ACs appears under both', () => {
  const m = buildTrace({ ...base, baseline: null, final: json('surefire/final-green.json') });
  /** @param {string} ac */
  const both = (ac) => (m.rows.flatMap((r) => r.acs).find((a) => a.ac === ac)?.tests ?? []).map((t) => t.method);
  assert.ok(both('AC-2').includes('listAndCalendarTogether'));
  assert.ok(both('AC-3').includes('listAndCalendarTogether'));
});

test('stop: before approval, a missing spec or acceptance blocks', () => {
  const r = stopCheck({ approved: false, specText: null, acceptanceText: null, testsByAc: {} });
  assert.equal(r.ok, false);
  assert.deepEqual(r.gaps, ['spec.md is missing', 'acceptance.md is missing']);
});

test('stop: before approval, structural lint errors block, open questions are allowed and noted', () => {
  const bad = stopCheck({ approved: false, specText, acceptanceText: acceptanceText.replace('(covers R-3)', '(covers R-7)'), testsByAc: {} });
  assert.equal(bad.ok, false);
  assert.ok(bad.gaps.some((g) => g.startsWith('requirement-without-ac')));
  const open = stopCheck({
    approved: false,
    specText: read('spec/open-questions/spec.md'),
    acceptanceText: read('spec/open-questions/acceptance.md'),
    testsByAc: {},
  });
  assert.equal(open.ok, true);
  assert.deepEqual(open.gaps, []);
  assert.equal(open.notes.length, 2);
});

test('stop: after approval every AC needs a tagged test', () => {
  const r = stopCheck({ approved: true, specText, acceptanceText, testsByAc: { 'AC-1': 2, 'AC-2': 0 } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.gaps, ['ac-without-test: AC-2 has no test tagged @Tag("AC-2")', 'ac-without-test: AC-3 has no test tagged @Tag("AC-3")']);
  const done = stopCheck({ approved: true, specText, acceptanceText, testsByAc: { 'AC-1': 1, 'AC-2': 1, 'AC-3': 4 } });
  assert.deepEqual(done, { ok: true, gaps: [], notes: [] });
});

test('stop: after approval an open question or a lint error blocks', () => {
  const r = stopCheck({ approved: true, specText: specText + '- Q-3 [OPEN] new? | proposed: no\n', acceptanceText, testsByAc: { 'AC-1': 1, 'AC-2': 1, 'AC-3': 1 } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.gaps, ['open-question: Q-3 is still [OPEN]']);
});

test('pure module: no node builtins', () => {
  assert.doesNotMatch(readFileSync(new URL('../plugin/gate/trace.mjs', import.meta.url), 'utf8'), /from\s+['"]node:/);
});

test('trace: a parameterised test with one failed run and one passed run counts as red before and as red after, not as skipped', () => {
  const mixed = json('surefire/final-one-red.json');
  const m = buildTrace({ ...base, baseline: mixed, final: mixed });
  const t = m.rows[2].acs[0].tests.find((x) => x.method === 'sundayDoesNotCount');
  assert.ok(t);
  assert.equal(t.redBefore, true, 'one failed run makes the baseline red');
  assert.equal(t.greenAfter, false);
  assert.ok(m.gaps.some((g) => g.kind === 'test-red-after' && g.id === 'LoanOverdueTest#sundayDoesNotCount' && !/skipped/.test(g.message)));
});
