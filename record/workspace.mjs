// Temp workspace helpers for the recorder and the eval runner. Node fs + git. OWNER: recorder-modules worker.
// makeWorkspace(sampleAppDir, { tmpRoot }): copy sample-app (excluding target, specs/*, .specgate/approvals.json and audit.jsonl)
//   to an OS temp dir whose name contains a space ("specgate ws <random>"), `git init` with a throwaway identity
//   (user.name "recorder", user.email "recorder@example.invalid"), commit baseline, return { dir, baselineSha }.
// copyBaselineSrc(workspaceDir, baselineSha, destDir): copy of the workspace with src/main restored to baseline (for the red check).
// diffAgainstBaseline(workspaceDir, baselineSha): `git add -A -N` then `git diff <sha>`; returns { patch, changedPaths }.
// removeWorkspace(dir): recursive delete, refuses paths outside the OS temp dir.
// javaEnv(): env for the Maven child: JAVA_HOME from process.env or the newest ~/.jdks/jdk-21*, MAVEN_OPTS=-Xmx512m. Never put JAVA_HOME in a command string.
// runMvnw(workspaceDir, args, { timeoutMs }): spawn ./mvnw (mvnw.cmd on win32 via cmd is NOT used; use bash mvnw), tree-kill on timeout.

/** @param {string} sampleAppDir @param {{ tmpRoot?: string }} [opts] @returns {{ dir: string, baselineSha: string }} */
export function makeWorkspace(sampleAppDir, opts) {
  throw new Error('not implemented: makeWorkspace');
}

/** @param {string} workspaceDir @param {string} baselineSha @returns {{ patch: string, changedPaths: string[] }} */
export function diffAgainstBaseline(workspaceDir, baselineSha) {
  throw new Error('not implemented: diffAgainstBaseline');
}

/** @param {string} workspaceDir @param {string} baselineSha @param {string} destDir @returns {void} */
export function copyBaselineSrc(workspaceDir, baselineSha, destDir) {
  throw new Error('not implemented: copyBaselineSrc');
}

/** @param {string} dir @returns {void} */
export function removeWorkspace(dir) {
  throw new Error('not implemented: removeWorkspace');
}

/** @returns {Record<string, string>} */
export function javaEnv() {
  throw new Error('not implemented: javaEnv');
}

/** @param {string} workspaceDir @param {string[]} args @param {{ timeoutMs: number }} opts @returns {Promise<{ exitCode: number | null, timedOut: boolean, output: string }>} */
export async function runMvnw(workspaceDir, args, opts) {
  throw new Error('not implemented: runMvnw');
}
