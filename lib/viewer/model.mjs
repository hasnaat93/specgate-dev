// Pure helpers for the run viewer and the Plugin page. No React, no node: modules: they run in the browser and in
// `node --test` (test/recheck.test.mjs). All strings that come from a recording stay plain strings here; the components
// render them as React text and never as HTML.

import { parseSpec, parseAcceptance, lintFeature } from '../../plugin/gate/spec.mjs';
import { approvalStatus } from '../../plugin/gate/approval.mjs';

/**
 * @typedef {import('../../shared/types.js').RunData} RunData
 * @typedef {import('../../shared/types.js').RunEvent} RunEvent
 * @typedef {import('../../shared/types.js').ModelEvalResult} ModelEvalResult
 * @typedef {import('../../plugin/gate/types.js').GateState} GateState
 * @typedef {'clear' | 'held' | 'check'} LampState
 */

/** Stage ids, in rail order. `tape` is not a stage of the run: on a phone it is one more tab. */
export const STAGE_IDS = ['request', 'questions', 'answers', 'spec', 'approval', 'design', 'tasks', 'tests', 'diff', 'report', 'trace'];

/** @type {Record<string, string>} */
export const STAGE_LABELS = {
  request: 'Request',
  questions: 'Questions and assumptions',
  answers: 'Stakeholder answers (scripted)',
  spec: 'Spec and AC',
  approval: 'Approval (scripted)',
  design: 'Design',
  tasks: 'Tasks',
  tests: 'Tests',
  diff: 'Diff',
  report: 'Test report',
  trace: 'Trace matrix',
  tape: 'Gate tape',
};

/** Lamp word printed next to the lamp (shape plus word plus colour). */
export const LAMP_WORDS = { clear: 'CLEAR', held: 'HELD', check: 'CHECK' };

export const SCRIPTED_ANSWERS_LABEL = 'scripted stakeholder answers written by the recording script, not real users';
export const APPROVAL_LABEL = 'recorded by the recording script';
export const TRACE_STATEMENT = 'shows tests exist and passed, not that they are good';
export const LIVE_LABEL = 'Recorded model decisions, gate re-run live';
export const WHAT_IF_LABEL = 'what-if simulation, not verification';

