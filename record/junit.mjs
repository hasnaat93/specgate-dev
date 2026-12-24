// Surefire XML -> SurefireResult. PURE. OWNER: recorder-modules worker. (AC-10 input, AC-12)
// parseSurefire(xmlTexts: string[]): { tests:[{class, method, tags, status, ms}], totals, compileError? }.
// Totals only: NEVER store the <properties> block (it leaks paths). Tags come from the test source, not the XML:
// `attachTags(result, taggedTests)` fills `tags` from trace.scanTestTags output (matching class simple name + method).
// readSurefireDir(dir): node fs helper that reads target/surefire-reports/TEST-*.xml.
// compileErrorResult(): { tests: [], totals zeros, compileError: true } for a Maven build that failed before tests ran.

/** @param {string[]} xmlTexts @returns {import('../plugin/gate/types.js').SurefireResult} */
export function parseSurefire(xmlTexts) {
  throw new Error('not implemented: parseSurefire');
}

/** @param {import('../plugin/gate/types.js').SurefireResult} result @param {{ class: string, method: string, tags: string[] }[]} tagged */
export function attachTags(result, tagged) {
  throw new Error('not implemented: attachTags');
}

/** @param {string} dir @returns {import('../plugin/gate/types.js').SurefireResult} */
export function readSurefireDir(dir) {
  throw new Error('not implemented: readSurefireDir');
}

/** @returns {import('../plugin/gate/types.js').SurefireResult} */
export function compileErrorResult() {
  return { tests: [], totals: { tests: 0, failures: 0, errors: 0, skipped: 0 }, compileError: true };
}
