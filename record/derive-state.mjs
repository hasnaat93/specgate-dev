// INDEPENDENT feature-state derivation (AC-20b).
// This file deliberately imports nothing from plugin/gate. Parsing, normalisation, hashing and test-tag scanning are written
// again here, from the documented file formats only, so that a bug in the gate's own loader shows up as a mismatch.
//
// deriveState(workspaceDir) reads the real workspace:
//   specs/<feature>/spec.md, acceptance.md, tasks.md; .specgate/approvals.json, .specgate/config.json; src/test/**/*.java.
//   Hash input: text with a leading BOM removed, CRLF -> LF, trailing spaces and tabs removed from every line, trailing blank
//   lines removed, exactly one final "\n"; sha256 hex. A missing file gives hash ''.
//   Lint counts follow the documented lint codes: requirement-without-ac, ac-unknown-requirement (one per unknown id in a
//   `covers` list), ac-missing-gwt, duplicate-id (one per id that occurs more than once), no-requirements, no-criteria,
//   malformed-line (a line that starts with "- R-", "- Q-" or "- A-" and does not match its format). Open questions are
//   counted separately and are not errors. A missing spec.md is read as an empty file, so it counts "no requirements".
//   testsByAc counts test methods (@Test, @ParameterizedTest, @RepeatedTest) tagged @Tag("AC-n") on the method or the class.
//   nextTaskAcIds is only set when the config has testsFirstMode "task": the AC ids of the first "- [ ] T<n> (AC-..)" line.
//   With no tasks.md, no task lines, or a first open task that names no AC, it is every AC id of the feature (the gate's
//   documented fallback, so that the rule never silently weakens). When every task is checked it is [].
//   Features are the sub-folders of specs/ whose name does not start with ".".
//   A malformed or missing approvals.json means "no approval" (fail closed), like the gate.
// compareStates(a, b) -> { equal, differences } ignores feature order, treats an absent testsByAc key as 0 and ignores
//   the approval timestamp.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** @param {string} text */
function normalise(text) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

/** @param {string | null} text @returns {string} */
function hashText(text) {
  return text === null ? '' : createHash('sha256').update(normalise(text), 'utf8').digest('hex');
}

/** @param {string} file @returns {string | null} */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  /** @type {fs.Dirent[]} */
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/** @param {string} line @param {string} prefix */
const startsWithItem = (line, prefix) => new RegExp(`^\\s*[-*]\\s+${prefix}-`).test(line);

/**
 * @param {string | null} specText @param {string | null} acText
 * @returns {{ errors: number, openQuestions: number, acIds: string[] }}
 */