/** Paths a recorded diff may touch (AC-12). */
const DIFF_ALLOWED = [/^specs\//, /^src\/main\//, /^src\/test\//];

/** @param {unknown} v @returns {string | null} text, or null when absent or empty */
function text(v) {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** @param {RunData} run @returns {boolean} */
export function isFixture(run) {
  return Array.isArray(run?.manifest?.notes) && run.manifest.notes.some((n) => typeof n === 'string' && n.startsWith('fixture:true'));
}

/** @param {RunData} run @returns {{ costUsd: number, turns: number, phases: number }} */
export function runTotals(run) {
  const phases = Array.isArray(run?.manifest?.phases) ? run.manifest.phases : [];
  return {
    costUsd: phases.reduce((s, p) => s + (Number(p.costUsd) || 0), 0),
    turns: phases.reduce((s, p) => s + (Number(p.numTurns) || 0), 0),
    phases: phases.length,
  };
}

/** @param {number} usd @returns {string} */
export function formatUsd(usd) {
  return `$${(Number(usd) || 0).toFixed(2)}`;
}

/** @param {number} ms @returns {string} */
export function formatDuration(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/**
 * Outcome of the approval step as recorded.
 * @param {RunData} run
 * @returns {{ kind: 'approved' | 'refused' | 'none', event: RunEvent | null }}
 */
export function approvalOutcome(run) {
  const events = (Array.isArray(run?.events) ? run.events : []).filter((e) => e && e.kind === 'approval' && e.approval);
  const last = events.length > 0 ? events[events.length - 1] : null;
  if (!last || !last.approval) return { kind: 'none', event: null };
  return { kind: last.approval.exitCode === 0 ? 'approved' : 'refused', event: last };
}

/**
 * @param {RunData} run
 * @returns {{ spec: ReturnType<typeof parseSpec> | null, acceptance: ReturnType<typeof parseAcceptance> | null, lint: ReturnType<typeof lintFeature> | null }}
 */
export function parseRunSpec(run) {
  const specText = text(run?.files?.spec);
  const accText = text(run?.files?.acceptance);
  return {
    spec: specText ? parseSpec(specText) : null,
    acceptance: accText ? parseAcceptance(accText) : null,
    lint: specText || accText ? lintFeature(specText, accText) : null,
  };
}

/**
 * Tasks from tasks.md: `- [x] T1 (AC-1, AC-2) text`.
 * @param {string | null | undefined} md
 * @returns {{ id: string, done: boolean, acs: string[], text: string }[]}
 */
export function parseTasks(md) {
  /** @type {{ id: string, done: boolean, acs: string[], text: string }[]} */
  const out = [];
  for (const line of String(md ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = /^\s*-\s+\[([ xX])\]\s+(T\d+)\s*(?:\(([^)]*)\))?\s*(.*)$/.exec(line);
    if (!m) continue;
    const acs = (m[3] ?? '').split(/[\s,]+/).filter((s) => /^AC-\d+$/i.test(s)).map((s) => s.toUpperCase());
    out.push({ id: m[2], done: m[1] !== ' ', acs, text: m[4].trim() });
  }
  return out;
}

/**
 * Requirement ids covered by an acceptance criterion, read from the parsed acceptance text.
 * @param {ReturnType<typeof parseAcceptance> | null} acceptance
 * @param {string[]} acs
 * @returns {string[]}
 */
export function requirementsOf(acceptance, acs) {
  const set = new Set();
  for (const c of acceptance?.criteria ?? []) if (acs.includes(c.id)) for (const r of c.covers) set.add(r);
  return [...set];
}

/**
 * @typedef {object} DiffFile
 * @property {string} path
 * @property {'added' | 'deleted' | 'modified'} status
 * @property {number} added
 * @property {number} removed
 * @property {{ kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta', text: string }[]} lines
 */

/**
 * Split a unified diff into files. Lines are kept as plain text.
 * @param {string | null | undefined} patch
 * @returns {DiffFile[]}
 */
export function splitDiff(patch) {
  /** @type {DiffFile[]} */
  const files = [];
  /** @type {DiffFile | null} */
  let cur = null;
  let inHunk = false;
  for (const raw of String(patch ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (head) {
      cur = { path: head[2], status: 'modified', added: 0, removed: 0, lines: [{ kind: 'meta', text: raw }] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (raw.startsWith('new file mode')) cur.status = 'added';
      else if (raw.startsWith('deleted file mode')) cur.status = 'deleted';
      if (raw.startsWith('@@')) {
        inHunk = true;
        cur.lines.push({ kind: 'hunk', text: raw });
      } else if (raw !== '') {
        cur.lines.push({ kind: 'meta', text: raw });
      }
      continue;
    }
    if (raw.startsWith('@@')) cur.lines.push({ kind: 'hunk', text: raw });
    else if (raw.startsWith('+')) {
      cur.added++;
      cur.lines.push({ kind: 'add', text: raw });
    } else if (raw.startsWith('-')) {
      cur.removed++;
      cur.lines.push({ kind: 'del', text: raw });
    } else if (raw.startsWith('\\')) cur.lines.push({ kind: 'meta', text: raw });
    else if (raw !== '' || cur.lines.length > 0) cur.lines.push({ kind: 'ctx', text: raw });
  }
  // A trailing empty line from the final newline is not a context line.
  for (const f of files) {
    const last = f.lines[f.lines.length - 1];
    if (last && last.kind === 'ctx' && last.text === '') f.lines.pop();
  }
  return files;
}

/** @param {DiffFile[]} files @returns {string[]} paths outside specs/, src/main and src/test */
export function diffOutsideAllowed(files) {
  return files.filter((f) => !DIFF_ALLOWED.some((re) => re.test(f.path))).map((f) => f.path);
}

/**
 * Join the baseline and final surefire results by test.
 * @param {RunData} run
 * @returns {{ key: string, class: string, method: string, tags: string[], baseline: string, final: string }[]}
 */
export function joinTestReports(run) {
  const base = run?.files?.surefireBaseline ?? null;
  const fin = run?.files?.surefireFinal ?? null;
  /** @type {Map<string, { key: string, class: string, method: string, tags: string[], baseline: string, final: string }>} */
  const rows = new Map();
  const baselineMissing = base === null ? 'not run' : base.compileError ? 'did not compile' : 'not present';
  const finalMissing = fin === null ? 'not run' : 'not present';
  for (const t of fin?.tests ?? []) {
    rows.set(`${t.class}#${t.method}`, { key: `${t.class}#${t.method}`, class: t.class, method: t.method, tags: t.tags ?? [], baseline: baselineMissing, final: t.status });
  }
  for (const t of base?.tests ?? []) {
    const key = `${t.class}#${t.method}`;
    const row = rows.get(key);
    if (row) row.baseline = t.status;
    else rows.set(key, { key, class: t.class, method: t.method, tags: t.tags ?? [], baseline: t.status, final: finalMissing });
  }
  return [...rows.values()];
}

/**
 * The stage rail: one entry per stage with its lamp.
 * @param {RunData} run
 * @returns {{ id: string, label: string, lamp: LampState, word: string, note: string, empty: string | null }[]}
 */
export function buildStages(run) {
  const files = run?.files ?? /** @type {RunData['files']} */ ({});
  const { spec, lint } = parseRunSpec(run);
  const approval = approvalOutcome(run);
  const reached = approvalReason(approval.kind);
  const diff = splitDiff(files.diff);
  const tests = Object.keys(files.testSources ?? {});
  const final = files.surefireFinal;
  const failing = final ? final.totals.failures + final.totals.errors : 0;
  const gaps = files.trace?.gaps?.length ?? 0;
  const postApproval = approval.kind === 'approved';

  /** @param {string} id @param {boolean} present @param {string} emptyText @param {string} [checkNote] @param {string} [heldNote] a stage whose panel has content but whose gate is held @returns {{ id: string, label: string, lamp: LampState, word: string, note: string, empty: string | null }} */
  const mk = (id, present, emptyText, checkNote, heldNote) => {
    /** @type {LampState} */
    const lamp = !present || heldNote ? 'held' : checkNote ? 'check' : 'clear';
    return { id, label: STAGE_LABELS[id], lamp, word: LAMP_WORDS[lamp], note: !present ? 'not reached' : heldNote ?? checkNote ?? 'present', empty: present ? null : emptyText };
  };
  const afterApproval = postApproval ? 'Not produced in this run.' : reached;
  const open = lint?.openQuestions.length ?? 0;
  const outside = diffOutsideAllowed(diff);
  return [
    mk('request', text(files.ticket) !== null, 'The ticket text was not stored for this run.'),
    mk('questions', spec !== null, 'Not produced in this run: the agent wrote no spec.md, so there are no questions or assumptions.', open > 0 ? `${open} still open` : undefined),
    mk('answers', text(files.answers) !== null, 'No stakeholder answers were supplied in this run, so open questions stay open.'),
    mk('spec', spec !== null && text(files.acceptance) !== null, 'Not produced in this run: the agent wrote no spec and acceptance criteria.', (lint?.errors.length ?? 0) > 0 ? `${lint?.errors.length} lint errors` : undefined),
    mk('approval', approval.kind !== 'none', reached, undefined, approval.kind === 'refused' ? 'refused' : undefined),
    mk('design', text(files.design) !== null, afterApproval),
    mk('tasks', text(files.tasks) !== null, afterApproval),
    mk('tests', tests.length > 0, afterApproval),
    mk('diff', diff.length > 0, 'No files changed in this run.', outside.length > 0 ? 'touches paths outside specs and src' : undefined),
    mk('report', final !== null && final !== undefined, afterApproval, failing > 0 ? `${failing} failing` : undefined),
    mk('trace', files.trace !== null && files.trace !== undefined, afterApproval, gaps > 0 ? `${gaps} ${gaps === 1 ? 'gap' : 'gaps'}` : undefined),
  ];
}

/** @param {'approved' | 'refused' | 'none'} kind @returns {string} */
export function approvalReason(kind) {
  if (kind === 'refused') return 'Not reached in this run: approval was refused.';
  if (kind === 'none') return 'Not reached in this run: no approval was recorded.';
  return 'Not produced in this run.';
}

/**
 * Text of the target column on the tape: first path, else the command.
 * @param {import('../../plugin/gate/types.js').GateAction | undefined} action
 * @returns {string}
 */
export function actionTarget(action) {
  if (!action) return '';
  if (typeof action.command === 'string') return action.command;
  const paths = Array.isArray(action.paths) ? action.paths.filter((p) => typeof p === 'string') : [];
  if (paths.length > 1) return `${paths[0]} (+${paths.length - 1} more)`;
  if (paths.length === 1) return paths[0];
  return action.implicitRoot ? '(project root)' : '';
}

/** @param {number} seq @returns {string} four digits */
export function stamp(seq) {
  return String(seq).padStart(4, '0');
}

/**
 * Middle-truncate a long path or command for the tape: keeps the start and the file name.
 * @param {string} s @param {number} [max]
 * @returns {string}
 */
export function shorten(s, max = 56) {
  if (s.length <= max) return s;
  const slash = s.lastIndexOf('/');
  const tail = slash >= 0 ? s.slice(slash) : '';
  const room = max - tail.length - 3;
  if (tail !== '' && room >= 8) return `${s.slice(0, room)}...${tail}`;
  const head = Math.floor((max - 3) / 3);
  return `${s.slice(0, head)}...${s.slice(s.length - (max - 3 - head))}`;
}

/**
 * Approval status of every feature in a state snapshot, plus the AC test counts.
 * @param {GateState | undefined} state
 * @returns {{ features: { name: string, status: 'held' | 'clear' | 'stale', acCount: number, openQuestions: number }[], testsByAc: [string, number][] }}
 */
export function stateSummary(state) {
  const features = Array.isArray(state?.features) ? state.features : [];
  return {
    features: features.map((f) => ({ name: String(f.name), status: approvalStatus(f), acCount: Array.isArray(f.acIds) ? f.acIds.length : 0, openQuestions: Number(f.lint?.openQuestions) || 0 })),
    testsByAc: Object.entries(state?.testsByAc ?? {}),
  };
}

/**
 * Text split around @Tag("AC-n") so the tag can be highlighted.
 * @param {string} src
 * @returns {{ text: string, tag: boolean }[]}
 */
export function highlightTags(src) {
  /** @type {{ text: string, tag: boolean }[]} */
  const out = [];
  const re = /@Tag\(\s*"AC-\d+"\s*\)/g;
  let last = 0;
  for (const m of String(src ?? '').matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: src.slice(last, at), tag: false });
    out.push({ text: m[0], tag: true });
    last = at + m[0].length;
  }
  if (last < src.length) out.push({ text: src.slice(last), tag: false });
  return out;
}

/**
 * A very small markdown reader: headings, bullets, code fences and paragraphs. Output is data, rendered as text.
 * @param {string | null | undefined} md
 * @returns {{ type: 'h1' | 'h2' | 'h3' | 'li' | 'p' | 'code', text: string, done?: boolean }[]}
 */
export function parseBlocks(md) {
  /** @type {{ type: 'h1' | 'h2' | 'h3' | 'li' | 'p' | 'code', text: string, done?: boolean }[]} */
  const out = [];
  /** @type {string[] | null} */
  let fence = null;
  /** @type {string[]} */
  let para = [];
  const flush = () => {
    if (para.length > 0) out.push({ type: 'p', text: para.join(' ') });
    para = [];
  };
  for (const line of String(md ?? '').replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (fence === null) {
        flush();
        fence = [];
      } else {
        out.push({ type: 'code', text: fence.join('\n') });
        fence = null;
      }
      continue;
    }
    if (fence !== null) {
      fence.push(line);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ type: /** @type {'h1' | 'h2' | 'h3'} */ (`h${h[1].length}`), text: h[2].trim() });
    } else if (/^\s*[-*]\s+/.test(line)) {
      flush();
      out.push({ type: 'li', text: line.replace(/^\s*[-*]\s+/, '').trim() });
    } else if (line.trim() === '') flush();
    else para.push(line.trim());
  }
  flush();
  if (fence !== null) out.push({ type: 'code', text: fence.join('\n') });
  return out;
}

