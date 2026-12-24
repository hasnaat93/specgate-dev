// record/claude.mjs: the flag list (plan 3.6), the child environment, and the spend ledger. No real claude call, no spend.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPhaseArgs, childEnv, appendSpend, freeRamGb, runProcess, runClaude } from '../record/claude.mjs';

const PLUGIN = path.join(os.tmpdir(), 'dir with space', 'plugin');

test('buildPhaseArgs gives exactly the flags of plan 3.6, in order', () => {
  assert.deepEqual(buildPhaseArgs({ plugin: PLUGIN, model: 'claude-opus-5-6', effort: 'low', maxBudgetUsd: 1.6 }), [
    '-p',
    '--plugin-dir', PLUGIN,
    '--setting-sources', '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--model', 'claude-opus-5-6',
    '--effort', 'low',
    '--tools', 'Read,Glob,Grep,Write,Edit,Bash,Skill,Agent',
    '--permission-mode', 'acceptEdits',
    '--max-budget-usd', '1.6',
    '--output-format', 'stream-json',
    '--verbose',
  ]);
});

test('buildPhaseArgs: the setting-sources value is an empty argument, the plugin path stays one argument', () => {
  const args = buildPhaseArgs({ plugin: PLUGIN, model: 'm', effort: 'low', maxBudgetUsd: 0.5 });
  const at = args.indexOf('--setting-sources');
  assert.ok(at >= 0);
  assert.equal(args[at + 1], '');
  assert.equal(args[args.indexOf('--plugin-dir') + 1], PLUGIN);
  assert.ok(PLUGIN.includes(' '));
  assert.ok(!args.some((a) => a !== PLUGIN && a.includes(' ')), 'no argument is split or quoted by this module');
});

test('buildPhaseArgs: flags that must not be there, and the ones that must', () => {
  const args = buildPhaseArgs({ plugin: PLUGIN, model: 'm', effort: 'low', maxBudgetUsd: 0.5 });
  // skills do not load with it (plan section 0)
  assert.ok(!args.includes('--disable-slash-commands'));
  // no way to skip the permission system, no session file, no MCP outside the plugin
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--allowedTools') && !args.includes('--allowed-tools'));
  for (const required of ['--strict-mcp-config', '--no-session-persistence', '--verbose']) assert.ok(args.includes(required), required);
  // the prompt is never an argument: it goes on stdin (Windows command lines are short)
  assert.equal(args[0], '-p');
  assert.ok(args.length > 0 && !args.some((a) => a.includes('prompt')));
});

test('buildPhaseArgs: optional tools list and appended system prompt', () => {
  const args = buildPhaseArgs({ plugin: PLUGIN, model: 'm', effort: 'high', maxBudgetUsd: 2, tools: 'Read,Glob', appendSystemPrompt: 'Follow CLAUDE.md.' });
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob');
  assert.equal(args[args.indexOf('--effort') + 1], 'high');
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '2');
  assert.deepEqual(args.slice(-2), ['--append-system-prompt', 'Follow CLAUDE.md.']);
  assert.ok(!buildPhaseArgs({ plugin: PLUGIN, model: 'm', effort: 'low', maxBudgetUsd: 1 }).includes('--append-system-prompt'));
});

test('buildPhaseArgs rejects missing or unusable values', () => {
  const ok = { plugin: PLUGIN, model: 'm', effort: 'low', maxBudgetUsd: 1 };
  assert.throws(() => buildPhaseArgs({ ...ok, plugin: '' }), /plugin/);
  assert.throws(() => buildPhaseArgs({ ...ok, model: '' }), /model/);
  assert.throws(() => buildPhaseArgs({ ...ok, effort: '' }), /effort/);
  for (const bad of [0, -1, NaN, Infinity, /** @type {any} */ ('1')]) {
    assert.throws(() => buildPhaseArgs({ ...ok, maxBudgetUsd: bad }), /maxBudgetUsd/, String(bad));
  }
});

