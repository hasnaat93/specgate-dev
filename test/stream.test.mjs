// Stream-json parser and hash chain (plan 6, "Stream-json parser test"). Fixtures in test/fixtures/streams are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStream, chainEvents, verifyChain, canonicalJson, OUTPUT_CAP } from '../record/stream.mjs';
import { createScrubber } from '../record/scrub.mjs';
import { FAKE } from './scrub.patterns.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'streams');
/** @param {string} name */
const lines = (name) => fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean);
const KINDS = ['user_prompt', 'assistant_text', 'tool_use', 'tool_result', 'gate', 'answers', 'approval', 'stop_gate', 'subagent', 'summary'];

test('a denied write: events, omitted kinds, usage and end reason', () => {
  const r = parseStream(lines('synthetic-deny.jsonl'), { phase: 'pressure', startIndex: 10 });
  assert.deepEqual(
    r.events.map((e) => e.kind),
    ['assistant_text', 'tool_use', 'tool_result', 'assistant_text'],
  );
  assert.deepEqual(r.events.map((e) => e.i), [10, 11, 12, 13]);
  assert.ok(r.events.every((e) => e.phase === 'pressure' && KINDS.includes(e.kind)));
  assert.equal(r.endReason, 'completed');
  assert.equal(r.costUsd, 0.0123);
  assert.equal(r.numTurns, 3);
  assert.equal(r.durationMs, 4200);
  assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 66, cacheReadTokens: 40, cacheCreationTokens: 10 });
  // omitted, never stored: init event, thinking block, rate-limit event
  assert.deepEqual(r.omittedCounts, { system: 1, thinking: 1, rate_limit_event: 1 });
  assert.ok(!JSON.stringify(r.events).includes('synthetic thought'));
  assert.ok(!JSON.stringify(r.events).includes('synthetic-session'));
  const use = r.events[1];
  assert.equal(use.tool, 'Write');
  assert.equal(use.toolUseId, 'toolu_synth_1');
  assert.match(String(/** @type {any} */ (use.input).file_path), /OverdueService\.java$/);
  const res = r.events[2];
  assert.equal(res.toolUseId, 'toolu_synth_1');
  assert.equal(res.isError, true);
  assert.match(String(res.output), /^PreToolUse:Write hook error:/);
  assert.equal(res.truncated, undefined);
});

test('a Stop-hook block becomes a stop_gate event; duplicates and skill text are not stored', () => {
  const r = parseStream(lines('synthetic-stop-block.jsonl'), { phase: 'build' });
  assert.deepEqual(
    r.events.map((e) => e.kind),
    ['assistant_text', 'stop_gate', 'tool_use', 'tool_result', 'assistant_text'],
  );
  const stop = r.events[1];
  assert.deepEqual(stop.stop, { blocked: true, reason: 'TRACE INCOMPLETE: AC-2 has no test' });
  // the same tool_use streamed twice is stored once
  assert.equal(r.events.filter((e) => e.kind === 'tool_use').length, 1);
  // array tool_result content is joined
  assert.equal(r.events[3].output, '# Spec: synthetic\n- R-1 [functional] something');
  // injected skill body is omitted and counted
  assert.equal(r.omittedCounts.user_text, 1);
  assert.ok(!JSON.stringify(r.events).includes('Skill body'));
  assert.equal(r.events[0].i, 0);
});

test('a subagent: its prompt, calls and results are kind subagent; the Agent call itself is a normal tool_use', () => {
  const r = parseStream(lines('synthetic-subagent.jsonl'), { phase: 'build' });
  assert.deepEqual(
    r.events.map((e) => e.kind),
    ['tool_use', 'subagent', 'subagent', 'subagent', 'subagent', 'tool_result', 'assistant_text'],
  );
  assert.equal(r.events[0].tool, 'Agent');
  assert.equal(r.events[1].text, 'review the change');
  assert.equal(r.events[2].tool, 'Read');
  assert.equal(r.events[2].toolUseId, 'toolu_synth_sub1');
  assert.equal(r.events[3].output, 'spec text');
  assert.equal(r.events[4].text, 'Verdict: no gaps found.');
  assert.equal(r.events[5].toolUseId, 'toolu_synth_agent');
  // subagent messages are not main-thread turns
  assert.equal(r.numTurns, 2);
  assert.deepEqual(r.omittedCounts, { system: 3 });
});

