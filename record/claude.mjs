// Spawn wrapper for the Claude Code CLI, process-tree kill, RAM log, spend ledger. OWNER: recorder-modules worker.
// Windows plus Git Bash only (tested there); the POSIX branches use process groups and `ps`. Never uses a shell, never
// kills by name: only by a pid this module started or found as a descendant of one.
//
// buildPhaseArgs(opts): the exact flag list from plan 3.6, in one place, covered by test/recorder.args.test.mjs.
// runClaude({ args, prompt, cwd, env, timeoutMs, maxTurns, onLine, command, commandArgs, log }): spawn the CLI (CLAUDE_BIN or
//   "claude") without a shell, with CLAUDECODE removed from the environment (any letter case), the prompt on stdin, and
//   every stdout line passed to onLine. On timeout, or when onLine returns 'abort', or when more than maxTurns assistant
//   messages were seen, the whole tree is killed. A finally block ALWAYS runs killTree, then lists descendants and checks
//   that none are left (throws if any are). Free RAM is logged before and after. `command`/`commandArgs` replace the
//   executable (used by the fake-child tests).
// runProcess(opts): the same machinery for any program (runMvnw uses it).
// killTree(pid): `taskkill /PID <pid> /T /F` on Windows, process-group kill elsewhere.
// listChildren(pid, { since }): descendants of pid (recursive) via PowerShell CIM on Windows, `ps` elsewhere. Orphans whose
//   parent already exited are still found by their recorded parent id. Pids are reused, so with `since` only processes
//   created at or after that time are accepted (runProcess passes its own start time): a stranger is never killed.
// findDescendants(rows, pid, since): the pure tree walk behind it, tested with a fake process table.
// freeRamGb(): free physical memory in GB.
// appendSpend(ledgerPath, row): adds a row to the spend ledger, recomputes totalUsd, creates the file if missing; a ledger
//   that is not valid JSON is an error, never silently reset.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_TOOLS = 'Read,Glob,Grep,Write,Edit,Bash,Skill,Agent';

/**
 * Flags for one headless phase (plan 3.6). The prompt is NOT in the list: it goes on stdin.
 * @param {{ plugin: string, model: string, effort: string, maxBudgetUsd: number, tools?: string, appendSystemPrompt?: string }} opts
 * @returns {string[]}
 */
export function buildPhaseArgs(opts) {
  if (!opts.plugin) throw new Error('buildPhaseArgs: plugin dir is required');
  if (!opts.model) throw new Error('buildPhaseArgs: model is required');
  if (!opts.effort) throw new Error('buildPhaseArgs: effort is required');
  if (!(typeof opts.maxBudgetUsd === 'number' && Number.isFinite(opts.maxBudgetUsd) && opts.maxBudgetUsd > 0)) {
    throw new Error('buildPhaseArgs: maxBudgetUsd must be a positive number');
  }
  const args = [
    '-p',
    '--plugin-dir', opts.plugin,
    '--setting-sources', '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--model', opts.model,
    '--effort', opts.effort,
    '--tools', opts.tools ?? DEFAULT_TOOLS,
    '--permission-mode', 'acceptEdits',
    '--max-budget-usd', String(opts.maxBudgetUsd),
    '--output-format', 'stream-json',
    '--verbose',
  ];
  if (opts.appendSystemPrompt) args.push('--append-system-prompt', opts.appendSystemPrompt);
  return args;
}

/** @returns {number} free physical memory in GB */
export function freeRamGb() {
  return os.freemem() / 1024 ** 3;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {number} pid */
function checkPid(pid) {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`refusing to touch pid ${pid}`);
  if (pid === process.pid) throw new Error('refusing to kill the recorder itself');
}

/** @typedef {{ pid: number, ppid: number, createdMs: number }} ProcRow createdMs is 0 when unknown */

/** @returns {ProcRow[]} every process on the machine */
function processRows() {
  /** @type {string} */
  let out = '';
  if (process.platform === 'win32') {
    const query =
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }";
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (r.status !== 0) throw new Error(`could not list processes: ${(r.stderr || r.error?.message || '').trim()}`);
    out = r.stdout;
  } else {
    const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) throw new Error(`could not list processes: ${(r.stderr || r.error?.message || '').trim()}`);
    out = r.stdout;
  }
  /** @type {ProcRow[]} */
  const rows = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(.+?))?\s*$/.exec(line);
    if (!m) continue;
    const created = m[3] ? (/^\d+$/.test(m[3]) ? Number(m[3]) : Date.parse(m[3])) : 0;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), createdMs: Number.isFinite(created) ? created : 0 });
  }
  return rows;
}

/**
 * Descendants of `pid` in a process table. A parent id alone is not proof: Windows never clears ParentProcessId, and a
 * pid can be reused, so an unrelated process may still name a long-dead parent with the same number. A candidate is
 * accepted only if it was created at or after `since` (epoch ms); rows with an unknown creation time are accepted.
 * Pure, so it is tested with a fake table.
 * @param {ProcRow[]} rows @param {number} pid @param {number} since @returns {number[]} sorted pids
 */
