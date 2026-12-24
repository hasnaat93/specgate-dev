// Traceability matrix and Stop-hook check. PURE. OWNER: spec-state worker. Types: types.d.ts (TraceMatrix and friends).
//
// scanTestTags(sources): for each { path, text } of a Java test file, find test methods (@Test, @ParameterizedTest,
//   @RepeatedTest) together with their @Tag("AC-n") annotations (class-level tags apply to every method). Returns
//   [{ path, package, class, method, tags: string[], noAssertion: boolean, body }] ; noAssertion = body has none of
//   `assert`, `verify`, `andExpect`, `fail(`.
// buildTrace(input): R -> AC -> test rows. For each tagged test: baseline status from `baseline` (null = not run),
//   `redBefore` true if the baseline test failed/errored or the baseline had compileError (label 'compile-error'),
//   `greenAfter` true if the final test passed. Gaps per TraceGap kinds. `statement` is the fixed string in the type.
// stopCheck({ approved, specText, acceptanceText, testsByAc }): the Stop hook's decision.
//   Before approval: spec.md and acceptance.md must exist and lint without structural errors (open questions allowed,
//   reported). After approval: lint clean and every AC has a tagged test. Returns { ok, gaps: string[] }.
//
// How the Java scan works, and where it is wrong: there is no Java parser here. Comments, string literals, char
// literals and text blocks are blanked out (positions kept), then braces are matched to find classes, test methods
// and their bodies. That handles nested classes (@Nested: the class name is Outer$Inner, tags are inherited),
// annotations with arguments, generics and throws clauses. It does not understand inheritance (a test inherited from a
// base class is invisible), meta-annotations (a custom annotation that includes @Test), or tags added at runtime.
// A test whose body only calls a helper that asserts is flagged noAssertion unless the helper name contains "assert".
//
// Matching results to tests: surefire class names are fully qualified, so only the part after the last "." is compared
// (Outer$Inner is kept whole). A method name is compared up to the first "(", "[" or space, so parameterised runs
// "method(int)" and "method[1]" fold into one test; the test is red if any run failed, green if all passed.
//
// Extra fields beyond the contract: stopCheck also returns `notes` (non-blocking findings such as open questions).

/** @typedef {import('./types.js').TraceMatrix} TraceMatrix */
/** @typedef {import('./types.js').SurefireResult} SurefireResult */

import { lintFeature, parseAcceptance, parseSpec } from './spec.mjs';

/** @typedef {{ path: string, package: string, class: string, method: string, tags: string[], noAssertion: boolean, body: string }} ScannedTest */

