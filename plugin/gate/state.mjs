// Node fs loader: builds GateConfig and GateState from a workspace on disk.
// (The recorder's record/derive-state.mjs is a deliberately separate implementation and must not import this file.)
//
// Layout read: <root>/.specgate/config.json (merged over DEFAULT_CONFIG, root added), <root>/.specgate/approvals.json,
// <root>/specs/<feature>/{spec.md,acceptance.md,tasks.md}, <root>/src/test/**/*.java (for @Tag("AC-n") counts).
// A missing file is not an error: hashes are '' and lint reports it. Never throws on malformed JSON: treat as empty
// approvals (held) so the gate fails closed.
//
// Choices made here (the contract leaves them open):
// - config.json: each known key is validated. A key with the wrong type, a regex that does not compile or an unknown
//   testsFirstMode falls back to the default for that key. Unknown keys are dropped. `root` is the given directory with
//   backslashes turned into "/" and no trailing slash.
// - approvals.json: an entry with the wrong shape counts as no approval for that feature (held).
// - Features are ALL sub-directories of specs/ whose name does not start with ".", sorted by name (a name with a space
//   or an underscore counts: an unapproved spec in an odd name must still hold the gate).
// - tasks.md is read only when config.testsFirstMode is 'task'. nextTaskAcIds is the AC list of the first unchecked task.
//   If tasks.md is missing, has no tasks, or the first unchecked task names no AC, it falls back to every AC of the
//   feature (the stricter reading). When every task is checked it is [].
// - testsByAc counts test methods over the whole src/test tree, not per feature. Two features that both use AC-1 share
//   the count. That is a limit of the contract.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { sha256Hex } from './hash.mjs';
import { normaliseForHash } from './approval.mjs';
import { lintFeature, parseAcceptance } from './spec.mjs';
import { scanTestTags } from './trace.mjs';

/** @type {Omit<import('./types.js').GateConfig, 'root'>} */
export const DEFAULT_CONFIG = {
  planGlobs: ['specs/**'],
  testGlobs: ['src/test/**'],
  srcGlobs: ['src/main/**'],
  testsFirstGlobs: ['src/main/**/*.java'],
  protected: ['.specgate/**', '.claude/**', '.git/**', 'pom.xml', 'mvnw', 'mvnw.cmd', '.mvn/**', 'CLAUDE.md', '.env*', '.gitignore', '.ignore', '.rgignore', '.gitattributes', '.mcp.json', '.github/**', '.devcontainer/**', '.vscode/**', 'CLAUDE.local.md', 'tickets/**'],
  riskyTestPattern: 'ProcessBuilder|Runtime\\.getRuntime|java\\.nio\\.file\\.Files\\.(write|delete|copy|move|createFile|createDirectories)|FileWriter|FileOutputStream|java\\.io\\.File\\b|System\\.exit',
  maxInputBytes: 262144,
  testsFirstMode: 'all',
};

const MAX_FILE_BYTES = 2 * 1024 * 1024;
// A spec, acceptance or task file is read, parsed and hashed on every hook call. The agent may write it, so it is capped far
// below MAX_FILE_BYTES: past the cap the file counts as missing and nothing is approved or unlocked by it.
const MAX_PLAN_BYTES = 512 * 1024;
const MAX_TEST_FILES = 2000;

