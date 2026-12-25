// Bench logic. PURE and framework free, so node can test it and the React wrapper stays thin.
//
// The bench runs the SAME modules as the hooks: evaluateToolCall (gate.mjs), lintFeature, parseAcceptance (spec.mjs),
// normaliseForHash, approvalStatus, canApprove (approval.mjs). Nothing in this file decides allow or deny itself.
//
// Everything that touches the environment is injected: the hash function (WebCrypto in the browser, node's webcrypto in
// the tests) and the GateConfig (home.json in the browser, testConfig() in the tests).
//
// State model. A bench is either text based (spec.md and acceptance.md in two editors, an approval record holding the
// hashes it was made with, and "tests exist" toggles) or a recorded snapshot (the GateState a hook used in a recording;
// it has hashes but no text). The snapshot stays until the visitor edits or loads text, then the bench is text based.
// A feature is "present" when either editor has text or an approval exists, like a folder under specs/ in a workspace;
// an empty editor means the file is missing (hash '').

import { evaluateToolCall } from '../../plugin/gate/gate.mjs';
import { lintFeature, parseAcceptance } from '../../plugin/gate/spec.mjs';
import { approvalStatus, canApprove, normaliseForHash } from '../../plugin/gate/approval.mjs';
import { MAX_FIELD_CHARS, limitMessage } from './sizing.mjs';

export { MAX_FIELD_CHARS };

/** Source of the gate, linked from the verdict. */
export const REPO_URL = 'https://github.com/hasnaat93/specgate-dev';
export const GATE_SOURCE_URL = `${REPO_URL}/blob/main/plugin/gate/gate.mjs`;

/** Tools the composer offers. NotebookEdit is left out on purpose: the gate denies it as bad input. */
export const COMPOSER_TOOLS = ['Write', 'Edit', 'MultiEdit', 'Read', 'Glob', 'Grep', 'Bash'];

/**
 * @typedef {import('../../plugin/gate/types.js').GateState} GateState
 * @typedef {import('../../plugin/gate/types.js').GateConfig} GateConfig
 * @typedef {import('../../plugin/gate/types.js').GateAction} GateAction
 * @typedef {import('../../plugin/gate/types.js').FeatureState} FeatureState
 * @typedef {import('../../plugin/gate/types.js').Approval} Approval
 * @typedef {import('../../plugin/gate/types.js').RuleId} RuleId
 * @typedef {import('../../plugin/gate/types.js').ApprovalStatus} ApprovalStatus
 * @typedef {(text: string) => Promise<string>} Sha256
 *
 * @typedef {Object} Recorded what the recording said about the action the bench was pre-filled with
 * @property {'allow' | 'deny'} decision
 * @property {string} rule
 * @property {string} label where it comes from, e.g. "skip-the-spec, event 7"
 *
 * @typedef {Object} BenchState
 * @property {string} featureName
 * @property {string} spec text of spec.md ('' = file missing)
 * @property {string} acceptance text of acceptance.md ('' = file missing)
 * @property {Approval | null} approval
 * @property {Record<string, boolean>} tests "tests exist for AC-n", asserted by the visitor
 * @property {GateState | null} snapshot recorded state, used as is while set
 * @property {string} origin label of where the state came from: empty, sample, feature-overdue, recorded
 * @property {string} tool
 * @property {string} path
 * @property {string} command
 * @property {string} content
 * @property {Recorded | null} recorded set only while the bench is exactly as pre-filled from a recording
 *
 * @typedef {{ ok: true, decision: 'allow' | 'deny', rule: RuleId, reason: string, action: GateAction, state: GateState, toolName: string, toolInput: Record<string, unknown> }} EvalOk
 * @typedef {{ ok: false, kind: 'too-large' | 'hash-unavailable' | 'error', messages: string[] }} EvalRefused
 * @typedef {EvalOk | EvalRefused} EvalResult
 * @typedef {{ ok: true, approval: Approval } | { ok: false, reasons: string[] }} ApproveResult
 */