const TEST_ANNOTATIONS = new Set(['Test', 'ParameterizedTest', 'RepeatedTest']);
const CLASS_KEYWORDS = new Set(['class', 'interface', 'enum']);
const ASSERTION_TOKEN = /assert|verify|andExpect|fail\s*\(/;
const AC_TAG = /^AC-\d+$/;
const STATEMENT = /** @type {const} */ ('tests exist and passed, not that behaviour is verified');

/**
 * Blank out comments and the inside of string, char and text-block literals. Output has the same length and the same
 * newlines as the input, so positions map one to one.
 * @param {string} src
 */
function maskJava(src) {
  const n = src.length;
  const out = src.split('');
  /** @param {number} a @param {number} b */
  const blank = (a, b) => {
    for (let k = a; k < b && k < n; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(i, j);
      i = j;
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const j = end === -1 ? n : end + 2;
      blank(i, j);
      i = j;
    } else if (c === '"' && src.startsWith('"""', i)) {
      let j = i + 3;
      while (j < n && !(src[j] === '"' && src.startsWith('"""', j) && src[j - 1] !== '\\')) j++;
      blank(i + 3, j);
      i = Math.min(n, j + 3);
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else i++;
  }
  return out.join('');
}

/** @param {string} masked @param {number} open index of "(" "{" or "[" @returns {number} index after the matching closer, or -1 */
function matchClose(masked, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const o = masked[open];
  const c = pairs[/** @type {'(' | '{' | '['} */ (o)];
  let depth = 0;
  for (let k = open; k < masked.length; k++) {
    if (masked[k] === o) depth++;
    else if (masked[k] === c && --depth === 0) return k + 1;
  }
  return -1;
}

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[\w$]/;

/** @param {string} s @param {number} i */
function readWord(s, i) {
  let j = i;
  while (j < s.length && IDENT_PART.test(s[j])) j++;
  return s.slice(i, j);
}

/** @param {string} s @param {number} i */
function skipSpace(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

/** @typedef {{ name: string, args: string }} Annotation */

/** @param {Annotation[]} annos @returns {string[]} */
function tagsOf(annos) {
  /** @type {string[]} */
  const tags = [];
  for (const a of annos) {
    if (a.name === 'Tag') {
      const m = /"([^"]*)"/.exec(a.args);
      if (m) tags.push(m[1]);
    } else if (a.name === 'Tags') {
      for (const m of a.args.matchAll(/@(?:[\w.]+\.)?Tag\s*\(\s*(?:value\s*=\s*)?"([^"]*)"/g)) tags.push(m[1]);
    }
  }
  return tags;
}

/** @param {{ path: string, text: string }[]} sources @returns {ScannedTest[]} */
export function scanTestTags(sources) {
  /** @type {ScannedTest[]} */
  const found = [];
  for (const src of sources) {
    const text = String(src.text ?? '');
    const m = maskJava(text);
    const n = m.length;
    const pkg = /\bpackage\s+([\w.]+)\s*;/.exec(m)?.[1] ?? '';
    /** @type {{ name: string, tags: string[] }[]} */
    const scopes = [];
    /** @type {Annotation[]} */
    let pending = [];
    let i = 0;
    while (i < n) {
      const c = m[i];
      if (c === '@') {
        let j = i + 1;
        const qual = /^[\w$.]+/.exec(m.slice(j, j + 200))?.[0] ?? '';
        if (qual === 'interface' || qual === '') {
          i = j;
          continue;
        }
        j += qual.length;
        const name = qual.split('.').pop() ?? qual;
        const k = skipSpace(m, j);
        if (m[k] === '(') {
          const end = matchClose(m, k);
          if (end === -1) break;
          pending.push({ name, args: text.slice(k + 1, end - 1) });
          i = end;
        } else {
          pending.push({ name, args: '' });
          i = j;
        }
        continue;
      }
      if (c === ';') {
        pending = [];
        i++;
        continue;
      }
      if (c === '}') {
        scopes.pop();
        pending = [];
        i++;
        continue;
      }
      if (c === '{') {
        const end = matchClose(m, i);
        i = end === -1 ? n : end;
        pending = [];
        continue;
      }
      if (c === '=' && scopes.length > 0) {
        // field initialiser: skip to the end of the statement
        let j = i + 1;
        while (j < n && m[j] !== ';') {
          if (m[j] === '(' || m[j] === '{' || m[j] === '[') {
            const end = matchClose(m, j);
            j = end === -1 ? n : end;
          } else j++;
        }
        i = j;
        continue;
      }
      if (!IDENT_START.test(c)) {
        i++;
        continue;
      }
      const wordStart = i;
      const word = readWord(m, i);
      i += word.length;
      const prev = m[wordStart - 1];
      const isDecl =
        prev !== '.' && (CLASS_KEYWORDS.has(word) || (word === 'record' && /^\s+[A-Za-z_$][\w$]*\s*[(<]/.test(m.slice(i, i + 200))));
      if (isDecl) {
        const nameStart = skipSpace(m, i);
        const name = readWord(m, nameStart);
        let j = nameStart + name.length;
        // find the opening brace of the body, skipping record components and extends or implements lists
        while (j < n && m[j] !== '{' && m[j] !== ';') {
          if (m[j] === '(') {
            const end = matchClose(m, j);
            j = end === -1 ? n : end;
          } else j++;
        }
        if (m[j] === '{') {
          scopes.push({ name, tags: tagsOf(pending) });
          i = j + 1;
        } else i = j + 1;
        pending = [];
        continue;
      }
      if (scopes.length === 0) continue;
      const k = skipSpace(m, i);
      if (m[k] !== '(') continue;
      // a method or constructor declaration at member level
      const paramsEnd = matchClose(m, k);
      if (paramsEnd === -1) break;
      let j = paramsEnd;
      while (j < n && m[j] !== '{' && m[j] !== ';') j++;
      if (m[j] === '{') {
        const end = matchClose(m, j);
        const bodyEnd = end === -1 ? n : end;
        const isTest = pending.some((a) => TEST_ANNOTATIONS.has(a.name));
        if (isTest) {
          const tags = [...new Set([...scopes.flatMap((s) => s.tags), ...tagsOf(pending)])];
          const bodyMasked = m.slice(j + 1, Math.max(j + 1, bodyEnd - 1));
          found.push({
            path: src.path,
            package: pkg,
            class: scopes.map((s) => s.name).join('$'),
            method: word,
            tags,
            noAssertion: !ASSERTION_TOKEN.test(bodyMasked),
            body: text.slice(j + 1, Math.max(j + 1, bodyEnd - 1)),
          });
        }
        i = bodyEnd;
      } else i = j + 1;
      pending = [];
    }
  }
  return found;
}

/** @param {string} cls @param {string} method */
function resultKey(cls, method) {
  const simple = cls.split('.').pop() ?? cls;
  return `${simple}#${method.replace(/[\s([].*$/, '')}`;
}

/**
 * @param {SurefireResult | null} result
 * @returns {Map<string, 'red' | 'green' | 'skipped'>}
 */
function indexResults(result) {
  /** @type {Map<string, string[]>} */
  const byKey = new Map();
  for (const t of result?.tests ?? []) {
    const key = resultKey(t.class, t.method);
    byKey.set(key, [...(byKey.get(key) ?? []), t.status]);
  }
  /** @type {Map<string, 'red' | 'green' | 'skipped'>} */
  const out = new Map();
  for (const [key, statuses] of byKey) {
    if (statuses.some((s) => s === 'failed' || s === 'error')) out.set(key, 'red');
    else if (statuses.every((s) => s === 'passed')) out.set(key, 'green');
    else out.set(key, 'skipped');
  }
  return out;
}

const STOP_WORDS = new Set(['feature', 'features', 'spec', 'specs', 'test', 'tests', 'request', 'skip', 'with', 'from', 'into', 'the']);

/**
 * Heuristic only: changed main files whose path or content mentions a word from the feature name. With no usable word
 * every changed file is listed.
 * @param {string} feature @param {{ path: string, text: string }[]} files @returns {string[]}
 */
function guessCodeFiles(feature, files) {
  const words = feature
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  const hit = files.filter((f) => words.length === 0 || words.some((w) => f.path.toLowerCase().includes(w) || String(f.text ?? '').toLowerCase().includes(w)));
  return hit.map((f) => f.path).sort();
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
  const spec = parseSpec(input.specText);
  const acc = parseAcceptance(input.acceptanceText);
  const tests = scanTestTags(input.testSources);
  const base = indexResults(input.baseline);
  const fin = indexResults(input.final);
  const baselineCompileError = input.baseline?.compileError === true;
  const codeFiles = guessCodeFiles(input.feature, input.changedMainFiles ?? []);

  /** @type {import('./types.js').TraceGap[]} */
  const gaps = [];
  const knownAcs = new Set(acc.criteria.map((c) => c.id));
  const reqIds = new Set(spec.requirements.map((r) => r.id));

  /** @type {Map<string, import('./types.js').TraceTest[]>} */
  const testsByAc = new Map();
  /** @type {Set<string>} */
  const reportedTest = new Set();
  /** @param {import('./types.js').TraceGap['kind']} kind @param {string} id @param {string} message */
  const gapOnce = (kind, id, message) => {
    const key = `${kind}|${id}`;
    if (reportedTest.has(key)) return;
    reportedTest.add(key);
    gaps.push({ kind, id, message });
  };

  for (const t of tests) {
    const acTags = t.tags.filter((tag) => AC_TAG.test(tag));
    if (acTags.length === 0) continue;
    const id = `${t.class}#${t.method}`;
    const key = resultKey(t.class, t.method);
    const b = base.get(key);
    /** @type {import('./types.js').BaselineLabel} */
    let baselineLabel = 'not-run';
    if (input.baseline) {
      if (baselineCompileError) baselineLabel = 'compile-error';
      else if (b === 'red') baselineLabel = 'red';
      else if (b === 'green') baselineLabel = 'green';
    }
    const redBefore = baselineLabel === 'red' || baselineLabel === 'compile-error';
    const greenAfter = fin.get(key) === 'green';
    /** @type {import('./types.js').TraceTest} */
    const row = { class: t.class, method: t.method, redBefore, baselineLabel, greenAfter, noAssertion: t.noAssertion };
    for (const ac of acTags) {
      testsByAc.set(ac, [...(testsByAc.get(ac) ?? []), row]);
      if (!knownAcs.has(ac)) gapOnce('tag-unknown-ac', ac, `${id} is tagged ${ac}, which is not in acceptance.md`);
    }
    if (!greenAfter) {
      gapOnce('test-red-after', id, input.final ? `${id} did not pass in the final run` : `${id} has no final test result`);
    }
    if (input.baseline && (baselineLabel === 'green')) {
      gapOnce('test-not-red-before', id, `${id} already passed on the baseline source, so it does not show the change`);
    }
    if (t.noAssertion) gapOnce('no-assertion', id, `${id} has no assert, verify, andExpect or fail( token`);
  }

  const covered = new Set(acc.criteria.flatMap((c) => c.covers));
  /** @type {import('./types.js').TraceRow[]} */
  const rows = [];
  for (const req of spec.requirements) {
    if (rows.some((r) => r.req === req.id)) continue;
    const acs = acc.criteria
      .filter((c) => c.covers.includes(req.id))
      .map((c) => ({ ac: c.id, tests: testsByAc.get(c.id) ?? [] }));
    rows.push({ req: req.id, kind: req.kind, text: req.text, acs, codeFiles });
    if (!covered.has(req.id)) gapOnce('requirement-without-ac', req.id, `${req.id} is not covered by any acceptance criterion`);
  }
  for (const c of acc.criteria) {
    for (const r of c.covers) {
      if (!reqIds.has(r)) gapOnce('ac-unknown-requirement', c.id, `${c.id} covers ${r}, which is not in spec.md`);
    }
    if ((testsByAc.get(c.id) ?? []).length === 0) gapOnce('ac-without-test', c.id, `${c.id} has no test tagged @Tag("${c.id}")`);
  }

  return { feature: input.feature, rows, gaps, statement: STATEMENT };
}

/**
 * @param {{ approved: boolean, specText: string | null, acceptanceText: string | null, testsByAc: Record<string, number> }} input
 * @returns {{ ok: boolean, gaps: string[], notes: string[] }}
 */
export function stopCheck(input) {
  /** @type {string[]} */
  const gaps = [];
  /** @type {string[]} */
  const notes = [];
  if (input.specText === null) gaps.push('spec.md is missing');
  if (input.acceptanceText === null) gaps.push('acceptance.md is missing');
  const lint = lintFeature(input.specText, input.acceptanceText);
  // A missing file is already reported above.
  for (const e of lint.errors) {
    if (e.message === 'spec.md is missing' || e.message === 'acceptance.md is missing') continue;
    gaps.push(`${e.code}: ${e.message}`);
  }
  if (input.approved) {
    for (const q of lint.openQuestions) gaps.push(`open-question: ${q} is still [OPEN]`);
    const acIds = [...new Set(parseAcceptance(input.acceptanceText ?? '').criteria.map((c) => c.id))];
    for (const ac of acIds) {
      if (!((input.testsByAc ?? {})[ac] > 0)) gaps.push(`ac-without-test: ${ac} has no test tagged @Tag("${ac}")`);
    }
  } else {
    for (const q of lint.openQuestions) notes.push(`${q} is still [OPEN]; it must be answered before approval`);
  }
  return { ok: gaps.length === 0, gaps, notes };
}