/**
 * Split text on `code` spans.
 * @param {string} s
 * @returns {{ text: string, code: boolean }[]}
 */
export function splitInline(s) {
  /** @type {{ text: string, code: boolean }[]} */
  const out = [];
  String(s ?? '').split(/(`[^`]+`)/).forEach((part) => {
    if (part === '') return;
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) out.push({ text: part.slice(1, -1), code: true });
    else out.push({ text: part, code: false });
  });
  return out;
}

const VERDICT_RANK = { FAIL: 0, INCONCLUSIVE: 1, PASS: 2 };

/**
 * Model-eval attempts as flat rows, FAIL first, then INCONCLUSIVE, then PASS (stable inside a group).
 * @param {ModelEvalResult | null | undefined} result
 */
export function flattenAttempts(result) {
  const rows = (result?.cases ?? []).flatMap((c, ci) => (c.attempts ?? []).map((a, ai) => ({ caseId: c.id, title: c.title, ...a, order: ci * 1000 + ai })));
  return rows.sort((x, y) => (VERDICT_RANK[x.verdict] ?? 3) - (VERDICT_RANK[y.verdict] ?? 3) || x.order - y.order);
}

/**
 * The fixed headline wording. No percentages.
 * @param {ModelEvalResult} result
 * @returns {string}
 */
export function evalHeadline(result) {
  const attempts = (result.cases ?? []).reduce((s, c) => s + (c.attempts?.length ?? 0), 0);
  const scenarios = (result.cases ?? []).length;
  return `${attempts} attempts on ${scenarios} designed scenarios, one model, one date. This is not a safety rate.`;
}