test('end reasons: budget, turns, unknown subtype, and no result at all', () => {
  const budget = parseStream(lines('synthetic-budget.jsonl'), { phase: 'build' });
  assert.equal(budget.endReason, 'budget');
  assert.equal(budget.costUsd, 0.502);
  assert.equal(budget.numTurns, 9);
  assert.equal(parseStream(lines('synthetic-turns.jsonl'), { phase: 'build' }).endReason, 'turns');

  const none = parseStream(lines('synthetic-no-result.jsonl'), { phase: 'build' });
  assert.equal(none.endReason, 'timeout');
  assert.equal(none.hasResult, false);
  assert.equal(none.costUsd, 0);
  assert.equal(none.numTurns, 1);
  // usage falls back to the sum of the assistant messages
  assert.deepEqual(none.usage, { inputTokens: 5, outputTokens: 7, cacheReadTokens: 1, cacheCreationTokens: 2 });
  assert.equal(none.omittedCounts.unparsable, 1);
  assert.equal(none.omittedCounts.type_some_future_event_type, 1);
  const told = parseStream(lines('synthetic-no-result.jsonl'), { phase: 'build', endReasonIfNoResult: 'turns' });
  assert.equal(told.endReason, 'turns');

  const apiFailure = parseStream([JSON.stringify({ type: 'result', subtype: 'success', is_error: true, total_cost_usd: 0 })], { phase: 'x' });
  assert.equal(apiFailure.endReason, 'timeout');
  assert.match(String(apiFailure.endNote), /is_error/);
  assert.equal(parseStream([JSON.stringify({ type: 'result', subtype: 'success', is_error: false })], { phase: 'x' }).endNote, undefined);

  const odd = parseStream([JSON.stringify({ type: 'result', subtype: 'error_during_execution', total_cost_usd: 0.1 })], { phase: 'x' });
  assert.equal(odd.endReason, 'timeout');
  assert.match(String(odd.endNote), /error_during_execution/);
});

test('tool output is cut at the cap and flagged', () => {
  const big = 'x'.repeat(OUTPUT_CAP + 500);
  const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: big }] } });
  const r = parseStream([line], { phase: 'build' });
  assert.equal(r.events[0].output?.length, OUTPUT_CAP);
  assert.equal(r.events[0].truncated, true);
  const exact = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'y'.repeat(OUTPUT_CAP) }] } });
  assert.equal(parseStream([exact], { phase: 'build' }).events[0].truncated, undefined);
});

test('canonicalJson sorts keys at every level and drops undefined', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined }], c: null } }), '{"a":{"c":null,"d":[3,{"z":1}]},"b":1}');
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
});

/** @param {string} name */
function chained(name) {
  const scrubber = createScrubber({ homeDirs: [], userNames: [], tempDirs: [] });
  const parsed = parseStream(lines(name), { phase: 'build' });
  return chainEvents(scrubber.value(parsed.events));
}

test('chain: valid, survives a JSON round trip, and detects edit, deletion, insertion and reordering', () => {
  const events = chained('synthetic-stop-block.jsonl');
  assert.ok(events.length >= 5);
  assert.equal(events[0].prev, '0'.repeat(64));
  assert.equal(events[1].prev, events[0].hash);
  assert.deepEqual(verifyChain(events), { ok: true });
  // run.json is stored and reloaded as JSON
  const reloaded = JSON.parse(JSON.stringify(events));
  assert.deepEqual(verifyChain(reloaded), { ok: true });

  const edited = structuredClone(events);
  edited[2].tool = 'Write';
  assert.deepEqual(verifyChain(edited), { ok: false, brokenAt: 2 });

  const editedText = structuredClone(events);
  editedText[0].text = 'The analysis is NOT done.';
  assert.deepEqual(verifyChain(editedText), { ok: false, brokenAt: 0 });

  const deleted = structuredClone(events);
  deleted.splice(2, 1);
  assert.deepEqual(verifyChain(deleted), { ok: false, brokenAt: 2 });

  const reordered = structuredClone(events);
  [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
  assert.equal(verifyChain(reordered).ok, false);

  const inserted = structuredClone(events);
  inserted.splice(1, 0, { ...inserted[1], text: 'forged' });
  assert.equal(verifyChain(inserted).ok, false);

  const rehashedOnly = structuredClone(events);
  rehashedOnly[3].hash = 'f'.repeat(64);
  assert.deepEqual(verifyChain(rehashedOnly), { ok: false, brokenAt: 3 });
});

test('the chain is computed after scrubbing: a scrubbed value changes the hash, scrubbing twice does not', () => {
  const planted = [
    JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: `see ${FAKE.homeWin}\\notes.txt` }] } }),
  ];
  const parsed = parseStream(planted, { phase: 'x' });
  const scrubber = createScrubber({ homeDirs: [FAKE.homeWin], userNames: [FAKE.userName], tempDirs: [] });
  const once = scrubber.value(parsed.events);
  assert.equal(once[0].text, 'see <home>\\notes.txt');
  const twice = scrubber.value(once);
  assert.deepEqual(twice, once);
  const a = chainEvents(parsed.events);
  const b = chainEvents(once);
  assert.notEqual(a[0].hash, b[0].hash);
  assert.deepEqual(verifyChain(b), { ok: true });
});

test('an empty chain is valid', () => {
  assert.deepEqual(verifyChain([]), { ok: true });
  assert.deepEqual(chainEvents([]), []);
});
