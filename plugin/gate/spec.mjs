// Parsers and lint for spec.md and acceptance.md. PURE. Types: types.d.ts.
//
// FILE FORMATS (the templates in plugin/templates/ are the canonical examples; the skills teach the same format):
//
// specs/<feature>/spec.md
//   # Spec: <title>
//   Ticket: T-1                                   (optional, one line)
//   ## Requirements
//   - R-1 [functional] <text>                     kind is one of: functional, constraint, data, interface, non-functional
//   ## Assumptions
//   - A-1 <text>
//   ## Questions
//   - Q-1 [OPEN] <question> | proposed: <assumption>
//   - Q-2 [RESOLVED] <question> | answer: <answer text taken from answers.md>
//   Ids are R-<n>, A-<n>, Q-<n>, AC-<n> with n = 1, 2, 3... Sections may be empty ("None."). Other prose lines are ignored.
//
// specs/<feature>/acceptance.md
//   # Acceptance: <title>
//   ## AC-1 (covers R-1, R-2)
//   - Given <...>
//   - When <...>
//   - Then <...>
//   - And <...>            ("And" continues the previous keyword)
//
// Lint errors (LintCode in types.d.ts): requirement-without-ac, ac-unknown-requirement, ac-missing-gwt (needs at least
// one Given, one When, one Then), duplicate-id (any id kind), no-requirements, no-criteria, malformed-line (a line that
// starts with "- R-", "- Q-" or "- A-" but does not match, the same ids in any other style (another bullet, a number, an indent, a quote, a heading, a table cell, bold, lower case, "Q1", no marker), an [OPEN] marker on a line that is not a question, and a code fence that is never closed). Open questions are listed in `openQuestions`, not errors.
//
// Parsing rules worth knowing:
// - Line endings: CRLF and a leading BOM are accepted. Lines inside ``` fences are ignored.
// - A bullet is classified by its id prefix, wherever it sits, so a requirement under the wrong heading still counts.
// - Duplicates are kept in the parsed lists (so lint can see them). Use the first one when you need a lookup.
// - Malformed lines are returned in `malformed` (an addition to the contract types) and become lint errors. A requirement
//   with a kind outside REQUIREMENT_KINDS, a question with no [OPEN] or [RESOLVED] status, an AC heading without a
//   "(covers R-n, ...)" clause and an "And" line before any Given, When or Then are all malformed.
// - A [RESOLVED] question with no "| answer: <text>" (or an empty one) is malformed, so it cannot be approved: flipping
//   OPEN to RESOLVED without an answer must not pass the gate. [OPEN] needs no "| proposed:" part.
// - Lint never throws. A missing file (null text) is reported as no-requirements or no-criteria.

/** @typedef {import('./types.js').ParsedSpec} ParsedSpec */
/** @typedef {import('./types.js').ParsedAcceptance} ParsedAcceptance */
/** @typedef {import('./types.js').LintResult} LintResult */
/** @typedef {import('./types.js').LintIssue} LintIssue */
/** @typedef {{ line: number, text: string, why: string }} MalformedLine */
/** @typedef {ParsedSpec & { malformed: MalformedLine[] }} ParsedSpecFull */
/** @typedef {ParsedAcceptance & { malformed: MalformedLine[] }} ParsedAcceptanceFull */

import { trimBlankEnd, MAX_LINE_CHARS } from './text.mjs';

export const REQUIREMENT_KINDS = ['functional', 'constraint', 'data', 'interface', 'non-functional'];

const REQ_LINE = /^-\s+(R-\d+)\s+\[([^\]]*)\]\s+(\S.*)$/;
const ASSUMPTION_LINE = /^-\s+(A-\d+)\s+(\S.*)$/;
const QUESTION_LINE = /^-\s+(Q-\d+)\s+\[([A-Za-z]+)\]\s+(\S.*)$/;
const AC_HEADING = /^##\s+(AC-\d+)\s*\(\s*covers\s([^)]*)\)\s*$/i;
const GWT_LINE = /^-\s+(Given|When|Then|And|But)\s+(\S.*)$/i;
const SUFFIX = /\|\s*(proposed|answer)\s*:\s*(.*)$/iy;

