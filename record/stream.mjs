// stream-json parser and event hash chain. PURE. OWNER: recorder-modules worker.
//
// parseStream(lines, { phase, startIndex, endReasonIfNoResult }): each line is one JSON event from
// `claude -p --output-format stream-json --verbose`. Returns
//   { events (RunEvent without prev/hash), endReason, usage, costUsd, numTurns, durationMs, omittedCounts, endNote? }.
//
// Mapping, from real probe output of the CLI (see needsFromLead in the worker report for what is still unverified):
//   assistant text block              -> assistant_text
//   assistant tool_use block          -> tool_use   (de-duplicated by tool_use id)
//   user tool_result block            -> tool_result (isError from is_error; a text that starts with "PreToolUse:" is an
//                                        error too; output truncated at 4000 chars with truncated: true; the gate event
//                                        itself comes from the audit log, not from here)
//   user message with hook_feedback.event "Stop", or text starting "Stop hook feedback" -> stop_gate { blocked: true }
//   any event with parent_tool_use_id (a subagent) -> kind 'subagent': a tool call has `tool` and `input`, a tool result
//                                        has `output` and `isError`, text (the prompt it was given, or its words) has `text`
// OMITTED, never stored: system events (init, task_*, notification, thinking_tokens, ...), thinking and redacted_thinking
// blocks, rate_limit_event, and other user text that is not Stop-hook feedback (skill bodies injected by the CLI). Their
// counts are returned in `omittedCounts` so the manifest can say what was left out.
// Unknown event types are skipped, never an error; a line that is not JSON is counted under `unparsable`.
//
// endReason from the final `result` event: subtype "success" -> completed; "error_max_budget_usd" -> budget;
// "error_max_turns" -> turns. Anything else is not mapped, including "success" with is_error true (how the CLI reports an
// API failure): endReason becomes "timeout" (the phase did not finish) and `endNote` says why, so it is never
// reported as a clean finish. No result event at all -> endReasonIfNoResult
// (default "timeout"); the orchestrator passes "turns" when it aborted the phase itself.
//
// chainEvents(events): fills `prev` and `hash` AFTER scrubbing. hash = sha256 of canonicalJson(event without `hash`),
//   and the event includes its own `prev`, which is the previous event's `hash` (64 zeros for the first). Keys sorted at
//   every level, `undefined` values dropped (as JSON does), so the chain survives JSON.stringify then JSON.parse.
// verifyChain(events) -> { ok, brokenAt? } (brokenAt: index of the first event that fails). It detects an edited,
//   deleted, inserted or reordered event, except that cutting events off the END cannot be seen from the chain alone.

import { createHash } from 'node:crypto';

export const OUTPUT_CAP = 4000;
const ZERO_HASH = '0'.repeat(64);

/** @param {unknown} value @returns {string} */
export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

/** @param {any} v @returns {any} */
function sortKeys(v) {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : sortKeys(x)));
  if (v && typeof v === 'object') {
    if (typeof v.toJSON === 'function') return sortKeys(v.toJSON());
    /** @type {Record<string, any>} */
    const out = {};
    for (const key of Object.keys(v).sort()) {
      if (v[key] !== undefined && typeof v[key] !== 'function') out[key] = sortKeys(v[key]);
    }
    return out;
  }
  return v;
}

/** @param {string} s */
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** @param {any} content tool_result content: string or array of blocks @returns {string} */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b === 'string' ? b : b && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** @param {string} s @returns {{ output: string, truncated?: boolean }} */
function cap(s) {
  return s.length > OUTPUT_CAP ? { output: s.slice(0, OUTPUT_CAP), truncated: true } : { output: s };
}

/** @param {any} msg @returns {any[]} */
function blocksOf(msg) {
  const c = msg && msg.content;
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c : [];
}

/** @param {any} n @returns {number} */
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

/**
 * @param {string[]} lines
 * @param {{ phase: string, startIndex?: number, endReasonIfNoResult?: 'completed' | 'budget' | 'turns' | 'timeout' }} opts
 */
