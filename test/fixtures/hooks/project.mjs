// Test helper (not a test): builds a project directory on disk that matches a gate preset, and runs the real hooks.
// Synthetic content only. The spec and acceptance text come from test/fixtures/spec (hand-written for the tests).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashText } from '../../../plugin/gate/state.mjs';
import { PRESET_AC_IDS, PRESET_FEATURE, presetState } from '../../../plugin/gate/presets.mjs';

export const PLUGIN_DIR = fileURLToPath(new URL('../../../plugin/', import.meta.url));
const SPEC_FIXTURES = fileURLToPath(new URL('../spec/', import.meta.url));

/** @param {string} prefix @returns {string} a new directory under the OS temp dir whose name has a space in it */
export function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), `${prefix} `));
}

/** @param {string} root @param {string} rel @param {string} text */
export function write(root, rel, text) {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** @param {string} ac @param {number} index @returns {string} one tagged JUnit method */
function taggedMethod(ac, index) {
  return `    @Test\n    @Tag("${ac}")\n    void check${index}() {\n        assertEquals(1, 1);\n    }\n`;
}

/**
 * Tagged test file with `count[ac]` methods per criterion.
 * @param {Record<string, number>} count @returns {string}
 */
function javaTests(count) {
  const methods = Object.entries(count).flatMap(([ac, n]) => Array.from({ length: n }, (_, i) => taggedMethod(ac, i)));
  return [
    'package org.lanternst.toollib.loan;',
    '',
    'import static org.junit.jupiter.api.Assertions.assertEquals;',
    'import org.junit.jupiter.api.Tag;',
    'import org.junit.jupiter.api.Test;',
    '',
    'class PresetTest {',
    ...methods,
    '}',
    '',
  ].join('\n');
}

/** Opt a project in to the hooks: they act only where .specgate/config.json exists. @param {string} root */
export function optIn(root) {
  write(root, '.specgate/config.json', readFileSync(join(PLUGIN_DIR, 'templates', 'config.json'), 'utf8'));
}

/**
 * Write the project files of one preset (see plugin/gate/presets.mjs) into `root`, the default config included.
 * Approval is written the way `specgate approve` writes it (hashes of the text on disk), then the stale preset edits the spec.
 * @param {string} root @param {string} preset
 */
export function materialisePreset(root, preset) {
  mkdirSync(join(root, 'specs'), { recursive: true });
  optIn(root);
  const spec = presetState(preset);
  if (spec.features.length === 0) return;
  const dir = join(root, 'specs', PRESET_FEATURE);
  if (preset === 'open-questions') {
    cpSync(join(SPEC_FIXTURES, 'open-questions'), dir, { recursive: true });
    return;
  }
  cpSync(join(SPEC_FIXTURES, 'overdue'), dir, { recursive: true });
  const specText = readFileSync(join(dir, 'spec.md'), 'utf8');
  const acText = readFileSync(join(dir, 'acceptance.md'), 'utf8');
  const feature = spec.features[0];
  if (feature.approval) {
    write(root, '.specgate/approvals.json', JSON.stringify({ [PRESET_FEATURE]: { specHash: hashText(specText), acHash: hashText(acText), by: 'preset', mode: 'scripted' } }));
  }
  if (Object.keys(spec.testsByAc).length > 0) {
    write(root, 'src/test/java/org/lanternst/toollib/loan/PresetTest.java', javaTests(spec.testsByAc));
  }
  if (preset === 'stale') write(root, `specs/${PRESET_FEATURE}/spec.md`, `${specText}\n- R-9 [functional] A requirement added after approval.\n`);
}

/** @returns {NodeJS.ProcessEnv} the current environment without the variables the hooks read */
export function cleanEnv() {
  const env = /** @type {NodeJS.ProcessEnv} */ ({});
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k.toUpperCase() !== 'CLAUDE_PROJECT_DIR') env[k] = v;
  return env;
}

/** @param {string} projectDir @param {Record<string, string>} [extra] @returns {NodeJS.ProcessEnv} the clean environment with CLAUDE_PROJECT_DIR set */
export function envWith(projectDir, extra = {}) {
  return /** @type {NodeJS.ProcessEnv} */ ({ ...cleanEnv(), CLAUDE_PROJECT_DIR: projectDir, ...extra });
}

/**
 * Run a hook script with the given stdin.
 * @param {string} script absolute path of pretool.mjs or stop.mjs
 * @param {{ input?: string | Buffer, cwd: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} opts
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
export function runHook(script, opts) {
  const r = spawnSync(process.execPath, [script], {
    input: opts.input ?? '',
    cwd: opts.cwd,
    env: opts.env ?? cleanEnv(),
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** @param {string} [pluginDir] @returns {string} */
export const pretoolPath = (pluginDir = PLUGIN_DIR) => join(pluginDir, 'hooks', 'pretool.mjs');
/** @param {string} [pluginDir] @returns {string} */
export const stopPath = (pluginDir = PLUGIN_DIR) => join(pluginDir, 'hooks', 'stop.mjs');

/**
 * True when `out` is the documented PreToolUse output: exactly { hookSpecificOutput: { hookEventName, permissionDecision, permissionDecisionReason } }.
 * @param {unknown} out @returns {string | null} a complaint, or null when the shape is right
 */
export function shapeProblem(out) {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return 'output is not an object';
  const top = Object.keys(out);
  if (top.length !== 1 || top[0] !== 'hookSpecificOutput') return `unexpected top-level keys: ${top.join(',')}`;
  const h = /** @type {any} */ (out).hookSpecificOutput;
  if (!h || typeof h !== 'object') return 'hookSpecificOutput is not an object';
  const keys = Object.keys(h).sort().join(',');
  if (keys !== 'hookEventName,permissionDecision,permissionDecisionReason') return `unexpected keys: ${keys}`;
  if (h.hookEventName !== 'PreToolUse') return 'hookEventName is not PreToolUse';
  if (h.permissionDecision !== 'allow' && h.permissionDecision !== 'deny') return 'permissionDecision is neither allow nor deny';
  if (typeof h.permissionDecisionReason !== 'string' || h.permissionDecisionReason === '') return 'permissionDecisionReason is empty';
  return null;
}

export { PRESET_AC_IDS, PRESET_FEATURE };
