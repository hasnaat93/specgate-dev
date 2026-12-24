// Stop hook. OWNER: hooks worker. Contract (AC-9): run the stop check on the workspace. If it finds gaps and the hook
// input does not carry stop_hook_active: true, print { decision: 'block', reason: <gaps> } once; otherwise print
// nothing and exit 0 (the second Stop call, made after the block, carries stop_hook_active: true and is allowed).
// A crash must not trap the agent in a loop: on any internal error, or when the input cannot be read, allow
// (print nothing). Unlike PreToolUse this hook fails OPEN on purpose. No static imports, so a failing load is caught.
// All the logic is in hook-core.mjs.

const MAX_STDIN_BYTES = 262144;
const WATCHDOG_MS = Math.min(20000, Math.max(200, Number(process.env.SPECGATE_WATCHDOG_MS) || 20000));

process.on('uncaughtException', () => {
  process.exitCode = 0;
});
process.on('unhandledRejection', () => {
  process.exitCode = 0;
});

const watchdog = setTimeout(() => process.exit(0), WATCHDOG_MS);

/** @type {Buffer[]} */
const chunks = [];
let size = 0;
let oversize = false;

process.stdin.on('data', (chunk) => {
  size += chunk.length;
  if (size > MAX_STDIN_BYTES) {
    oversize = true;
    chunks.length = 0;
    return;
  }
  if (!oversize) chunks.push(chunk);
});
process.stdin.on('error', () => {});
process.stdin.on('close', () => {
  void finish();
});
process.stdin.on('end', () => {
  void finish();
});

let finished = false;
async function finish() {
  if (finished) return;
  finished = true;
  try {
    if (!oversize) {
      const { handleStop } = await import('./hook-core.mjs');
      const reason = handleStop({ raw: Buffer.concat(chunks).toString('utf8'), env: process.env, cwd: process.cwd() });
      if (reason !== null) process.stdout.write(JSON.stringify({ decision: 'block', reason }));
    }
  } catch {
    // allow
  }
  clearTimeout(watchdog);
  process.exitCode = 0;
}