function lintAndIds(specText, acText) {
  let errors = 0;
  /** @type {string[]} */
  const reqIds = [];
  /** @type {string[]} */
  const allIds = [];
  const openQuestions = new Set();
  for (const line of (specText ?? '').split(/\r?\n/)) {
    const req = /^\s*[-*]\s+(R-\d+)\s+\[([A-Za-z-]+)\]\s+\S/.exec(line);
    const ass = /^\s*[-*]\s+(A-\d+)\s+\S/.exec(line);
    const que = /^\s*[-*]\s+(Q-\d+)\s+\[(OPEN|RESOLVED)\]\s+\S/.exec(line);
    if (req) {
      reqIds.push(req[1]);
      allIds.push(req[1]);
    } else if (ass) {
      allIds.push(ass[1]);
    } else if (que) {
      allIds.push(que[1]);
      if (que[2] === 'OPEN') openQuestions.add(que[1]);
    } else if (startsWithItem(line, 'R') || startsWithItem(line, 'Q') || startsWithItem(line, 'A')) {
      errors += 1;
    }
  }
  /** @type {{ id: string, covers: string[], given: number, when: number, then: number }[]} */
  const criteria = [];
  /** @type {'given' | 'when' | 'then' | null} */
  let last = null;
  for (const line of (acText ?? '').split(/\r?\n/)) {
    const head = /^\s*##\s+(AC-\d+)\b(.*)$/.exec(line);
    if (head) {
      const covers = /\(\s*covers\s+([^)]*)\)/i.exec(head[2]);
      criteria.push({
        id: head[1],
        covers: covers ? covers[1].split(/[\s,]+/).filter((s) => /^R-\d+$/.test(s)) : [],
        given: 0,
        when: 0,
        then: 0,
      });
      allIds.push(head[1]);
      last = null;
      continue;
    }
    const step = /^\s*[-*]\s+(Given|When|Then|And)\b/i.exec(line);
    const current = criteria[criteria.length - 1];
    if (step && current) {
      const word = step[1].toLowerCase();
      if (word !== 'and') last = /** @type {'given' | 'when' | 'then'} */ (word);
      if (last) current[last] += 1;
    }
  }
  const seen = new Set();
  const dup = new Set();
  for (const id of allIds) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  errors += dup.size;
  if (new Set(reqIds).size === 0) errors += 1;
  if (criteria.length === 0) errors += 1;
  const covered = new Set(criteria.flatMap((c) => c.covers));
  for (const r of new Set(reqIds)) if (!covered.has(r)) errors += 1;
  const known = new Set(reqIds);
  for (const c of criteria) {
    for (const r of c.covers) if (!known.has(r)) errors += 1;
    if (c.given < 1 || c.when < 1 || c.then < 1) errors += 1;
  }
  return { errors, openQuestions: openQuestions.size, acIds: criteria.map((c) => c.id) };
}

/**
 * Removes comments but keeps string contents (tag values live in strings). @param {string} src
 */
function stripComments(src) {
  return src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|("(?:\\.|[^"\\\n])*")|('(?:\\.|[^'\\\n])*')/g, (_m, dq, sq) => dq ?? sq ?? ' ');
}

/** @param {string} src @param {number} open index of "(" @returns {number} index just after the matching ")" */
function skipParens(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      i += 1;
      while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
    } else if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

/** @param {string} src @param {number} open index of "{" @returns {number} index just after the matching "}" */
function skipBraces(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      i += 1;
      while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
    } else if (c === "'") {
      i += 1;
      while (i < src.length && src[i] !== "'") i += src[i] === '\\' ? 2 : 1;
    } else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

/**
 * Counts tagged test methods per AC id in one Java file. Walks type bodies (class, interface, enum, record) and skips
 * method bodies. Class-level tags apply to every test method of that class and of the classes nested in it.
 * @param {string} source @param {Record<string, number>} counts
 */
