// INDEPENDENT feature-state derivation (AC-20b). OWNER: recorder-modules worker.
// MUST NOT import plugin/gate/state.mjs, spec.mjs, approval.mjs or hash.mjs: it re-implements parsing, normalisation and
// hashing on its own (use node:crypto directly) so that a bug in the gate's loader shows up as a mismatch.
// deriveState(workspaceDir): GateState-shaped result { features: [...], testsByAc } read from the real workspace.
// compareStates(a, b): { equal: boolean, differences: string[] } comparing hashes, lint counts, acIds, approval and testsByAc.

/** @param {string} workspaceDir @returns {import('../plugin/gate/types.js').GateState} */
export function deriveState(workspaceDir) {
  throw new Error('not implemented: deriveState');
}

/** @param {import('../plugin/gate/types.js').GateState} a @param {import('../plugin/gate/types.js').GateState} b @returns {{ equal: boolean, differences: string[] }} */
export function compareStates(a, b) {
  throw new Error('not implemented: compareStates');
}
