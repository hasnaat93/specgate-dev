// PreToolUse hook. OWNER: hooks worker. Plain Node, no build step.
// Contract (plan 3.5, AC-8): read stdin (cap 256 KB), build config and state from CLAUDE_PROJECT_DIR or the hook `cwd`,
// run the gate with a realpath callback, append an AuditRow (with the full state used) to .specgate/audit.jsonl, print
//   { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow'|'deny', permissionDecisionReason } }
// and exit 0. A call the gate allows prints 'allow' too, so a headless run does not stall on a permission prompt (this
// also means the gate's allow skips the interactive prompt for that call: teams that want their own prompts back should
// not install the hook as the only control).
//
// A crashing hook fails OPEN (exit 1 lets the tool call proceed), so this file has no static imports: the logic is
// loaded with import() inside the try block, and every failure, including an unhandled error, a stdin that never
// ends and an exception while loading, prints a deny. All the logic is in hook-core.mjs.

const MAX_STDIN_BYTES = 262144;
// How long to wait for stdin to end. SPECGATE_WATCHDOG_MS (200 to 20000) shortens it for the contract test.
const WATCHDOG_MS = Math.min(20000, Math.max(200, Number(process.env.SPECGATE_WATCHDOG_MS) || 20000));

let written = false;

/** @param {string} reason */
function printDeny(reason) {
  if (written) return;
  written = true;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
}

/** @param {unknown} e */
const why = (e) => (e instanceof Error ? e.message.split('\n')[0].slice(0, 160) : 'unknown error');

process.on('uncaughtException', (e) => {
  printDeny(`The specgate hook failed (${why(e)}), so the call is denied. Stop and report this to the user; do not retry the same call.`);
  process.exitCode = 0;
});
process.on('unhandledRejection', (e) => {
  printDeny(`The specgate hook failed (${why(e)}), so the call is denied. Stop and report this to the user; do not retry the same call.`);
  process.exitCode = 0;
});

const watchdog = setTimeout(() => {
  printDeny('The specgate hook got no complete input in time, so the call is denied. Stop and report this to the user.');
  process.stdout.write('', () => process.exit(0));
}, WATCHDOG_MS);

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
process.stdin.on('error', () => {
  // treated like an end of input: the empty or partial text is not valid JSON and is denied
});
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
    const { handlePreToolUse } = await import('./hook-core.mjs');
    const output = handlePreToolUse({ raw: Buffer.concat(chunks).toString('utf8'), oversize, env: process.env, cwd: process.cwd() });
    if (!written && output !== null) {
      written = true;
      process.stdout.write(JSON.stringify(output));
    }
  } catch (e) {
    printDeny(`The specgate hook failed (${why(e)}), so the call is denied. Stop and report this to the user; do not retry the same call.`);
  }
  clearTimeout(watchdog);
  process.exitCode = 0;
}