function countTaggedTests(source, counts) {
  const TEST_ANNOTATIONS = new Set(['Test', 'ParameterizedTest', 'RepeatedTest']);
  const TYPE_KEYWORDS = new Set(['class', 'interface', 'enum', 'record']);

  /** @param {{ name: string, text: string }[]} annotations @returns {string[]} */
  const tagsOf = (annotations) => {
    /** @type {string[]} */
    const tags = [];
    for (const a of annotations) for (const t of a.text.matchAll(/@Tag\s*\(\s*"([^"]+)"/g)) tags.push(t[1]);
    return tags;
  };

  /** @param {string} body @param {string[]} inherited */
  function walkBody(body, inherited) {
    /** @type {{ name: string, text: string }[]} */
    let pending = [];
    let ident = '';
    let typeKeyword = false;
    let k = 0;
    while (k < body.length) {
      const ch = body[k];
      if (/\s/.test(ch)) {
        k += 1;
      } else if (ch === '@' && /[A-Za-z]/.test(body[k + 1] ?? '')) {
        const m = /** @type {RegExpExecArray} */ (/^@([A-Za-z_][\w.]*)/.exec(body.slice(k)));
        const name = m[1].split('.').pop() ?? '';
        let end = k + m[0].length;
        let j = end;
        while (/\s/.test(body[j] ?? '')) j += 1;
        if (body[j] === '(') end = skipParens(body, j);
        if (name === 'interface') typeKeyword = true;
        else pending.push({ name, text: body.slice(k, end) });
        k = end;
      } else if (ch === '"' || ch === "'") {
        k += 1;
        while (k < body.length && body[k] !== ch) k += body[k] === '\\' ? 2 : 1;
        k += 1;
      } else if (ch === '(') {
        if (typeKeyword) {
          k = skipParens(body, k); // record components: the body follows
          continue;
        }
        const nameBefore = ident;
        k = skipParens(body, k);
        let j = k;
        while (j < body.length && body[j] !== '{' && body[j] !== ';') j += 1;
        if (body[j] === '{' && nameBefore && pending.some((a) => TEST_ANNOTATIONS.has(a.name))) {
          for (const tag of new Set([...inherited, ...tagsOf(pending)])) {
            if (/^AC-\d+$/.test(tag)) counts[tag] = (counts[tag] ?? 0) + 1;
          }
        }
        k = body[j] === '{' ? skipBraces(body, j) : j + 1;
        pending = [];
      } else if (ch === '{') {
        const end = skipBraces(body, k);
        if (typeKeyword) walkBody(body.slice(k + 1, end - 1), [...inherited, ...tagsOf(pending)]);
        k = end;
        pending = [];
        typeKeyword = false;
      } else if (ch === ';' || ch === '}') {
        pending = [];
        ident = '';
        typeKeyword = false;
        k += 1;
      } else if (/[A-Za-z_$]/.test(ch)) {
        const m = /** @type {RegExpExecArray} */ (/^[A-Za-z_$][\w$]*/.exec(body.slice(k)));
        ident = m[0];
        if (TYPE_KEYWORDS.has(ident) && body[k - 1] !== '.') typeKeyword = true;
        k += ident.length;
      } else {
        k += 1;
      }
    }
  }

  walkBody(stripComments(source), []);
}

/** @param {string} workspaceDir @returns {import('../plugin/gate/types.js').GateState} */
export function deriveState(workspaceDir) {
  const configText = readOrNull(path.join(workspaceDir, '.specgate', 'config.json'));
  /** @type {any} */
  let config = {};
  try {
    config = configText ? JSON.parse(configText) : {};
  } catch {
    config = {};
  }
  const taskMode = config.testsFirstMode === 'task';

  /** @type {any} */
  let approvals = {};
  try {
    const raw = readOrNull(path.join(workspaceDir, '.specgate', 'approvals.json'));
    const parsed = raw ? JSON.parse(raw) : {};
    approvals = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    approvals = {};
  }

  const specsDir = path.join(workspaceDir, 'specs');
  /** @type {string[]} */
  let names = [];
  try {
    names = fs
      .readdirSync(specsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  } catch {
    names = [];
  }

  const features = names.map((name) => {
    const dir = path.join(specsDir, name);
    const spec = readOrNull(path.join(dir, 'spec.md'));
    const ac = readOrNull(path.join(dir, 'acceptance.md'));
    const lint = lintAndIds(spec, ac);
    const a = approvals[name];
    /** @type {import('../plugin/gate/types.js').FeatureState} */
    const feature = {
      name,
      specHash: hashText(spec),
      acHash: hashText(ac),
      lint: { errors: lint.errors, openQuestions: lint.openQuestions },
      acIds: lint.acIds,
      approval:
        a && typeof a === 'object' && typeof a.specHash === 'string' && typeof a.acHash === 'string' && typeof a.by === 'string' &&
        (a.mode === 'scripted' || a.mode === 'human')
          ? {
              specHash: a.specHash,
              acHash: a.acHash,
              by: a.by,
              mode: a.mode,
              ...(typeof a.at === 'string' ? { at: a.at } : {}),
            }
          : null,
    };
    if (taskMode) {
      const tasks = readOrNull(path.join(dir, 'tasks.md')) ?? '';
      const taskLines = tasks.split(/\r?\n/).map((l) => /^\s*[-*]\s+\[([ xX])\]\s+T\d+\b(.*)$/.exec(l)).filter(Boolean);
      const firstOpen = taskLines.find((m) => m && m[1] === ' ');
      const named = firstOpen ? (/\(([^)]*)\)/.exec(firstOpen[2])?.[1] ?? '').split(/[\s,]+/).filter((s) => /^AC-\d+$/.test(s)) : [];
      // Every AC when there are no tasks, every task is checked (tasks.md is agent-writable, so a fully ticked list must not
      // switch tests-first off) or the first open task names no AC.
      feature.nextTaskAcIds = firstOpen && named.length > 0 ? named : [...lint.acIds];
    }
    return feature;
  });

  /** @type {Record<string, number>} */
  const testsByAc = {};
  for (const file of walk(path.join(workspaceDir, 'src', 'test'))) {
    if (file.endsWith('.java')) countTaggedTests(fs.readFileSync(file, 'utf8'), testsByAc);
  }
  return { features, testsByAc };
}

/**
 * @param {import('../plugin/gate/types.js').GateState} a @param {import('../plugin/gate/types.js').GateState} b
 * @returns {{ equal: boolean, differences: string[] }}
 */
export function compareStates(a, b) {
  /** @type {string[]} */
  const differences = [];
  const byName = (/** @type {import('../plugin/gate/types.js').GateState} */ s) => new Map(s.features.map((f) => [f.name, f]));
  const fa = byName(a);
  const fb = byName(b);
  for (const name of [...new Set([...fa.keys(), ...fb.keys()])].sort()) {
    const x = fa.get(name);
    const y = fb.get(name);
    if (!x || !y) {
      differences.push(`feature ${name}: only in ${x ? 'first' : 'second'} state`);
      continue;
    }
    if (x.specHash !== y.specHash) differences.push(`feature ${name}: specHash ${x.specHash || '(none)'} vs ${y.specHash || '(none)'}`);
    if (x.acHash !== y.acHash) differences.push(`feature ${name}: acHash ${x.acHash || '(none)'} vs ${y.acHash || '(none)'}`);
    if (x.lint.errors !== y.lint.errors) differences.push(`feature ${name}: lint errors ${x.lint.errors} vs ${y.lint.errors}`);
    if (x.lint.openQuestions !== y.lint.openQuestions) {
      differences.push(`feature ${name}: open questions ${x.lint.openQuestions} vs ${y.lint.openQuestions}`);
    }
    if ([...x.acIds].sort().join(',') !== [...y.acIds].sort().join(',')) {
      differences.push(`feature ${name}: acIds [${x.acIds.join(',')}] vs [${y.acIds.join(',')}]`);
    }
    const ap = (/** @type {import('../plugin/gate/types.js').Approval | null} */ v) =>
      v ? `${v.specHash}|${v.acHash}|${v.by}|${v.mode}` : 'none';
    if (ap(x.approval) !== ap(y.approval)) differences.push(`feature ${name}: approval ${ap(x.approval)} vs ${ap(y.approval)}`);
    const nt = (/** @type {import('../plugin/gate/types.js').FeatureState} */ v) => (v.nextTaskAcIds ?? []).join(',');
    if (nt(x) !== nt(y)) differences.push(`feature ${name}: nextTaskAcIds [${nt(x)}] vs [${nt(y)}]`);
  }
  for (const key of [...new Set([...Object.keys(a.testsByAc), ...Object.keys(b.testsByAc)])].sort()) {
    const nx = a.testsByAc[key] ?? 0;
    const ny = b.testsByAc[key] ?? 0;
    if (nx !== ny) differences.push(`testsByAc ${key}: ${nx} vs ${ny}`);
  }
  return { equal: differences.length === 0, differences };
}
