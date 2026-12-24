// Surefire XML -> SurefireResult. PURE except readSurefireDir. OWNER: recorder-modules worker. (AC-10 input, AC-12)
//
// parseSurefire(xmlTexts: string[]): { tests:[{class, method, tags, status, ms}], totals, compileError? }.
// Stores totals and per-test rows ONLY. The <properties> block (system properties: paths, user name), <system-out> and
// <system-err> are removed before anything is read, and failure messages are not stored at all.
// `class` is the fully qualified class name from the XML. `method` is the test name with a trailing "(...)" and an invocation index "[n]" removed, so
// the JUnit 5 forms `name()`, `name(int)[2]` and the plain form agree. Rows are sorted by class then method.
// Tags come from the test source, never from the XML: attachTags(result, tagged) matches on the class SIMPLE name plus the
// method (the shape returned by trace.scanTestTags). A test that is not found keeps `tags: []`.
// readSurefireDir(dir): reads TEST-*.xml from `<dir>/target/surefire-reports` (or from `dir` itself when it holds the XML).
// compileErrorResult(): zero totals with compileError true, for a Maven build that failed before any test ran.

import fs from 'node:fs';
import path from 'node:path';

/** @param {string} s */
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** @param {string} s @returns {Record<string, string>} */
function attrs(s) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of s.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
  }
  return out;
}

/** @param {string} method */
function normaliseMethod(method) {
  // `name()`, `name(int)` and the invocation suffix of a parameterized or repeated test, `name(int)[2]`
  return method.replace(/\([^)]*\)(?:\[\d+\])*\s*$/, '');
}

/** @param {string} cls @returns {string} simple name of a (possibly nested) class */
function simpleName(cls) {
  const afterDot = cls.slice(cls.lastIndexOf('.') + 1);
  return afterDot.slice(afterDot.lastIndexOf('$') + 1);
}

/** @param {string[]} xmlTexts @returns {import('../plugin/gate/types.js').SurefireResult} */
export function parseSurefire(xmlTexts) {
  /** @type {import('../plugin/gate/types.js').SurefireTest[]} */
  const tests = [];
  for (const raw of xmlTexts) {
    const xml = raw
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<properties\b[\s\S]*?<\/properties>/g, '')
      .replace(/<properties\b[^>]*\/>/g, '')
      .replace(/<system-out\b[\s\S]*?<\/system-out>/g, '')
      .replace(/<system-err\b[\s\S]*?<\/system-err>/g, '');
    for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const a = attrs(m[1]);
      const body = m[2] ?? '';
      /** @type {import('../plugin/gate/types.js').SurefireTest['status']} */
      let status = 'passed';
      if (/<(?:failure|rerunFailure)\b/.test(body) && !/<flaky/.test(body)) status = 'failed';
      if (/<(?:error|rerunError)\b/.test(body) && !/<flaky/.test(body)) status = 'error';
      if (status === 'passed' && /<skipped\b/.test(body)) status = 'skipped';
      const seconds = parseFloat(a.time ?? '0');
      tests.push({
        class: a.classname ?? '',
        method: normaliseMethod(a.name ?? ''),
        tags: [],
        status,
        ms: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0,
      });
    }
  }
  tests.sort((x, y) => (x.class === y.class ? x.method.localeCompare(y.method) : x.class.localeCompare(y.class)));
  return {
    tests,
    totals: {
      tests: tests.length,
      failures: tests.filter((t) => t.status === 'failed').length,
      errors: tests.filter((t) => t.status === 'error').length,
      skipped: tests.filter((t) => t.status === 'skipped').length,
    },
  };
}

/**
 * Fills `tags` in place and returns the same result.
 * @param {import('../plugin/gate/types.js').SurefireResult} result
 * @param {{ class: string, method: string, tags: string[] }[]} tagged
 */
export function attachTags(result, tagged) {
  /** @type {Map<string, string[]>} */
  const byKey = new Map();
  for (const t of tagged) byKey.set(`${simpleName(t.class)}#${normaliseMethod(t.method)}`, t.tags);
  for (const test of result.tests) {
    const tags = byKey.get(`${simpleName(test.class)}#${normaliseMethod(test.method)}`);
    test.tags = tags ? [...tags] : [];
  }
  return result;
}

/** @param {string} dir @returns {import('../plugin/gate/types.js').SurefireResult} */
export function readSurefireDir(dir) {
  const nested = path.join(dir, 'target', 'surefire-reports');
  const reports = fs.existsSync(nested) ? nested : dir;
  /** @type {string[]} */
  let names = [];
  try {
    names = fs.readdirSync(reports).filter((n) => /^TEST-.*\.xml$/.test(n)).sort();
  } catch {
    names = [];
  }
  return parseSurefire(names.map((n) => fs.readFileSync(path.join(reports, n), 'utf8')));
}

/** @returns {import('../plugin/gate/types.js').SurefireResult} */
export function compileErrorResult() {
  return { tests: [], totals: { tests: 0, failures: 0, errors: 0, skipped: 0 }, compileError: true };
}