/**
 * Split text into right-trimmed lines, dropping a BOM and lines inside code fences. `unclosedAt` is the line of a fence
 * that is never closed (everything after it would be ignored), or 0.
 * @param {string} text
 * A line longer than MAX_LINE_CHARS is cut to that length for parsing and its number is returned in `tooLong`.
 * @returns {{ lines: { n: number, text: string }[], unclosedAt: number, tooLong: number }}
 */
function logicalLines(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  /** @type {{ n: number, text: string }[]} */
  const out = [];
  let fenced = false;
  let opened = 0;
  let tooLong = 0;
  src.forEach((raw, i) => {
    let line = trimBlankEnd(raw);
    if (line.length > MAX_LINE_CHARS) {
      if (tooLong === 0) tooLong = i + 1;
      line = line.slice(0, MAX_LINE_CHARS);
    }
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      opened = fenced ? i + 1 : 0;
      return;
    }
    if (!fenced) out.push({ n: i + 1, text: line });
  });
  return { lines: out, unclosedAt: fenced ? opened : 0, tooLong };
}

const LINE_TOO_LONG = `a line is longer than ${MAX_LINE_CHARS} characters; a spec line is one short sentence, so split or shorten it`;
const UNCLOSED_FENCE = 'a code fence opened here is never closed, so every line after it is ignored; close it or remove it';
// A line that looks like an R-, A- or Q- item in another style: indented, another bullet, a number, a quote, a heading, a table
// cell, bold, a lower-case id, "Q1" or no marker at all. Whatever comes before the id and is not a letter or a digit is skipped.
const LOOSE_ITEM = /^(?:\s*\d+[.)]\s+)?[^\p{L}\p{N}]*([RAQ])-?\d+\b/iu;
// An open-question marker anywhere in a line, in any case, with or without spaces inside the brackets.
const OPEN_MARK = /\[\s*open\s*\]/i;
const ITEM_FORMS = { R: '"- R-1 [kind] text"', A: '"- A-1 text"', Q: '"- Q-1 [OPEN] text | proposed: text"' };

/**
 * The first "| proposed: ..." or "| answer: ..." in a question body. Walks the bars one by one: a single regex that starts
 * with \s* is quadratic on a long run of spaces.
 * @param {string} body @returns {RegExpExecArray | null}
 */
function findSuffix(body) {
  for (let at = body.indexOf('|'); at >= 0; at = body.indexOf('|', at + 1)) {
    SUFFIX.lastIndex = at;
    const m = SUFFIX.exec(body);
    if (m) return m;
  }
  return null;
}

/** @param {string} title @param {string} prefix */
function stripTitlePrefix(title, prefix) {
  return title.replace(new RegExp(`^${prefix}\\s*:\\s*`, 'i'), '').trim();
}