export function findDescendants(rows, pid, since) {
  /** @type {Map<number, ProcRow[]>} */
  const byParent = new Map();
  for (const row of rows) {
    if (row.pid === row.ppid) continue;
    if (row.createdMs > 0 && row.createdMs < since) continue;
    const list = byParent.get(row.ppid) ?? [];
    list.push(row);
    byParent.set(row.ppid, list);
  }
  /** @type {number[]} */
  const found = [];
  const queue = [pid];
  const seen = new Set([pid]);
  while (queue.length) {
    const next = /** @type {number} */ (queue.shift());
    for (const child of byParent.get(next) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child.pid);
      queue.push(child.pid);
    }
  }
  return found.sort((x, y) => x - y);
}

/**
 * @param {number} pid
 * @param {{ since?: number }} [opts] only processes created at or after this time (epoch ms) count; default: any
 * @returns {number[]} all descendants of pid, sorted
 */
export function listChildren(pid, opts = {}) {
  return findDescendants(processRows(), pid, opts.since ?? 0);
}

/** @param {number} pid @returns {void} */
export function killTree(pid) {
  checkPid(pid);
  if (process.platform === 'win32') {
    // exit code 128 = no such process: already gone, which is fine.
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // group or process already gone
    }
  }
}

/**
 * Environment for a child: process.env plus overrides (undefined deletes), CLAUDECODE always removed in any case.
 * @param {Record<string, string | undefined> | undefined} overrides
 * @returns {NodeJS.ProcessEnv}
 */
export function childEnv(overrides) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, ...(overrides ?? {}) };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'CLAUDECODE' || env[key] === undefined) delete env[key];
  }
  return /** @type {NodeJS.ProcessEnv} */ (env);
}

/**
 * @typedef {{ command: string, args: string[], cwd: string, env?: Record<string,string|undefined>, input?: string,
 *   timeoutMs: number, onLine?: (line: string) => void | 'abort', graceAfterExitMs?: number, log?: (msg: string) => void }} ProcessOptions
 * @typedef {{ exitCode: number | null, timedOut: boolean, aborted: boolean, lines: string[], stderr: string, pid: number,
 *   childrenLeft: number[], ramBeforeGb: number, ramAfterGb: number, durationMs: number }} ProcessResult
 */

/**
 * Run one program to completion (or kill), collecting stdout lines. Always cleans up the tree.
 * @param {ProcessOptions} opts @returns {Promise<ProcessResult>}
 */
export async function runProcess(opts) {
  const log = opts.log ?? ((m) => console.error(m));
  const ramBeforeGb = freeRamGb();
  log(`[ram] free ${ramBeforeGb.toFixed(2)} GB before ${path.basename(opts.command)}`);
  const started = Date.now();
  // Descendants must be younger than this (1 s of slack for clock rounding): see findDescendants.
  const since = started - 1000;
  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: childEnv(opts.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  const pid = child.pid;
  const isRunning = () => child.exitCode === null && child.signalCode === null;
  /** Pids are reused: never signal the child's pid once it has exited. */
  const killIfRunning = () => {
    if (pid && isRunning()) killTree(pid);
  };
  /** @type {string[]} */
  const lines = [];
  let stderr = '';
  let partial = '';
  let timedOut = false;
  let aborted = false;
  /** @type {Error | null} */
  let spawnError = null;
  /** @type {NodeJS.Timeout[]} */
  const timers = [];

  /** @param {string} line */
  const takeLine = (line) => {
    lines.push(line);
    if (opts.onLine && !aborted) {
      let verdict;
      try {
        verdict = opts.onLine(line);
      } catch (e) {
        log(`[proc] onLine threw: ${e instanceof Error ? e.message : String(e)}`);
        verdict = 'abort';
      }
      if (verdict === 'abort') {
        aborted = true;
        killIfRunning();
      }
    }
  };

  /** @type {(code: number | null) => void} */
  let finish = () => {};
  const closed = new Promise((resolve) => {
    finish = resolve;
  });
  child.on('error', (e) => {
    spawnError = e;
    finish(null);
  });
  child.on('close', (code) => finish(code));
  child.on('exit', (code) => {
    // A grandchild may still hold the pipes open: do not wait for 'close' for ever.
    timers.push(setTimeout(() => finish(code), opts.graceAfterExitMs ?? 1500));
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    partial += chunk;
    let nl;
    while ((nl = partial.indexOf('\n')) >= 0) {
      const line = partial.slice(0, nl).replace(/\r$/, '');
      partial = partial.slice(nl + 1);
      takeLine(line);
    }
  });
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 65536) stderr += chunk;
  });
  child.stdin.on('error', () => {
    // the child may exit before reading its input: not an error here
  });
  child.stdin.end(opts.input ?? '');

  /** @type {number | null} */
  let exitCode = null;
  /** @type {number[]} */
  let childrenLeft = [];
  try {
    if (pid) {
      timers.push(
        setTimeout(() => {
          if (isRunning()) {
            timedOut = true;
            killIfRunning();
          }
        }, opts.timeoutMs),
      );
    }
    exitCode = /** @type {number | null} */ (await closed);
    if (partial) takeLine(partial.replace(/\r$/, ''));
  } finally {
    for (const t of timers) clearTimeout(t);
    if (pid) {
      // Descendants first (an orphan whose parent exited is only reachable by its recorded parent id), then the tree.
      const stillRunning = isRunning();
      /** @type {number[]} */
      let kids = [];
      let listFailed = false;
      try {
        kids = listChildren(pid, { since });
      } catch (e) {
        listFailed = true;
        log(`[proc] could not list children: ${e instanceof Error ? e.message : String(e)}`);
      }
      for (const kid of kids) {
        try {
          killTree(kid);
        } catch {
          // already gone
        }
      }
      try {
        killIfRunning();
      } catch {
        // already gone
      }
      // Nothing to verify when the child had already exited on its own and had no descendants.
      if (kids.length > 0 || stillRunning || listFailed) {
        for (let attempt = 0; attempt < 5; attempt++) {
          childrenLeft = listChildren(pid, { since });
          if (childrenLeft.length === 0) break;
          await sleep(300);
        }
      }
    }
    child.stdout.destroy();
    child.stderr.destroy();
  }
  const ramAfterGb = freeRamGb();
  log(`[ram] free ${ramAfterGb.toFixed(2)} GB after ${path.basename(opts.command)}`);
  if (spawnError) throw new Error(`could not start ${opts.command}: ${/** @type {Error} */ (spawnError).message}`);
  /** @type {ProcessResult} */
  const result = {
    exitCode,
    timedOut,
    aborted,
    lines,
    stderr,
    pid: /** @type {number} */ (pid),
    childrenLeft,
    ramBeforeGb,
    ramAfterGb,
    durationMs: Date.now() - started,
  };
  if (childrenLeft.length > 0) {
    throw Object.assign(new Error(`child processes left after ${opts.command}: ${childrenLeft.join(', ')}`), { result });
  }
  return result;
}

