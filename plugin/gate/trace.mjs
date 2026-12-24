// Traceability matrix and Stop-hook check. PURE. OWNER: spec-state worker. Types: types.d.ts (TraceMatrix and friends).
//
// scanTestTags(sources): for each { path, text } of a Java test file, find test methods (@Test, @ParameterizedTest,
//   @RepeatedTest) together with their @Tag("AC-n") annotations (class-level tags apply to every method). Returns
//   [{ path, class, method, tags: string[], noAssertion: boolean, body }] ; noAssertion = body has none of
//   `assert`, `verify`, `andExpect`, `fail(`.
// buildTrace(input): R -> AC -> test rows. For each tagged test: baseline status from `baseline` (null = not run),
//   `redBefore` true if the baseline test failed/errored or the baseline had compileError (label 'compile-error'),
//   `greenAfter` true if the final test passed. Gaps per TraceGap kinds. `statement` is the fixed string in the type.
// stopCheck({ approved, specText, acceptanceText, testsByAc }): the Stop hook's decision.
//   Before approval: spec.md and acceptance.md must exist and lint without structural errors (open questions allowed,
//   reported). After approval: lint clean and every AC has a tagged test. Returns { ok, gaps: string[] }.

/** @typedef {import('./types.js').TraceMatrix} TraceMatrix */

/** @param {{ path: string, text: string }[]} sources */
export function scanTestTags(sources) {
  throw new Error('not implemented: scanTestTags');
}

/**
 * @param {{
 *   feature: string,
 *   specText: string,
 *   acceptanceText: string,
 *   testSources: { path: string, text: string }[],
 *   baseline: import('./types.js').SurefireResult | null,
 *   final: import('./types.js').SurefireResult | null,
 *   changedMainFiles?: { path: string, text: string }[],
 * }} input
 * @returns {TraceMatrix}
 */
export function buildTrace(input) {
  throw new Error('not implemented: buildTrace');
}

/**
 * @param {{ approved: boolean, specText: string | null, acceptanceText: string | null, testsByAc: Record<string, number> }} input
 * @returns {{ ok: boolean, gaps: string[] }}
 */
export function stopCheck(input) {
  throw new Error('not implemented: stopCheck');
}