export function parseStream(lines, opts) {
  /** @type {Omit<import('../shared/types.js').RunEvent, 'prev' | 'hash'>[]} */
  const events = [];
  /** @type {Record<string, number>} */
  const omittedCounts = {};
  const omit = (/** @type {string} */ what) => {
    omittedCounts[what] = (omittedCounts[what] ?? 0) + 1;
  };
  let nextIndex = opts.startIndex ?? 0;
  /** @param {Omit<import('../shared/types.js').RunEvent, 'prev' | 'hash' | 'i' | 'phase'>} e */
  const push = (e) => {
    events.push({ i: nextIndex++, phase: opts.phase, ...e });
  };

  const seenToolUse = new Set();
  const seenMessages = new Set();
  const usageFromMessages = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  /** @type {any} */
  let result = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    /** @type {any} */
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      omit('unparsable');
      continue;
    }
    if (!ev || typeof ev !== 'object') {
      omit('unparsable');
      continue;
    }
    const parent = typeof ev.parent_tool_use_id === 'string' && ev.parent_tool_use_id ? ev.parent_tool_use_id : null;

    if (ev.type === 'result') {
      result = ev;
    } else if (ev.type === 'system') {
      omit('system');
    } else if (ev.type === 'rate_limit_event') {
      omit('rate_limit_event');
    } else if (ev.type === 'assistant') {
      const msg = ev.message ?? {};
      if (!parent && typeof msg.id === 'string' && !seenMessages.has(msg.id)) {
        seenMessages.add(msg.id);
        const u = msg.usage ?? {};
        usageFromMessages.inputTokens += num(u.input_tokens);
        usageFromMessages.outputTokens += num(u.output_tokens);
        usageFromMessages.cacheReadTokens += num(u.cache_read_input_tokens);
        usageFromMessages.cacheCreationTokens += num(u.cache_creation_input_tokens);
      }
      for (const b of blocksOf(msg)) {
        if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          omit('thinking');
        } else if (b.type === 'text' && typeof b.text === 'string') {
          if (parent) push({ kind: 'subagent', toolUseId: parent, text: b.text });
          else push({ kind: 'assistant_text', text: b.text });
        } else if (b.type === 'tool_use') {
          if (seenToolUse.has(b.id)) continue;
          seenToolUse.add(b.id);
          if (parent) push({ kind: 'subagent', toolUseId: b.id, tool: String(b.name), input: b.input });
          else push({ kind: 'tool_use', toolUseId: b.id, tool: String(b.name), input: b.input });
        } else {
          omit(`assistant_block_${String(b.type)}`);
        }
      }
    } else if (ev.type === 'user') {
      const msg = ev.message ?? {};
      const stopFeedback = ev.hook_feedback && ev.hook_feedback.event === 'Stop';
      for (const b of blocksOf(msg)) {
        if (b.type === 'tool_result') {
          const text = resultText(b.content);
          const isError = b.is_error === true || text.startsWith('PreToolUse:');
          const { output, truncated } = cap(text);
          /** @type {Omit<import('../shared/types.js').RunEvent, 'prev' | 'hash' | 'i' | 'phase'>} */
          const e = { kind: parent ? 'subagent' : 'tool_result', toolUseId: b.tool_use_id, isError, output };
          if (truncated) e.truncated = true;
          push(e);
        } else if (b.type === 'text' && typeof b.text === 'string') {
          if (stopFeedback || /^Stop hook (feedback|blocking error)/i.test(b.text)) {
            const reason = b.text.replace(/^Stop hook (?:feedback|blocking error):?\s*/i, '');
            push({ kind: 'stop_gate', stop: { blocked: true, reason } });
          } else if (parent) {
            push({ kind: 'subagent', toolUseId: parent, text: b.text });
          } else {
            omit('user_text');
          }
        } else {
          omit(`user_block_${String(b.type)}`);
        }
      }
    } else {
      omit(`type_${String(ev.type)}`);
    }
  }

  /** @type {import('../shared/types.js').EndReason} */
  let endReason = opts.endReasonIfNoResult ?? 'timeout';
  /** @type {string | undefined} */
  let endNote;
  if (result) {
    const sub = String(result.subtype ?? '');
    if (sub === 'success' && result.is_error === true) {
      // the CLI reports API failures (for example a refused request) this way: the model did not finish
      endReason = 'timeout';
      endNote = 'result has subtype "success" but is_error is true; recorded as an unfinished phase';
    } else if (sub === 'success') endReason = 'completed';
    else if (sub === 'error_max_budget_usd') endReason = 'budget';
    else if (sub === 'error_max_turns') endReason = 'turns';
    else {
      endReason = 'timeout';
      endNote = `result subtype "${sub}" is not mapped; recorded as an unfinished phase`;
    }
  }

  const ru = result && result.usage ? result.usage : null;
  const usage = ru
    ? {
        inputTokens: num(ru.input_tokens),
        outputTokens: num(ru.output_tokens),
        cacheReadTokens: num(ru.cache_read_input_tokens),
        cacheCreationTokens: num(ru.cache_creation_input_tokens),
      }
    : usageFromMessages;
  return {
    events,
    endReason,
    ...(endNote ? { endNote } : {}),
    usage,
    costUsd: result ? num(result.total_cost_usd) : 0,
    numTurns: result && typeof result.num_turns === 'number' ? result.num_turns : seenMessages.size,
    durationMs: result ? num(result.duration_ms) : 0,
    hasResult: result !== null,
    omittedCounts,
  };
}

/**
 * @param {Omit<import('../shared/types.js').RunEvent, 'prev' | 'hash'>[]} events
 * @returns {import('../shared/types.js').RunEvent[]}
 */
export function chainEvents(events) {
  /** @type {import('../shared/types.js').RunEvent[]} */
  const out = [];
  let prev = ZERO_HASH;
  for (const e of events) {
    const withPrev = { ...e, prev };
    const hash = sha256(canonicalJson(withPrev));
    out.push(/** @type {import('../shared/types.js').RunEvent} */ ({ ...withPrev, hash }));
    prev = hash;
  }
  return out;
}

/** @param {import('../shared/types.js').RunEvent[]} events @returns {{ ok: boolean, brokenAt?: number }} */
export function verifyChain(events) {
  let prev = ZERO_HASH;
  for (let k = 0; k < events.length; k++) {
    const { hash, ...rest } = events[k];
    if (rest.prev !== prev || typeof hash !== 'string' || sha256(canonicalJson(rest)) !== hash) {
      return { ok: false, brokenAt: k };
    }
    prev = hash;
  }
  return { ok: true };
}
