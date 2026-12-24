// The gate. PURE: no fs, no crypto. Runs in Node (hooks) and in the browser (bench, viewer).
// OWNER: gate-core worker. Spec: plan 3.4 (rule order, first match wins). Rule catalogue: rules.mjs. Types: types.d.ts.

import { RULES } from './rules.mjs';
import { toAction } from './shapes.mjs';

export { RULES };

/**
 * Decide one normalised action.
 * @param {import('./types.js').GateConfig} config
 * @param {import('./types.js').GateState} state
 * @param {import('./types.js').GateAction} action
 * @param {import('./types.js').EvalOptions} [options]
 * @returns {import('./types.js').GateDecision}
 */
export function evaluate(config, state, action, options) {
  throw new Error('not implemented: evaluate');
}

/**
 * Convenience used by the hook, the bench, the viewer and the gate cases: raw tool call in, decision out.
 * Never throws: any internal error becomes { decision: 'deny', rule: 'bad-input' }.
 * @param {import('./types.js').GateConfig} config
 * @param {import('./types.js').GateState} state
 * @param {unknown} toolName
 * @param {unknown} toolInput
 * @param {import('./types.js').EvalOptions} [options]
 * @returns {{ action: import('./types.js').GateAction } & import('./types.js').GateDecision}
 */
export function evaluateToolCall(config, state, toolName, toolInput, options) {
  const shaped = toAction(toolName, toolInput);
  return { action: shaped.action, ...evaluate(config, state, shaped.action, options) };
}
