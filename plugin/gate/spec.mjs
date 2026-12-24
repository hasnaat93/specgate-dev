// Parsers and lint for spec.md and acceptance.md. PURE. OWNER: spec-state worker. Types: types.d.ts.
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
// starts with "- R-", "- Q-" or "- A-" but does not match). Open questions are listed in `openQuestions`, not errors.

/** @typedef {import('./types.js').ParsedSpec} ParsedSpec */
/** @typedef {import('./types.js').ParsedAcceptance} ParsedAcceptance */
/** @typedef {import('./types.js').LintResult} LintResult */

export const REQUIREMENT_KINDS = ['functional', 'constraint', 'data', 'interface', 'non-functional'];

/** @param {string} text @returns {ParsedSpec} */
export function parseSpec(text) {
  throw new Error('not implemented: parseSpec');
}

/** @param {string} text @returns {ParsedAcceptance} */
export function parseAcceptance(text) {
  throw new Error('not implemented: parseAcceptance');
}

/** @param {string | null} specText @param {string | null} acceptanceText @returns {LintResult} */
export function lintFeature(specText, acceptanceText) {
  throw new Error('not implemented: lintFeature');
}
