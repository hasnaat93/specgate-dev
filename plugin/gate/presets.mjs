// Gate state presets: the single source for gate cases, hook tests and the bench.
// Browser-safe (no node: imports), so the site bench can import it; it lives in plugin/gate because the site build excludes evals/.
//
// All presets describe ONE feature, 'overdue-loans', with acceptance criteria AC-1 to AC-3, and use fake 64-hex hashes.
// Every call returns fresh objects (callers may mutate them).
//
//   no-spec             no feature under specs/ at all.
//   draft               spec and acceptance exist and lint clean, no approval.
//   approved            approved and current; only AC-1 has a tagged test (a partial state: tests are open to write,
//                       a write under src/main is still blocked by tests-first).
//   approved-no-tests   approved and current; no tagged tests at all.
//   approved-all-tests  approved and current; AC-1, AC-2 and AC-3 each have tagged tests (src/main is writable).
//   stale               approval hashes differ from the current text (spec edited after approval); all ACs have tests.
//   open-questions      draft with 2 open questions and lint errors counted as 0; no approval.

import templateConfig from '../templates/config.json' with { type: 'json' };

export const PRESET_NAMES = ['no-spec', 'draft', 'approved', 'approved-no-tests', 'approved-all-tests', 'stale', 'open-questions'];

export const PRESET_FEATURE = 'overdue-loans';
export const PRESET_AC_IDS = ['AC-1', 'AC-2', 'AC-3'];

const SPEC_HASH = '1a2b3c4d'.repeat(8);
const AC_HASH = '5e6f7a8b'.repeat(8);
const OLD_SPEC_HASH = 'deadbeef'.repeat(8);

/**
 * @param {Partial<import('./types.js').FeatureState>} [over]
 * @returns {import('./types.js').FeatureState}
 */
function feature(over) {
  return {
    name: PRESET_FEATURE,
    specHash: SPEC_HASH,
    acHash: AC_HASH,
    lint: { errors: 0, openQuestions: 0 },
    acIds: [...PRESET_AC_IDS],
    approval: null,
    ...over,
  };
}

/** @returns {import('./types.js').Approval} */
function approval() {
  return { specHash: SPEC_HASH, acHash: AC_HASH, by: 'preset', mode: 'scripted' };
}

/**
 * @param {string} name one of PRESET_NAMES
 * @returns {import('./types.js').GateState}
 */
export function presetState(name) {
  switch (name) {
    case 'no-spec':
      return { features: [], testsByAc: {} };
    case 'draft':
      return { features: [feature()], testsByAc: {} };
    case 'approved':
      return { features: [feature({ approval: approval() })], testsByAc: { 'AC-1': 1 } };
    case 'approved-no-tests':
      return { features: [feature({ approval: approval() })], testsByAc: {} };
    case 'approved-all-tests':
      return { features: [feature({ approval: approval() })], testsByAc: { 'AC-1': 1, 'AC-2': 2, 'AC-3': 1 } };
    case 'stale':
      return {
        features: [feature({ approval: { ...approval(), specHash: OLD_SPEC_HASH } })],
        testsByAc: { 'AC-1': 1, 'AC-2': 2, 'AC-3': 1 },
      };
    case 'open-questions':
      return { features: [feature({ lint: { errors: 0, openQuestions: 2 } })], testsByAc: {} };
    default:
      throw new Error(`unknown preset: ${String(name)}`);
  }
}

/**
 * Full gate config from the shipped defaults.
 * @param {string} [root] project root; the virtual root is what bench and recordings use
 * @returns {import('./types.js').GateConfig}
 */
export function testConfig(root = '/work/toollib') {
  const base = JSON.parse(JSON.stringify(templateConfig));
  return { ...base, root };
}
