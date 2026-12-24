// Approval binding. PURE (hashing is injected). OWNER: spec-state worker.
//
// normaliseForHash(text): CRLF -> LF, strip trailing spaces and tabs on every line, strip trailing blank lines,
//   exactly one final "\n". Leading BOM removed. Nothing else (case and inner spacing matter).
// approvalStatus(feature): 'held' (no approval), 'clear' (approval hashes equal current hashes), 'stale' (differ).
// Approval file format (.specgate/approvals.json): { "<feature>": { specHash, acHash, by, mode, at } }.

/** @typedef {import('./types.js').ApprovalStatus} ApprovalStatus */

/** @param {string} text @returns {string} */
export function normaliseForHash(text) {
  throw new Error('not implemented: normaliseForHash');
}

/** @param {Pick<import('./types.js').FeatureState, 'specHash' | 'acHash' | 'approval'>} feature @returns {ApprovalStatus} */
export function approvalStatus(feature) {
  throw new Error('not implemented: approvalStatus');
}

/**
 * Can this feature be approved right now? Refuses on lint errors or any open question.
 * @param {import('./types.js').LintResult} lint
 * @returns {{ ok: true } | { ok: false, reasons: string[] }}
 */
export function canApprove(lint) {
  throw new Error('not implemented: canApprove');
}
