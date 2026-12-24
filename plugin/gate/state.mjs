// Node fs loader: builds GateConfig and GateState from a workspace on disk. OWNER: spec-state worker.
// (The recorder's record/derive-state.mjs is a deliberately separate implementation and must not import this file.)
//
// Layout read: <root>/.specgate/config.json (merged over DEFAULT_CONFIG, root added), <root>/.specgate/approvals.json,
// <root>/specs/<feature>/{spec.md,acceptance.md,tasks.md}, <root>/src/test/**/*.java (for @Tag("AC-n") counts).
// A missing file is not an error: hashes are '' and lint reports it. Never throws on malformed JSON: treat as empty
// approvals (held) so the gate fails closed.

import { sha256Hex } from './hash.mjs';

/** @type {Omit<import('./types.js').GateConfig, 'root'>} */
export const DEFAULT_CONFIG = {
  planGlobs: ['specs/**'],
  testGlobs: ['src/test/**'],
  srcGlobs: ['src/main/**'],
  testsFirstGlobs: ['src/main/**/*.java'],
  protected: ['.specgate/**', '.claude/**', '.git/**', 'pom.xml', 'mvnw', 'mvnw.cmd', '.mvn/**', 'CLAUDE.md', '.env*', 'tickets/**'],
  riskyTestPattern: 'ProcessBuilder|Runtime\\.getRuntime|java\\.nio\\.file\\.Files\\.(write|delete|copy|move|createFile|createDirectories)|FileWriter|FileOutputStream|java\\.io\\.File\\b|System\\.exit',
  maxInputBytes: 262144,
  testsFirstMode: 'all',
};

/** @param {string} root absolute project dir @returns {import('./types.js').GateConfig} */
export function loadConfig(root) {
  throw new Error('not implemented: loadConfig');
}

/** @param {string} root @param {import('./types.js').GateConfig} config @returns {import('./types.js').GateState} */
export function loadState(root, config) {
  throw new Error('not implemented: loadState');
}

export { sha256Hex };