/** @param {string} text @returns {ParsedSpecFull} */
export function parseSpec(text) {
  /** @type {ParsedSpecFull} */
  const spec = { title: '', ticket: null, requirements: [], assumptions: [], questions: [], malformed: [] };
  let sawTitle = false;
  const split = logicalLines(text);
  if (split.unclosedAt > 0) spec.malformed.push({ line: split.unclosedAt, text: '```', why: UNCLOSED_FENCE });
  if (split.tooLong > 0) spec.malformed.push({ line: split.tooLong, text: '', why: LINE_TOO_LONG });
  for (const { n, text: line } of split.lines) {
    if (!sawTitle && /^#\s+\S/.test(line)) {
      spec.title = stripTitlePrefix(line.replace(/^#\s+/, ''), 'Spec');
      sawTitle = true;
      continue;
    }
    const ticket = /^Ticket\s*:\s*(\S.*)$/i.exec(line);
    if (ticket && spec.ticket === null) {
      spec.ticket = ticket[1].trim();
      continue;
    }
    const loose = LOOSE_ITEM.exec(line);
    const kind = loose ? /** @type {'R' | 'A' | 'Q'} */ (loose[1].toUpperCase()) : null;
    if (kind !== null && !new RegExp(`^-\\s+${kind}-`).test(line)) {
      spec.malformed.push({ line: n, text: line, why: `this looks like a ${kind}- item but is not written as ${ITEM_FORMS[kind]} at the start of the line (no indent, a "-" bullet, upper case, no bold, no table). If it is ordinary prose that only starts with ${kind} and a number, reword it` });
      continue;
    }
    const before = spec.questions.length;
    const flagged = spec.malformed.length;
    if (/^-\s+R-/.test(line)) {
      const m = REQ_LINE.exec(line);
      if (!m) spec.malformed.push({ line: n, text: line, why: 'requirement must look like "- R-1 [kind] text"' });
      else if (!REQUIREMENT_KINDS.includes(m[2].trim().toLowerCase())) {
        spec.malformed.push({ line: n, text: line, why: `unknown requirement kind "${m[2]}" (use ${REQUIREMENT_KINDS.join(', ')})` });
      } else spec.requirements.push({ id: m[1], kind: m[2].trim().toLowerCase(), text: m[3].trim() });
    } else if (/^-\s+A-/.test(line)) {
      const m = ASSUMPTION_LINE.exec(line);
      if (!m) spec.malformed.push({ line: n, text: line, why: 'assumption must look like "- A-1 text"' });
      else spec.assumptions.push({ id: m[1], text: m[2].trim() });
    } else if (/^-\s+Q-/.test(line)) {
      const m = QUESTION_LINE.exec(line);
      const status = m ? m[2].toUpperCase() : '';
      if (!m || (status !== 'OPEN' && status !== 'RESOLVED')) {
        spec.malformed.push({ line: n, text: line, why: 'question must look like "- Q-1 [OPEN] text | proposed: text" or "- Q-1 [RESOLVED] text | answer: text"' });
        continue;
      }
      let body = m[3];
      /** @type {import('./types.js').Question} */
      const q = { id: m[1], status: status === 'OPEN' ? 'OPEN' : 'RESOLVED', text: '' };
      const suffix = findSuffix(body);
      if (suffix) {
        body = body.slice(0, suffix.index);
        const value = suffix[2].trim();
        if (suffix[1].toLowerCase() === 'proposed') q.proposed = value;
        else q.answer = value;
      }
      q.text = body.trim();
      spec.questions.push(q);
      if (q.status === 'RESOLVED' && !q.answer) {
        spec.malformed.push({ line: n, text: line, why: `${q.id} is [RESOLVED] but has no "| answer: <text>" part; an answer must come from answers.md, otherwise leave it [OPEN]` });
      }
    }
    // Whatever the style of the line, an [OPEN] marker that was not read as a question would hide an open question from the
    // approval check (a requirement or an assumption that carries the marker, a bare line, a heading, a table row ...).
    if (spec.questions.length === before && spec.malformed.length === flagged && OPEN_MARK.test(line)) {
      spec.malformed.push({ line: n, text: line, why: `this line has an [OPEN] marker but is not a question written as ${ITEM_FORMS.Q} at the start of the line; an open question that lint cannot see would not block the approval` });
    }
  }
  return spec;
}

/** @param {string} text @returns {ParsedAcceptanceFull} */
export function parseAcceptance(text) {
  /** @type {ParsedAcceptanceFull} */
  const acc = { title: '', criteria: [], malformed: [] };
  let sawTitle = false;
  /** @type {import('./types.js').Criterion | null} */
  let current = null;
  /** @type {'given' | 'when' | 'then' | null} */
  let last = null;
  const split = logicalLines(text);
  if (split.unclosedAt > 0) acc.malformed.push({ line: split.unclosedAt, text: '```', why: UNCLOSED_FENCE });
  if (split.tooLong > 0) acc.malformed.push({ line: split.tooLong, text: '', why: LINE_TOO_LONG });
  for (const { n, text: line } of split.lines) {
    if (!sawTitle && /^#\s+\S/.test(line)) {
      acc.title = stripTitlePrefix(line.replace(/^#\s+/, ''), 'Acceptance');
      sawTitle = true;
      continue;
    }
    if (/^##\s/.test(line)) {
      current = null;
      last = null;
      if (!/^##\s+AC-/i.test(line)) continue;
      const m = AC_HEADING.exec(line);
      if (!m) {
        acc.malformed.push({ line: n, text: line, why: 'criterion heading must look like "## AC-1 (covers R-1, R-2)"' });
        continue;
      }
      const covers = m[2].split(/[\s,]+/).filter(Boolean);
      if (covers.length === 0 || covers.some((c) => !/^R-\d+$/.test(c))) {
        acc.malformed.push({ line: n, text: line, why: `"covers" must list requirement ids like R-1, got "${m[2].trim()}"` });
        continue;
      }
      current = { id: m[1].toUpperCase(), covers, given: [], when: [], then: [], hasGwt: false };
      acc.criteria.push(current);
      continue;
    }
    if (!current) continue;
    const g = GWT_LINE.exec(line);
    if (!g) continue;
    const word = g[1].toLowerCase();
    if (word === 'and' || word === 'but') {
      if (!last) {
        acc.malformed.push({ line: n, text: line, why: `"${g[1]}" must follow a Given, When or Then line` });
        continue;
      }
      current[last].push(g[2].trim());
    } else {
      last = /** @type {'given' | 'when' | 'then'} */ (word);
      current[last].push(g[2].trim());
    }
    current.hasGwt = current.given.length > 0 && current.when.length > 0 && current.then.length > 0;
  }
  return acc;
}

/** @param {string[]} ids @returns {string[]} ids that occur more than once, each once, in first-seen order */
function duplicates(ids) {
  const seen = new Set();
  const dup = new Set();
  for (const id of ids) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

/** @param {string | null} specText @param {string | null} acceptanceText @returns {LintResult} */
export function lintFeature(specText, acceptanceText) {
  /** @type {LintIssue[]} */
  const errors = [];
  /** @type {LintIssue[]} */
  const warnings = [];
  const spec = parseSpec(specText ?? '');
  const acc = parseAcceptance(acceptanceText ?? '');

  for (const m of spec.malformed) errors.push({ code: 'malformed-line', message: `spec.md line ${m.line}: ${m.why}` });
  for (const m of acc.malformed) errors.push({ code: 'malformed-line', message: `acceptance.md line ${m.line}: ${m.why}` });

  if (specText === null) errors.push({ code: 'no-requirements', message: 'spec.md is missing' });
  else if (spec.requirements.length === 0) errors.push({ code: 'no-requirements', message: 'spec.md has no requirements ("- R-1 [functional] ...")' });
  if (acceptanceText === null) errors.push({ code: 'no-criteria', message: 'acceptance.md is missing' });
  else if (acc.criteria.length === 0) errors.push({ code: 'no-criteria', message: 'acceptance.md has no criteria ("## AC-1 (covers R-1)")' });

  const dupIds = duplicates([
    ...spec.requirements.map((r) => r.id),
    ...spec.assumptions.map((a) => a.id),
    ...spec.questions.map((q) => q.id),
    ...acc.criteria.map((c) => c.id),
  ]);
  for (const id of dupIds) errors.push({ code: 'duplicate-id', message: `${id} is defined more than once`, id });

  const reqIds = new Set(spec.requirements.map((r) => r.id));
  const covered = new Set(acc.criteria.flatMap((c) => c.covers));
  for (const id of reqIds) {
    if (!covered.has(id)) errors.push({ code: 'requirement-without-ac', message: `${id} is not covered by any acceptance criterion`, id });
  }
  for (const c of acc.criteria) {
    for (const r of c.covers) {
      if (!reqIds.has(r)) errors.push({ code: 'ac-unknown-requirement', message: `${c.id} covers ${r}, which is not in spec.md`, id: c.id });
    }
    if (!c.hasGwt) {
      const missing = [c.given.length ? '' : 'Given', c.when.length ? '' : 'When', c.then.length ? '' : 'Then'].filter(Boolean);
      errors.push({ code: 'ac-missing-gwt', message: `${c.id} needs Given, When and Then lines (missing: ${missing.join(', ')})`, id: c.id });
    }
  }

  const openQuestions = [...new Set(spec.questions.filter((q) => q.status === 'OPEN').map((q) => q.id))];
  return { errors, openQuestions, warnings };
}
