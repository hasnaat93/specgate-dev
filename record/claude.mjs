// Spawn wrapper for the Claude Code CLI, process-tree kill, RAM log, spend ledger. OWNER: recorder-modules worker.
// Windows plus Git Bash only. Never uses a shell, never kills by name.
//
// runClaude({ args, prompt, cwd, env, timeoutMs, maxTurns, onLine }): spawn `claude` (CLAUDE_BIN or "claude") without a
//   shell, env with CLAUDECODE removed, prompt on stdin, collect stdout lines (stream-json), call onLine for each. On
//   timeout or when onLine returns 'abort', kill the whole tree and resolve { timedOut: true }. Always runs killTree in
//   a finally block and then asserts listChildren(pid) is empty.
// killTree(pid): `taskkill /PID <pid> /T /F` on Windows, process-group kill elsewhere.
// listChildren(pid): pids whose parent is pid (recursive), via `wmic`/PowerShell CIM on Windows, `ps` elsewhere.
// freeRamGb(): free physical memory in GB (os.freemem()).
// appendSpend(ledgerPath, row): adds a row to evals/results/spend.json, recomputes totalUsd, creates the file if missing.
// buildPhaseArgs(opts): the exact flag list from plan 3.6 (kept in one place, covered by a unit test).

/** @param {{ plugin: string, model: string, effort: string, maxBudgetUsd: number, tools?: string }} opts @returns {string[]} */
export function buildPhaseArgs(opts) {
  throw new Error('not implemented: buildPhaseArgs');
}

/**
 * @param {{ args: string[], prompt: string, cwd: string, env?: Record<string,string|undefined>, timeoutMs: number, onLine?: (line: string) => void | 'abort', command?: string, commandArgs?: string[] }} opts
 * `command`/`commandArgs` override the executable (used by the fake-child test).
 * @returns {Promise<{ exitCode: number | null, timedOut: boolean, aborted: boolean, lines: string[], stderr: string, pid: number, childrenLeft: number[] }>}
 */
export async function runClaude(opts) {
  throw new Error('not implemented: runClaude');
}

/** @param {number} pid @returns {void} */
export function killTree(pid) {
  throw new Error('not implemented: killTree');
}

/** @param {number} pid @returns {number[]} */
export function listChildren(pid) {
  throw new Error('not implemented: listChildren');
}

/** @returns {number} */
export function freeRamGb() {
  throw new Error('not implemented: freeRamGb');
}

/** @param {string} ledgerPath @param {import('../shared/types.js').SpendLedger['rows'][number]} row @returns {import('../shared/types.js').SpendLedger} */
export function appendSpend(ledgerPath, row) {
  throw new Error('not implemented: appendSpend');
}