test('childEnv removes CLAUDECODE in any letter case, applies overrides, deletes undefined values', () => {
  const saved = { ...process.env };
  try {
    process.env.CLAUDECODE = '1';
    process.env.KEEP_ME = 'kept';
    const env = childEnv({ CUSTOM: 'x', KEEP_ME: undefined, Claudecode: '1' });
    assert.ok(!Object.keys(env).some((k) => k.toUpperCase() === 'CLAUDECODE'));
    assert.equal(env.CUSTOM, 'x');
    assert.ok(!('KEEP_ME' in env));
    assert.ok(Object.keys(env).length > 3, 'the rest of the parent environment is passed on');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('a child gets the prompt on stdin, no CLAUDECODE, the env overrides, and every argument intact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn args '));
  const script = path.join(dir, 'echo.mjs');
  fs.writeFileSync(
    script,
    `let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  console.log(JSON.stringify({
    claudecode: Object.keys(process.env).filter((k) => k.toUpperCase() === 'CLAUDECODE'),
    custom: process.env.CUSTOM_VALUE,
    argv: process.argv.slice(2),
    stdinLength: input.length,
    stdinHead: input.slice(0, 12),
    stdinTail: input.slice(-12),
    cwdBase: process.cwd().split(/[\\\\/]/).pop(),
  }));
});
`,
  );
  const saved = process.env.CLAUDECODE;
  process.env.CLAUDECODE = '1';
  try {
    const prompt = 'héllo wörld 😀 '.repeat(20000) + 'END-OF-PROMPT';
    const oddArgs = ['', 'two words', 'quote"inside', '--flag=a b'];
    const logs = /** @type {string[]} */ ([]);
    const viaRunClaude = await runClaude({
      args: [],
      command: process.execPath,
      commandArgs: [script, ...oddArgs],
      prompt,
      cwd: dir,
      env: { CUSTOM_VALUE: 'yes' },
      timeoutMs: 30000,
      log: (m) => logs.push(m),
    });
    assert.equal(viaRunClaude.exitCode, 0);
    const seen = JSON.parse(viaRunClaude.lines[0]);
    assert.deepEqual(seen.claudecode, []);
    assert.equal(seen.custom, 'yes');
    assert.deepEqual(seen.argv, oddArgs);
    assert.equal(seen.stdinLength, prompt.length);
    assert.equal(seen.stdinHead, prompt.slice(0, 12));
    assert.equal(seen.stdinTail, 'END-OF-PROMPT'.slice(-12));
    assert.equal(seen.cwdBase, path.basename(dir));
    assert.ok(path.basename(dir).includes(' '));
    // free RAM is logged before and after, and returned
    assert.equal(logs.filter((l) => /^\[ram\] free [\d.]+ GB before/.test(l)).length, 1);
    assert.equal(logs.filter((l) => /^\[ram\] free [\d.]+ GB after/.test(l)).length, 1);
    assert.ok(viaRunClaude.ramBeforeGb > 0 && viaRunClaude.ramAfterGb > 0);

    // the same arguments through runProcess (what runClaude uses for the real flags)
    const direct = await runProcess({ command: process.execPath, args: [script, ...oddArgs], cwd: dir, input: 'x', timeoutMs: 30000, log: () => {} });
    assert.deepEqual(JSON.parse(direct.lines[0]).argv, oddArgs);
    assert.deepEqual(direct.childrenLeft, []);
  } finally {
    if (saved === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a program that does not exist is reported, not hung on; batch files are refused', async () => {
  await assert.rejects(
    runClaude({ args: [], command: 'specgate-no-such-program-xyz', prompt: '', cwd: os.tmpdir(), timeoutMs: 5000, log: () => {} }),
    /could not start/,
  );
  await assert.rejects(
    runClaude({ args: [], command: 'C:\\somewhere\\claude.cmd', prompt: '', cwd: os.tmpdir(), timeoutMs: 5000, log: () => {} }),
    /batch file/,
  );
});

test('freeRamGb is a positive number of GB', () => {
  const gb = freeRamGb();
  assert.ok(Number.isFinite(gb) && gb > 0 && gb < 4096);
  assert.ok(Math.abs(gb - os.freemem() / 1024 ** 3) < 1);
});

test('appendSpend: creates the ledger, appends, recomputes the total, never touches the real ledger', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-'));
  const ledger = path.join(dir, 'nested', 'results', 'spend.json');
  try {
    assert.ok(!path.resolve(ledger).includes(path.join('evals', 'results')), 'tests must not use the real ledger');
    const first = appendSpend(ledger, { runId: 'feature-overdue', phase: 'analyse', costUsd: 0.1, inputTokens: 10, outputTokens: 20, endReason: 'completed', at: '2026-01-01T00:00:00.000Z' });
    assert.equal(first.totalUsd, 0.1);
    const second = appendSpend(ledger, { runId: 'feature-overdue', phase: 'resolve', costUsd: 0.2, inputTokens: 1, outputTokens: 2, endReason: 'budget' });
    assert.equal(second.totalUsd, 0.3, 'floating point noise is rounded away');
    assert.equal(second.rows.length, 2);
    assert.match(second.rows[1].at, /^\d{4}-\d\d-\d\dT/);
    const onDisk = JSON.parse(fs.readFileSync(ledger, 'utf8'));
    assert.deepEqual(onDisk, second);
    assert.equal(onDisk.rows[0].at, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(fs.readdirSync(path.dirname(ledger)), ['spend.json'], 'no temp file is left behind');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('appendSpend: a ledger that is not valid is an error and is left as it was', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-bad-'));
  const ledger = path.join(dir, 'spend.json');
  try {
    for (const bad of ['{ broken', '{"totalUsd":0}', 'null']) {
      fs.writeFileSync(ledger, bad);
      assert.throws(() => appendSpend(ledger, { runId: 'r', phase: 'p', costUsd: 1, inputTokens: 0, outputTokens: 0, endReason: 'completed' }));
      assert.equal(fs.readFileSync(ledger, 'utf8'), bad);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('record/run.mjs main: bad arguments exit 2 before anything is started, the default model is the one the caps are sized for', async () => {
  const { main, DEFAULT_MODEL } = await import('../record/run.mjs');
  assert.equal(DEFAULT_MODEL, 'claude-haiku-5-5');
  const err = console.error;
  /** @type {string[]} */
  const seen = [];
  console.error = (m) => seen.push(String(m));
  try {
    assert.equal(await main([]), 2);
    assert.equal(await main(['no-such-run']), 2);
    assert.equal(await main(['feature-overdue', '--bogus']), 2);
    assert.equal(await main(['feature-overdue', '--model']), 2);
    assert.equal(await main(['feature-overdue', '--model', '  ']), 2);
    assert.equal(await main(['feature-overdue', 'skip-the-spec']), 2);
  } finally {
    console.error = err;
  }
  assert.ok(seen.every((m) => m.includes('--model <name>')), 'every refusal prints the usage with the model flag');
});
