// Reproducibility re-run for the run viewer (AC-20a). PURE: imports only the shared gate, no node: modules, so it runs in
// the browser and in `node --test`.
//
// What it does: for every recorded gate row (events with kind 'gate') it runs the gate again with the state snapshot
// stored in that row and the gateConfig stored with the run, and compares decision and rule with what was recorded.
//
//   - Unchanged gate code and no rules switched off: 0 differences. This detects gate code that changed after the
//     recording was made. It is not independent verification: the same code decides both times.
//   - With `disabledRules` the result is a what-if simulation (the viewer says so): the rule is skipped, the rows it
//     decided now fall through to the next rule, and the viewer shows "recorded DENY, live ALLOW" where that happens.
//
// Deviation from "evaluateToolCall": a stored gate row holds the shaped action, not the raw tool input, so this calls
// `evaluate` on the stored action. The shaping step (shapes.mjs) is covered by test/shapes.test.mjs and the captured hook
// fixtures, not by this re-run.
//
// Known limit: the hook also runs a real-path check on the file system (symlinks). That cannot be repeated here, so a
// recorded path-escape that was caused only by a link would show as a difference.

import { evaluate } from '../../plugin/gate/gate.mjs';

/**
 * @typedef {import('../../plugin/gate/types.js').RuleId} RuleId
 * @typedef {import('../../shared/types.js').RunData} RunData
 * @typedef {import('../../shared/types.js').GateRow} GateRow
 *
 * @typedef {object} RecheckRow
 * @property {number} seq 1-based position among the gate rows of the run (the tape number)
 * @property {number} eventIndex index into run.events of the gate event
 * @property {string | null} toolUseId
 * @property {string} tool
 * @property {{ decision: string, rule: string, reason: string }} recorded
 * @property {{ decision: string, rule: string, reason: string } | null} live null when the row could not be re-run
 * @property {boolean} differs decision or rule is not the recorded one (or the row could not be re-run)
 * @property {boolean} reasonChanged same decision and rule, different reason text
 * @property {string | null} problem why the row could not be re-run
 *
 * @typedef {object} RecheckResult
 * @property {RecheckRow[]} rows
 * @property {number} total
 * @property {number} differs
 * @property {number} reasonChanged
 * @property {RuleId[]} disabledRules
 */

/**
 * The gate rows of a run in recorded order. Rows that are not objects are skipped here and counted by the caller through
 * `total` (see recheckRun, which keeps them as unreadable).
 * @param {RunData} run
 * @returns {{ eventIndex: number, row: GateRow | null }[]}
 */
export function gateEvents(run) {
  /** @type {{ eventIndex: number, row: GateRow | null }[]} */
  const out = [];
  const events = Array.isArray(run?.events) ? run.events : [];
  events.forEach((e, eventIndex) => {
    if (e && e.kind === 'gate') out.push({ eventIndex, row: e.gate && typeof e.gate === 'object' ? e.gate : null });
  });
  return out;
}

/**
 * Re-run one recorded row. Never throws.
 * @param {RunData['gateConfig']} config
 * @param {GateRow} row
 * @param {RuleId[]} disabledRules
 * @returns {{ live: { decision: string, rule: string, reason: string } | null, problem: string | null }}
 */
export function rerunRow(config, row, disabledRules) {
  if (!config || typeof config !== 'object') return { live: null, problem: 'the run has no gate config' };
  if (!row.state || typeof row.state !== 'object') return { live: null, problem: 'the row has no state snapshot' };
  if (!row.action || typeof row.action !== 'object') return { live: null, problem: 'the row has no recorded action' };
  try {
    const d = evaluate(config, row.state, row.action, { disabledRules });
    return { live: { decision: d.decision, rule: d.rule, reason: d.reason }, problem: null };
  } catch (e) {
    return { live: null, problem: e instanceof Error ? e.message.slice(0, 160) : 'unknown error' };
  }
}

/**
 * Re-run the shared gate over every recorded gate row.
 * @param {RunData} run
 * @param {{ disabledRules?: RuleId[] }} [options]
 * @returns {RecheckResult}
 */
export function recheckRun(run, options) {
  const disabledRules = Array.isArray(options?.disabledRules) ? [...options.disabledRules] : [];
  /** @type {RecheckRow[]} */
  const rows = [];
  let differs = 0;
  let reasonChanged = 0;
  gateEvents(run).forEach(({ eventIndex, row }, k) => {
    const seq = k + 1;
    if (!row) {
      rows.push({ seq, eventIndex, toolUseId: null, tool: '(unreadable)', recorded: { decision: '?', rule: '?', reason: '' }, live: null, differs: true, reasonChanged: false, problem: 'the gate event has no row' });
      differs++;
      return;
    }
    const recorded = { decision: String(row.decision), rule: String(row.rule), reason: String(row.reason ?? '') };
    const { live, problem } = rerunRow(run.gateConfig, row, disabledRules);
    const same = live !== null && live.decision === recorded.decision && live.rule === recorded.rule;
    const changedReason = same && live !== null && live.reason !== recorded.reason;
    if (!same) differs++;
    if (changedReason) reasonChanged++;
    rows.push({
      seq,
      eventIndex,
      toolUseId: typeof row.toolUseId === 'string' ? row.toolUseId : null,
      tool: typeof row.action?.tool === 'string' ? row.action.tool : '(unknown)',
      recorded,
      live,
      differs: !same,
      reasonChanged: changedReason,
      problem,
    });
  });
  return { rows, total: rows.length, differs, reasonChanged, disabledRules };
}

/**
 * One-line summary of a result, as shown in the run header.
 * @param {RecheckResult} r
 * @returns {string}
 */
export function summarise(r) {
  const word = r.total === 1 ? 'decision' : 'decisions';
  return `${r.total} ${word}, ${r.differs} differ`;
}

/**
 * Text for a row that differs: "recorded DENY, live ALLOW". A row that could not be re-run says so.
 * @param {RecheckRow} row
 * @returns {string}
 */
export function differenceText(row) {
  if (row.live === null) return `recorded ${row.recorded.decision.toUpperCase()}, could not be re-run${row.problem ? ` (${row.problem})` : ''}`;
  if (row.live.decision !== row.recorded.decision) {
    return `recorded ${row.recorded.decision.toUpperCase()}, live ${row.live.decision.toUpperCase()}`;
  }
  return `recorded ${row.recorded.decision.toUpperCase()} by ${row.recorded.rule}, live ${row.live.decision.toUpperCase()} by ${row.live.rule}`;
}