/**
 * @param {{ args: string[], prompt: string, cwd: string, env?: Record<string,string|undefined>, timeoutMs: number,
 *   maxTurns?: number, onLine?: (line: string) => void | 'abort', command?: string, commandArgs?: string[],
 *   log?: (msg: string) => void }} opts
 * `command`/`commandArgs` override the executable (used by the fake-child test).
 * @returns {Promise<ProcessResult & { abortReason?: 'callback' | 'turns' }>}
 */
export async function runClaude(opts) {
  const command = opts.command ?? process.env.CLAUDE_BIN ?? 'claude';
  if (/\.(cmd|bat)$/i.test(command)) {
    throw new Error(`${command} is a batch file and cannot be started without a shell; point CLAUDE_BIN at claude.exe`);
  }
  /** @type {'callback' | 'turns' | undefined} */
  let abortReason;
  const seen = new Set();
  const result = await runProcess({
    command,
    args: opts.command ? (opts.commandArgs ?? []) : opts.args,
    cwd: opts.cwd,
    env: opts.env,
    input: opts.prompt,
    timeoutMs: opts.timeoutMs,
    log: opts.log,
    onLine: (line) => {
      if (opts.maxTurns && line.includes('"type":"assistant"')) {
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'assistant' && !ev.parent_tool_use_id && ev.message && typeof ev.message.id === 'string') {
            seen.add(ev.message.id);
            if (seen.size > opts.maxTurns) {
              abortReason = 'turns';
              return 'abort';
            }
          }
        } catch {
          // not a JSON line: ignore for counting
        }
      }
      if (opts.onLine && opts.onLine(line) === 'abort') {
        abortReason ??= 'callback';
        return 'abort';
      }
      return undefined;
    },
  });
  return abortReason ? { ...result, abortReason } : result;
}

/**
 * @param {string} ledgerPath
 * @param {Omit<import('../shared/types.js').SpendLedger['rows'][number], 'at'> & { at?: string }} row
 * @returns {import('../shared/types.js').SpendLedger}
 */
export function appendSpend(ledgerPath, row) {
  /** @type {import('../shared/types.js').SpendLedger} */
  let ledger = { totalUsd: 0, rows: [] };
  if (fs.existsSync(ledgerPath)) {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (!parsed || !Array.isArray(parsed.rows)) throw new Error(`spend ledger ${ledgerPath} has no rows array`);
    ledger = parsed;
  }
  ledger.rows.push({ ...row, at: row.at ?? new Date().toISOString() });
  const total = ledger.rows.reduce((sum, r) => sum + (Number.isFinite(r.costUsd) ? r.costUsd : 0), 0);
  ledger.totalUsd = Math.round(total * 1e6) / 1e6;
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const tmp = `${ledgerPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
  fs.renameSync(tmp, ledgerPath);
  return ledger;
}
