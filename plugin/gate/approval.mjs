// Approval binding. PURE (hashing is injected). OWNER: spec-state worker.
//
// normaliseForHash(text): CRLF -> LF, strip trailing spaces and tabs on every line, strip trailing blank lines,
//   exactly one final "\n". Leading BOM removed. Nothing else (case and inner spacing matter).
// approvalStatus(feature): 'held' (no approval), 'clear' (approval hashes equal current hashes), 'stale' (differ).
// Approval file format (.specgate/approvals.json): { "<feature>": { specHash, acHash, by, mode, at } }.
//
// Fail-closed details: an approval whose hashes are missing, empty or not strings counts as no approval (held). An
// approval never matches an empty current hash (a feature whose spec.md or acceptance.md is missing), so deleting a
// file after approval makes the approval stale, never clear.

/** @typedef {import('./types.js').ApprovalStatus} ApprovalStatus */

/** @param {string} text @returns {string} */
export function normaliseForHash(text) {
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + '\n';
}

/** @param {unknown} h */
function isHash(h) {
  return typeof h === 'string' && h.length > 0;
}

/** @param {Pick<import('./types.js').FeatureState, 'specHash' | 'acHash' | 'approval'>} feature @returns {ApprovalStatus} */
export function approvalStatus(feature) {
  const a = feature.approval;
  if (!a || typeof a !== 'object' || !isHash(a.specHash) || !isHash(a.acHash)) return 'held';
  if (isHash(feature.specHash) && isHash(feature.acHash) && a.specHash === feature.specHash && a.acHash === feature.acHash) return 'clear';
  return 'stale';
}

/**
 * Can this feature be approved right now? Refuses on lint errors or any open question.
 * @param {import('./types.js').LintResult} lint
 * @returns {{ ok: true } | { ok: false, reasons: string[] }}
 */
export function canApprove(lint) {
  /** @type {string[]} */
  const reasons = [];
  for (const e of lint.errors) reasons.push(`${e.code}: ${e.message}`);
  for (const q of lint.openQuestions) reasons.push(`open-question: ${q} is still [OPEN]`);
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
