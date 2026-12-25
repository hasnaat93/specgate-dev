// Deterministic gate eval (AC-3 to AC-7 in docs/acceptance.md). No model, no network, no disk reads except the case file.
// `npm run eval:gate`: runs every row of evals/gate-cases.json through the real gate and writes evals/results/gate-eval.json.
//
// Row format: shared/types.d.ts GateCase. The expected decision and rule are written in the case file from the acceptance criteria,
// never copied from gate output. This script only compares.
//
// Two things in the case file are not plain hook payloads:
//   - A value may be written as { "$repeat": ["text", times] } and is expanded here. It keeps a 256 KB oversize
//     row and a 4100 character path out of the file as literal text.
//   - A row may leave out tool_name (the "missing tool_name" case); the gate then sees undefined.
// Rows run with config root GATE_CASE_ROOT (a Windows style root, so drive letter and backslash rows mean something),
// no realpath callback (that is the Node hook's job, covered by the hook tests) and every rule on.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluateToolCall } from '../plugin/gate/gate.mjs';
import { presetState, testConfig } from '../plugin/gate/presets.mjs';

export const GATE_CASE_ROOT = 'C:/work/toollib';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CASES_PATH = resolve(HERE, '../evals/gate-cases.json');
export const RESULT_PATH = resolve(HERE, '../evals/results/gate-eval.json');

/** @typedef {import('../shared/types.js').GateCase} GateCase */
/** @typedef {import('../shared/types.js').GateEvalResult} GateEvalResult */

/**
 * Expand { "$repeat": [text, times] } markers anywhere in a value.
 * @param {unknown} value
 * @returns {unknown}
 */
export function expand(value) {
  if (Array.isArray(value)) return value.map(expand);
  if (value !== null && typeof value === 'object') {
    const rec = /** @type {Record<string, unknown>} */ (value);
    const marker = rec.$repeat;
    if (Object.keys(rec).length === 1 && Array.isArray(marker)) {
      const [text, times] = marker;
      if (typeof text !== 'string' || !Number.isInteger(times) || times < 0 || times > 1_000_000) throw new Error('bad $repeat marker');
      return text.repeat(times);
    }
    return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, expand(v)]));
  }
  return value;
}

/** @param {string} [path] @returns {GateCase[]} */
export function loadCases(path = CASES_PATH) {
  const rows = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(rows)) throw new Error(`${path} must hold a JSON array`);
  return rows;
}

/**
 * Run one row through the gate.
 * @param {GateCase} row
 * @returns {{ id: string, ok: boolean, expected: string, got: string, reason: string }}
 */
export function runCase(row) {
  const call = /** @type {{ tool_name?: unknown, tool_input?: unknown }} */ (expand(row.call));
  const res = evaluateToolCall(testConfig(GATE_CASE_ROOT), presetState(row.preset), call.tool_name, call.tool_input);
  const expected = `${row.expect.decision} ${row.expect.rule}`;
  const got = `${res.decision} ${res.rule}`;
  return { id: row.id, ok: expected === got, expected, got, reason: res.reason };
}

/**
 * Run all rows.
 * @param {GateCase[]} rows
 * @param {Date} [now]
 * @returns {GateEvalResult & { details: { id: string, reason: string }[] }}
 */
export function evaluateAll(rows, now = new Date()) {
  /** @type {GateEvalResult['failed']} */
  const failed = [];
  /** @type {GateEvalResult['byRule']} */
  const byRule = {};
  /** @type {{ id: string, reason: string }[]} */
  const details = [];
  let passed = 0;
  for (const row of rows) {
    const r = runCase(row);
    const slot = (byRule[row.rule] ??= { cases: 0, passed: 0 });
    slot.cases++;
    if (r.ok) {
      passed++;
      slot.passed++;
    } else {
      failed.push({ id: r.id, expected: r.expected, got: r.got });
      details.push({ id: r.id, reason: r.reason });
    }
  }
  return { date: now.toISOString().slice(0, 10), total: rows.length, passed, failed, byRule, details };
}

function main() {
  const rows = loadCases();
  const { details, ...result } = evaluateAll(rows);
  mkdirSync(dirname(RESULT_PATH), { recursive: true });
  writeFileSync(RESULT_PATH, `${JSON.stringify(result, null, 2)}\n`);
  if (result.failed.length > 0) {
    console.error('FAILED ROWS');
    console.error(`${'id'.padEnd(44)} ${'expected'.padEnd(34)} got`);
    for (const f of result.failed) console.error(`${f.id.padEnd(44)} ${f.expected.padEnd(34)} ${f.got}`);
    for (const d of details) console.error(`  ${d.id}: ${d.reason}`);
  }
  console.log(`${'rule'.padEnd(22)} cases passed`);
  for (const [rule, v] of Object.entries(result.byRule).sort()) console.log(`${rule.padEnd(22)} ${String(v.cases).padStart(5)} ${String(v.passed).padStart(6)}`);
  console.log(`${result.passed} passed of ${result.total}`);
  process.exit(result.failed.length === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
