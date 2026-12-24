// stream-json parser and event hash chain. PURE. OWNER: recorder-modules worker.
//
// parseStream(lines, { phase, startIndex }): each line is one JSON event from `claude -p --output-format stream-json --verbose`.
//   Returns { events: RunEvent[] without prev/hash, endReason, usage, costUsd, numTurns, sessionless: true }.
//   Mapping: assistant text blocks -> assistant_text; tool_use blocks -> tool_use; user tool_result blocks -> tool_result
//   (a result whose text starts with "PreToolUse:" hook error is still a tool_result with isError true; the gate event
//   comes from the audit log, not from here); subagent tool calls (parent_tool_use_id set) -> kind 'subagent' wrapper
//   fields tool/input; Stop-hook feedback -> stop_gate. OMITTED (never stored): system init, thinking blocks,
//   rate-limit events. tool_result output is truncated at 4000 chars with truncated: true.
//   endReason from the final `result` event: subtype success -> completed; error_max_budget_usd -> budget;
//   error_max_turns -> turns; timeout is set by the caller. No result event at all -> 'timeout' unless told otherwise.
// chainEvents(events): fills `prev` and `hash` AFTER scrubbing (sha256 of canonical JSON of the event without `hash`,
//   keys sorted). Returns new array. verifyChain(events) -> { ok, brokenAt? }.

/** @param {string[]} lines @param {{ phase: string, startIndex?: number }} opts */
export function parseStream(lines, opts) {
  throw new Error('not implemented: parseStream');
}

/** @param {Omit<import('../shared/types.js').RunEvent, 'prev' | 'hash'>[]} events @returns {import('../shared/types.js').RunEvent[]} */
export function chainEvents(events) {
  throw new Error('not implemented: chainEvents');
}

/** @param {import('../shared/types.js').RunEvent[]} events @returns {{ ok: boolean, brokenAt?: number }} */
export function verifyChain(events) {
  throw new Error('not implemented: verifyChain');
}

/** Canonical JSON: keys sorted at every level. @param {unknown} value @returns {string} */
export function canonicalJson(value) {
  throw new Error('not implemented: canonicalJson');
}