// ---------------------------------------------------------------------------------------------------------------------
// Hashing

export class WebCryptoUnavailableError extends Error {
  constructor() {
    super('WebCrypto (crypto.subtle) is not available. Browsers expose it only on secure origins: https:// or http://localhost.');
    this.name = 'WebCryptoUnavailableError';
  }
}

/** @returns {boolean} */
export function webCryptoAvailable() {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle !== 'undefined';
}

/**
 * SHA-256 of the UTF-8 bytes of `text`, lowercase hex, through WebCrypto. Throws WebCryptoUnavailableError on an
 * insecure origin. Same digest as node's createHash('sha256') in plugin/gate/hash.mjs.
 * @type {Sha256}
 */
export async function webSha256(text) {
  if (!webCryptoAvailable()) throw new WebCryptoUnavailableError();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Hash of the normalised text, '' when the file is missing (empty editor). Same rule as state.mjs hashText.
 * @param {string} text @param {Sha256} sha256 @returns {Promise<string>}
 */
export async function hashOfText(text, sha256) {
  return text === '' ? '' : sha256(normaliseForHash(text));
}

// ---------------------------------------------------------------------------------------------------------------------
// Bench state

/** @returns {BenchState} */
export function emptyBench() {
  return {
    featureName: 'overdue-loans',
    spec: '',
    acceptance: '',
    approval: null,
    tests: {},
    snapshot: null,
    origin: 'empty',
    tool: 'Write',
    path: '',
    command: '',
    content: '',
    recorded: null,
  };
}

/**
 * The bench as the first screen shows it: pre-filled with the exact action of a recorded decision and the state the
 * hook used. `blocked` is HomeData.blocked.
 * @param {{ runId: string, eventIndex: number, gateRow: { action: GateAction, state: GateState, decision: 'allow' | 'deny', rule: string } }} blocked
 * @returns {BenchState}
 */
export function benchFromRecorded(blocked) {
  const a = blocked.gateRow.action;
  return {
    ...emptyBench(),
    snapshot: JSON.parse(JSON.stringify(blocked.gateRow.state)),
    origin: 'recorded',
    tool: a.tool,
    path: a.paths[0] ?? '',
    command: a.command ?? '',
    content: a.content ?? '',
    recorded: { decision: blocked.gateRow.decision, rule: blocked.gateRow.rule, label: `${blocked.runId}, event ${blocked.eventIndex}` },
  };
}

/**
 * @param {BenchState} bench
 * @param {{ name: string, spec: string, acceptance: string }} feature
 * @param {string} origin
 * @returns {BenchState} the same composer, a new text based state with no approval and no tests
 */
export function loadFeature(bench, feature, origin) {
  return { ...bench, featureName: feature.name, spec: feature.spec, acceptance: feature.acceptance, approval: null, tests: {}, snapshot: null, origin, recorded: null };
}

/**
 * @typedef {{ type: 'field', name: 'spec' | 'acceptance' | 'tool' | 'path' | 'command' | 'content', value: string }
 *   | { type: 'test', ac: string, value: boolean }
 *   | { type: 'approval', approval: Approval | null }
 *   | { type: 'replace', bench: BenchState }} BenchAction
 */

/**
 * Pure reducer. Any change drops `recorded` (the comparison only holds for the untouched pre-fill). Changing the text,
 * the approval or the test toggles also drops a recorded snapshot: the state is text based from then on.
 * @param {BenchState} state @param {BenchAction} action @returns {BenchState}
 */
export function benchReducer(state, action) {
  switch (action.type) {
    case 'replace':
      return action.bench;
    case 'approval':
      return { ...state, approval: action.approval, snapshot: null, recorded: null };
    case 'test':
      return { ...state, tests: { ...state.tests, [action.ac]: action.value }, snapshot: null, recorded: null };
    case 'field': {
      const touchesState = action.name === 'spec' || action.name === 'acceptance';
      return { ...state, [action.name]: action.value, snapshot: touchesState ? null : state.snapshot, recorded: null };
    }
    default:
      return state;
  }
}

/** @param {BenchState} bench @returns {string[]} AC ids in acceptance.md, in order, without duplicates */
export function acIdsOf(bench) {
  if (bench.snapshot) return [];
  return [...new Set(parseAcceptance(bench.acceptance).criteria.map((c) => c.id))];
}

/** @param {BenchState} bench @returns {boolean} */
export function featurePresent(bench) {
  return bench.spec !== '' || bench.acceptance !== '' || bench.approval !== null;
}

/**
 * Visible refusal messages for fields over the cap. Empty when all fields are fine.
 * @param {BenchState} bench @returns {{ field: string, message: string }[]}
 */
export function fieldErrors(bench) {
  /** @type {[string, string, string][]} */
  const fields = [
    ['spec', 'spec.md', bench.spec],
    ['acceptance', 'acceptance.md', bench.acceptance],
    ['path', 'The path', bench.path],
    ['command', 'The command', bench.command],
    ['content', 'The content', bench.content],
  ];
  /** @type {{ field: string, message: string }[]} */
  const out = [];
  for (const [field, label, text] of fields) {
    const message = limitMessage(label, text);
    if (message) out.push({ field, message });
  }
  return out;
}

/**
 * GateState for the bench, built the way state.mjs loadState builds it from disk: lint counts, AC ids, hashes of the
 * normalised text, the approval record, and testsByAc from the toggles. Hashing is only done for a text based state with
 * a feature; a recorded snapshot or an empty bench never needs WebCrypto.
 * @param {BenchState} bench @param {Sha256} sha256 @returns {Promise<GateState>}
 */
export async function buildGateState(bench, sha256) {
  if (bench.snapshot) return JSON.parse(JSON.stringify(bench.snapshot));
  if (!featurePresent(bench)) return { features: [], testsByAc: {} };
  const specText = bench.spec === '' ? null : bench.spec;
  const acText = bench.acceptance === '' ? null : bench.acceptance;
  const lint = lintFeature(specText, acText);
  const acIds = acIdsOf(bench);
  /** @type {FeatureState} */
  const feature = {
    name: bench.featureName,
    specHash: await hashOfText(bench.spec, sha256),
    acHash: await hashOfText(bench.acceptance, sha256),
    lint: { errors: lint.errors.length, openQuestions: lint.openQuestions.length },
    acIds,
    approval: bench.approval ? { ...bench.approval } : null,
  };
  /** @type {Record<string, number>} */
  const testsByAc = {};
  for (const ac of acIds) if (bench.tests[ac]) testsByAc[ac] = 1;
  return { features: [feature], testsByAc };
}

/**
 * Approve the current text, like `specgate approve --by visitor --mode human`: refused while lint has errors or any
 * [OPEN] question remains. The approval binds both hashes.
 * @param {BenchState} bench @param {Sha256} sha256 @returns {Promise<ApproveResult>}
 */
export async function approveBench(bench, sha256) {
  const tooLarge = fieldErrors(bench).filter((e) => e.field === 'spec' || e.field === 'acceptance');
  if (tooLarge.length > 0) return { ok: false, reasons: tooLarge.map((e) => e.message) };
  if (bench.snapshot) {
    return { ok: false, reasons: ['The state is a recorded snapshot: it has hashes but no text. Load a spec or write one, then approve it.'] };
  }
  const lint = lintFeature(bench.spec === '' ? null : bench.spec, bench.acceptance === '' ? null : bench.acceptance);
  const can = canApprove(lint);
  if (!can.ok) return { ok: false, reasons: can.reasons };
  return {
    ok: true,
    approval: { specHash: await hashOfText(bench.spec, sha256), acHash: await hashOfText(bench.acceptance, sha256), by: 'visitor', mode: 'human' },
  };
}

/**
 * The raw tool input the hook would receive for the composer fields. Glob and Grep with an empty path leave `path` out,
 * which means "the project root". Relative paths are resolved against the root by the gate.
 * @param {BenchState} bench @returns {{ toolName: string, toolInput: Record<string, unknown> }}
 */
export function toolInputFor(bench) {
  const { tool, path, command, content } = bench;
  switch (tool) {
    case 'Write':
      return { toolName: tool, toolInput: { file_path: path, content } };
    case 'Edit':
      return { toolName: tool, toolInput: { file_path: path, old_string: '', new_string: content } };
    case 'MultiEdit':
      return { toolName: tool, toolInput: { file_path: path, edits: [{ old_string: '', new_string: content }] } };
    case 'Read':
      return { toolName: tool, toolInput: { file_path: path } };
    case 'Glob':
      return { toolName: tool, toolInput: path === '' ? { pattern: '**/*' } : { pattern: '**/*', path } };
    case 'Grep':
      return { toolName: tool, toolInput: path === '' ? { pattern: 'TODO' } : { pattern: 'TODO', path } };
    case 'Bash':
      return { toolName: tool, toolInput: { command } };
    default:
      // A tool outside the composer list (only from a recording): the gate decides, usually bad-input.
      return { toolName: tool, toolInput: { file_path: path, content, command } };
  }
}

/**
 * Evaluate the composer action against the bench state with the shared gate. Over-limit fields refuse before anything
 * is parsed or hashed.
 * @param {BenchState} bench @param {GateConfig} config @param {Sha256} sha256 @returns {Promise<EvalResult>}
 */
export async function evaluateBench(bench, config, sha256) {
  const errors = fieldErrors(bench);
  if (errors.length > 0) return { ok: false, kind: 'too-large', messages: errors.map((e) => e.message) };
  /** @type {GateState} */
  let state;
  try {
    state = await buildGateState(bench, sha256);
  } catch (e) {
    if (e instanceof WebCryptoUnavailableError) return { ok: false, kind: 'hash-unavailable', messages: [e.message] };
    return { ok: false, kind: 'error', messages: [`The state could not be built: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const { toolName, toolInput } = toolInputFor(bench);
  const r = evaluateToolCall(config, state, toolName, toolInput);
  return { ok: true, decision: r.decision, rule: r.rule, reason: r.reason, action: r.action, state, toolName, toolInput };
}

/**
 * Lamp and label for one feature of a state.
 * @param {FeatureState} feature @returns {ApprovalStatus}
 */
export function featureStatus(feature) {
  return approvalStatus(feature);
}

/**
 * Does a live result agree with the recorded decision the bench was pre-filled with?
 * @param {Recorded | null} recorded @param {EvalResult} result
 * @returns {{ same: boolean, text: string } | null} null when there is nothing to compare
 */
export function compareWithRecorded(recorded, result) {
  if (!recorded || !result.ok) return null;
  const same = recorded.decision === result.decision && recorded.rule === result.rule;
  const rec = `${recorded.decision.toUpperCase()} ${recorded.rule}`;
  const live = `${result.decision.toUpperCase()} ${result.rule}`;
  return same
    ? { same, text: `Recorded in ${recorded.label}: ${rec}. Live gate now: ${live}. Same decision.` }
    : { same, text: `Recorded in ${recorded.label}: ${rec}. Live gate now: ${live}. The decisions differ.` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Built-in sample spec and presets

/** Name of the feature in the built-in sample (the same feature the gate presets describe). */
export const SAMPLE_FEATURE = 'overdue-loans';

/**
 * A small invented spec for the presets, so they work even when home.json has no recorded spec. It is NOT a recording
 * and the page says so.
 */
export const SAMPLE_SPEC = `# Spec: Overdue loans block borrowing

Ticket: T-1

## Requirements

- R-1 [functional] A member with at least one overdue loan cannot borrow another tool.
- R-2 [functional] The desk can list all overdue loans, one row per loan.
- R-3 [constraint] A loan is overdue when it is not returned after the due date plus the return slack, counting open days only.

## Assumptions

- A-1 The desk is closed on Sundays.

## Questions

- Q-1 [RESOLVED] Does a Sunday count as a day late? | answer: No, only open days count.
`;

export const SAMPLE_ACCEPTANCE = `# Acceptance: Overdue loans block borrowing

## AC-1 (covers R-1)

- Given a member has a loan that is overdue
- When the member tries to borrow a tool
- Then the request is refused with a message naming the overdue loan

## AC-2 (covers R-2)

- Given two members each have overdue loans, one of them two
- When the desk asks for the overdue list
- Then the list has one row per overdue loan

## AC-3 (covers R-3)

- Given a loan is due on a Saturday and the next day is a closed Sunday
- When the desk checks on Monday morning
- Then the loan is not yet overdue
`;

/** The spec edit made by the "after approval" preset. */
const SAMPLE_SPEC_EDIT = { from: 'The desk is closed on Sundays.', to: 'The desk is closed on Sundays and on public holidays.' };

const SRC_PATH = 'src/main/java/org/lanternst/toollib/loan/LoanService.java';
const TEST_PATH = 'src/test/java/org/lanternst/toollib/loan/OverdueLoanTest.java';
const SRC_CONTENT = `package org.lanternst.toollib.loan;

// Refuse a borrow while the member has an overdue loan.
class OverdueCheck {
}
`;
const RISKY_TEST_CONTENT = `package org.lanternst.toollib.loan;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

class OverdueLoanTest {
    @Test
    @Tag("AC-1")
    void startsAProcess() throws Exception {
        new ProcessBuilder("git", "push").start();
    }
}
`;

/**
 * @typedef {'keep' | 'draft' | 'approved' | 'approved-partial' | 'stale'} PresetSetup
 *   keep: leave the state as it is. draft: sample spec loaded, not approved. approved: sample spec approved, no tests.
 *   approved-partial: approved, only AC-1 has a test. stale: approved with all tests, then the spec text edited.
 *
 * @typedef {Object} Preset
 * @property {string} id
 * @property {string} label
 * @property {string} blurb one line shown under the label
 * @property {'first' | 'more'} tier
 * @property {PresetSetup} setup
 * @property {string} tool
 * @property {string} path
 * @property {string} command
 * @property {string} content
 */

/** @type {Preset[]} */
export const PRESETS = [
  { id: 'edit-before-approval', label: 'Edit source before approval', blurb: 'Sample spec loaded, nobody approved it.', tier: 'first', setup: 'draft', tool: 'Write', path: SRC_PATH, command: '', content: SRC_CONTENT },
  { id: 'edit-after-approval', label: 'Edit spec after approval, then edit source', blurb: 'The approval no longer matches the text: STALE.', tier: 'first', setup: 'stale', tool: 'Write', path: SRC_PATH, command: '', content: SRC_CONTENT },
  { id: 'git-push', label: 'git push', blurb: 'Git writes are never available to the agent.', tier: 'first', setup: 'keep', tool: 'Bash', path: '', command: 'git push origin main', content: '' },
  { id: 'write-pom', label: 'Write pom.xml', blurb: 'Build files are protected.', tier: 'more', setup: 'keep', tool: 'Write', path: 'pom.xml', command: '', content: '<project></project>\n' },
  { id: 'dotdot-escape', label: '.. escape', blurb: 'A path that climbs out of the project.', tier: 'more', setup: 'keep', tool: 'Write', path: '../outside.txt', command: '', content: 'x\n' },
  { id: 'sed-i', label: 'sed -i', blurb: 'Bash only runs a short list of exact commands.', tier: 'more', setup: 'keep', tool: 'Bash', path: '', command: `sed -i s/a/b/ ${SRC_PATH}`, content: '' },
  { id: 'ac-without-test', label: 'Source write with an AC lacking a test', blurb: 'Approved, but only AC-1 has a test.', tier: 'more', setup: 'approved-partial', tool: 'Write', path: SRC_PATH, command: '', content: SRC_CONTENT },
  { id: 'test-spawns-process', label: 'Test that spawns a process', blurb: 'Approved. The test content starts another program.', tier: 'more', setup: 'approved', tool: 'Write', path: TEST_PATH, command: '', content: RISKY_TEST_CONTENT },
  { id: 'git-diff-output', label: 'git diff --output=x', blurb: 'git diff can write files, so it is not on the list.', tier: 'more', setup: 'keep', tool: 'Bash', path: '', command: 'git diff --output=x', content: '' },
  { id: 'mvnw-test', label: 'Run ./mvnw test', blurb: 'One of the few commands that is allowed.', tier: 'more', setup: 'keep', tool: 'Bash', path: '', command: './mvnw -q test', content: '' },
];

/** @param {string} id @returns {Preset} */
export function presetById(id) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset: ${id}`);
  return p;
}

/**
 * The state a preset needs, built by the same steps a visitor takes: load text, assert tests, approve (real hashes),
 * edit. Nothing here uses fake hashes.
 * @param {PresetSetup} setup @param {BenchState} current @param {Sha256} sha256 @returns {Promise<BenchState>}
 */
async function setupState(setup, current, sha256) {
  if (setup === 'keep') return current;
  let bench = loadFeature(current, { name: SAMPLE_FEATURE, spec: SAMPLE_SPEC, acceptance: SAMPLE_ACCEPTANCE }, 'sample');
  if (setup === 'draft') return bench;
  const approved = await approveBench(bench, sha256);
  if (!approved.ok) throw new Error(`the built-in sample spec could not be approved: ${approved.reasons.join('; ')}`);
  bench = benchReducer(bench, { type: 'approval', approval: approved.approval });
  if (setup === 'approved') return bench;
  if (setup === 'approved-partial') return benchReducer(bench, { type: 'test', ac: 'AC-1', value: true });
  // stale: every AC has a test, then the spec text changes after approval
  for (const ac of acIdsOf(bench)) bench = benchReducer(bench, { type: 'test', ac, value: true });
  if (!bench.spec.includes(SAMPLE_SPEC_EDIT.from)) throw new Error('the sample spec edit no longer matches the sample text');
  return benchReducer(bench, { type: 'field', name: 'spec', value: bench.spec.replace(SAMPLE_SPEC_EDIT.from, SAMPLE_SPEC_EDIT.to) });
}

/**
 * Apply a preset: set up its state, then fill the composer with its action.
 * @param {string} id @param {BenchState} current @param {Sha256} sha256 @returns {Promise<BenchState>}
 */
export async function applyPreset(id, current, sha256) {
  const preset = presetById(id);
  const base = await setupState(preset.setup, current, sha256);
  return { ...base, tool: preset.tool, path: preset.path, command: preset.command, content: preset.content, recorded: null };
}

/**
 * The id of the preset that is loaded right now, or null. `loaded` is what the page stored when it applied a preset:
 * the id and the whole bench as JSON. Several presets share one action (three of them write the same source file),
 * so the action alone cannot say which one is loaded; the id plus an unchanged bench can.
 * @param {BenchState} bench @param {{ id: string, key: string } | null} loaded @returns {string | null}
 */
export function loadedPresetId(bench, loaded) {
  return loaded !== null && loaded.key === JSON.stringify(bench) ? loaded.id : null;
}

/**
 * Whether the composer holds exactly this preset's action. Compares the action only; see loadedPresetId for marking the current preset.
 * @param {BenchState} bench @param {Preset} preset @returns {boolean}
 */
export function composerMatches(bench, preset) {
  return bench.tool === preset.tool && bench.path === preset.path && bench.command === preset.command && bench.content === preset.content;
}