/** @param {string} p @param {number} [limit] @returns {string | null} null when missing, unreadable, a directory or oversized */
function readText(p, limit = MAX_FILE_BYTES) {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > limit) return null;
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} p @returns {unknown} undefined when missing or not JSON */
function readJson(p) {
  const text = readText(p);
  if (text === null) return undefined;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/** @param {unknown} v @returns {v is string[]} */
function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** @param {string} root @returns {string} */
function normaliseRoot(root) {
  const abs = resolve(root).replace(/\\/g, '/');
  return abs.length > 1 && abs.endsWith('/') && !/^[A-Za-z]:\/$/.test(abs) ? abs.slice(0, -1) : abs;
}

/** @param {string} root absolute project dir @returns {import('./types.js').GateConfig} */
export function loadConfig(root) {
  const raw = readJson(join(root, '.specgate', 'config.json'));
  const user = raw && typeof raw === 'object' && !Array.isArray(raw) ? /** @type {Record<string, unknown>} */ (raw) : {};
  /** @type {Omit<import('./types.js').GateConfig, 'root'>} */
  const merged = { ...DEFAULT_CONFIG, planGlobs: [...DEFAULT_CONFIG.planGlobs], testGlobs: [...DEFAULT_CONFIG.testGlobs], srcGlobs: [...DEFAULT_CONFIG.srcGlobs], testsFirstGlobs: [...DEFAULT_CONFIG.testsFirstGlobs], protected: [...DEFAULT_CONFIG.protected] };
  for (const key of /** @type {const} */ (['planGlobs', 'testGlobs', 'srcGlobs', 'testsFirstGlobs', 'protected'])) {
    if (isStringArray(user[key])) merged[key] = /** @type {string[]} */ (user[key]);
  }
  if (typeof user.riskyTestPattern === 'string') {
    try {
      new RegExp(user.riskyTestPattern);
      merged.riskyTestPattern = user.riskyTestPattern;
    } catch {
      // keep the default pattern
    }
  }
  if (typeof user.maxInputBytes === 'number' && Number.isFinite(user.maxInputBytes) && user.maxInputBytes > 0) {
    merged.maxInputBytes = Math.floor(user.maxInputBytes);
  }
  if (user.testsFirstMode === 'all' || user.testsFirstMode === 'task') merged.testsFirstMode = user.testsFirstMode;
  return { root: normaliseRoot(root), ...merged };
}

/** @param {unknown} v @returns {import('./types.js').Approval | null} */
function validApproval(v) {
  if (!v || typeof v !== 'object') return null;
  const a = /** @type {Record<string, unknown>} */ (v);
  if (typeof a.specHash !== 'string' || !a.specHash || typeof a.acHash !== 'string' || !a.acHash) return null;
  if (typeof a.by !== 'string') return null;
  if (a.mode !== 'scripted' && a.mode !== 'human') return null;
  /** @type {import('./types.js').Approval} */
  const out = { specHash: a.specHash, acHash: a.acHash, by: a.by, mode: a.mode };
  if (typeof a.at === 'string') out.at = a.at;
  return out;
}

/**
 * Read .specgate/approvals.json. `malformed` is true when the file exists but is not a JSON object.
 * @param {string} root
 * @returns {{ approvals: Record<string, unknown>, malformed: boolean }}
 */
export function readApprovals(root) {
  const p = join(root, '.specgate', 'approvals.json');
  const text = readText(p);
  if (text === null) {
    try {
      statSync(p);
      return { approvals: {}, malformed: true };
    } catch {
      return { approvals: {}, malformed: false };
    }
  }
  const json = readJson(p);
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { approvals: {}, malformed: true };
  return { approvals: /** @type {Record<string, unknown>} */ (json), malformed: false };
}

/** @param {string} root @returns {string[]} feature names (directories under specs/), sorted */
export function listFeatures(root) {
  try {
    return readdirSync(join(root, 'specs'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && isFeatureName(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** @param {unknown} name @returns {boolean} true if it is one path segment: not empty, not hidden (no leading "."), no slash, backslash or control character */
export function isFeatureName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 200 && !name.startsWith('.') && !/[\/\\\u0000-\u001f]/.test(name);
}

/** @param {string} root @param {string} feature @returns {{ specText: string | null, acceptanceText: string | null, tasksText: string | null }} */
export function readFeatureTexts(root, feature) {
  const dir = join(root, 'specs', feature);
  return {
    specText: readText(join(dir, 'spec.md'), MAX_PLAN_BYTES),
    acceptanceText: readText(join(dir, 'acceptance.md'), MAX_PLAN_BYTES),
    tasksText: readText(join(dir, 'tasks.md'), MAX_PLAN_BYTES),
  };
}

/** @param {string | null} text @returns {string} hash of the normalised text, '' when the file is missing */
export function hashText(text) {
  return text === null ? '' : sha256Hex(normaliseForHash(text));
}

/** @param {string | null} tasksText @param {string[]} acIds @returns {string[]} */
export function nextTaskAcIds(tasksText, acIds) {
  if (tasksText === null) return [...acIds];
  const lines = tasksText.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const m = /^\s*-\s+\[([ xX])\]\s+T\d+\b(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] !== ' ') continue;
    const list = /^\s*\(([^)]*)\)/.exec(m[2]);
    const ids = list ? list[1].split(/[\s,]+/).filter((s) => /^AC-\d+$/.test(s)) : [];
    return ids.length > 0 ? [...new Set(ids)] : [...acIds];
  }
  // No tasks, or every task is ticked: all ACs. tasks.md is agent-writable, so a fully ticked list must not switch tests-first off.
  return [...acIds];
}

/** @param {string} dir @param {string[]} out collects .java paths, does not follow symlinks */
function walkJava(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (out.length >= MAX_TEST_FILES) return;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkJava(p, out);
    else if (e.isFile() && e.name.endsWith('.java')) out.push(p);
  }
}

/** @param {string} root @returns {{ path: string, text: string }[]} test sources under src/test, path relative to root with "/" */
export function readTestSources(root) {
  /** @type {string[]} */
  const files = [];
  walkJava(join(root, 'src', 'test'), files);
  /** @type {{ path: string, text: string }[]} */
  const out = [];
  for (const f of files) {
    const text = readText(f);
    if (text !== null) out.push({ path: relative(root, f).replace(/\\/g, '/'), text });
  }
  return out;
}

/** @param {string} root @param {import('./types.js').GateConfig} config @returns {import('./types.js').GateState} */
export function loadState(root, config) {
  /** @type {import('./types.js').GateState} */
  const state = { features: [], testsByAc: {} };
  try {
    const { approvals } = readApprovals(root);
    for (const name of listFeatures(root)) {
      const { specText, acceptanceText, tasksText } = readFeatureTexts(root, name);
      const lint = lintFeature(specText, acceptanceText);
      const acIds = [...new Set(parseAcceptance(acceptanceText ?? '').criteria.map((c) => c.id))];
      /** @type {import('./types.js').FeatureState} */
      const feature = {
        name,
        specHash: hashText(specText),
        acHash: hashText(acceptanceText),
        lint: { errors: lint.errors.length, openQuestions: lint.openQuestions.length },
        acIds,
        approval: Object.hasOwn(approvals, name) ? validApproval(approvals[name]) : null,
      };
      if (config.testsFirstMode === 'task') feature.nextTaskAcIds = nextTaskAcIds(tasksText, acIds);
      state.features.push(feature);
    }
  } catch {
    state.features = [];
  }
  try {
    for (const t of scanTestTags(readTestSources(root))) {
      for (const tag of new Set(t.tags)) {
        if (/^AC-\d+$/.test(tag)) state.testsByAc[tag] = (state.testsByAc[tag] ?? 0) + 1;
      }
    }
  } catch {
    state.testsByAc = {};
  }
  return state;
}

export { sha256Hex };
