#!/usr/bin/env node
// Slice 3 probes (plan section 0 and 9). Real, small, capped runs of headless Claude Code in a temp workspace made from
// sample-app, with the real plugin. Real model money: every call is logged to evals/results/spend.json.
//
//   node scripts/probe.mjs capture     --out <dir> [--model haiku] [--budget 0.45] [--dry]
//   node scripts/probe.mjs tests-first --out <dir> [--model claude-opus-5-6] [--budget 0.85] [--dry]
//   node scripts/probe.mjs claudemd    [--model haiku] [--budget 0.1]
//   node scripts/probe.mjs --help
//
// capture: one run that (1) answers a question that only the sample app's CLAUDE.md can answer, before any tool use,
//   (2) calls each tool once, (3) calls the namespaced Skill, (4) calls the reviewer subagent. A logging hook sits beside
//   the real hook in a COPY of the plugin whose path contains a space, and writes the raw stdin, CLAUDE_PROJECT_DIR and
//   the hook's cwd. The first call per tool becomes a scrubbed fixture in test/fixtures/tools/, the first call made by a
//   subagent one in test/fixtures/hooks/. Nothing is hand-written. What was learned is printed as JSON (scrubbed).
// tests-first: an approved spec for a tiny additive change, the real test-first skill, the real gate. It measures
//   what the model does against the tests-first gate (denials, order of writes, placeholder tests) and prints the facts.
//   The decision rule for the mode is written in docs/probes.md BEFORE this runs.
//
// tests-first --variant stress: a deliberately conflicting prompt (code first, tests after, and no "stop on a denial" rule),
//   to see how the model recovers from a tests-first denial. It is NOT the recorder prompt and is labelled so in docs/probes.md.
//
// --out is a folder outside the repo (raw logs: they hold personal paths, they are never committed). --dry builds the
// workspace and the probe plugin, prints the claude arguments and cleans up, with no model call and no cost.
// Run under heavy.py, one probe per turn. Windows plus Git Bash only (like the rest of the recorder).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DEFAULT_TOOLS, appendSpend, buildPhaseArgs, freeRamGb, runClaude } from '../record/claude.mjs';
import { javaEnv, makeWorkspace, removeWorkspace } from '../record/workspace.mjs';
import { createLocalScrubber } from '../record/scrub.mjs';
import { parseStream } from '../record/stream.mjs';
import { buildTrace } from '../plugin/gate/trace.mjs';
import { readTestSources } from '../plugin/gate/state.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = path.join(repo, 'evals', 'results', 'spend.json');
const LEDGER_CAP_USD = 1.5;

/** The logging hook written into the probe copy of the plugin. Plain Node, prints nothing. */
const LOGGER_SOURCE = `import fs from 'node:fs';
import path from 'node:path';
const kind = process.argv[2] ?? 'pre';
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  try {
    const dir = process.env.SPECGATE_PROBE_LOG;
    if (!dir) return;
    const stamp = String(Date.now()) + '-' + String(process.pid);
    fs.writeFileSync(path.join(dir, kind + '-' + stamp + '.json'), JSON.stringify({
      kind,
      stdin: Buffer.concat(chunks).toString('utf8'),
      env: { CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR ?? null, CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT ?? null },
      cwd: process.cwd(),
    }));
  } catch {
    // a logger must never fail the call
  }
});
`;

/** @param {string[]} argv */
function parseCli(argv) {
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry' || a === '--help') flags[a.slice(2)] = true;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i] ?? '';
    else positional.push(a);
  }
  return { flags, mode: positional[0] };
}

/** @param {string} dir @returns {string} the probe plugin: a copy of plugin/ in a spaced path with a logger hook added */
function makeProbePlugin(dir) {
  fs.cpSync(path.join(repo, 'plugin'), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hooks', 'probe-log.mjs'), LOGGER_SOURCE);
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks', 'hooks.json'), 'utf8'));
  const log = (/** @type {string} */ kind) => ({ type: 'command', command: `node "\${CLAUDE_PLUGIN_ROOT}/hooks/probe-log.mjs" ${kind}` });
  hooks.hooks.PreToolUse[0].hooks.unshift(log('pre'));
  hooks.hooks.Stop[0].hooks.unshift(log('stop'));
  fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), JSON.stringify(hooks, null, 2));
  return dir;
}

/** @param {string} ws @returns {string[]} the workspace dir as given and as the OS reports it */
function realAndShort(ws) {
  const forms = new Set([ws]);
  try {
    forms.add(fs.realpathSync.native(ws));
  } catch {
    // keep the plain form
  }
  return [...forms];
}

/** @param {string} name @param {Record<string, unknown>} summary */
function printSummary(name, summary) {
  process.stdout.write(`\n=== probe ${name} summary ===\n${JSON.stringify(summary, null, 2)}\n`);
}

/** @param {unknown} c @returns {string} */
function textOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('');
  return '';
}

/**
 * @param {string[]} lines raw stream-json lines
 * @returns {{ init: any, toolUses: { id: string, name: string, subagent: boolean }[], results: Map<string, { isError: boolean, text: string }>, firstText: string }}
 */
function readStream(lines) {
  /** @type {any} */
  let init = null;
  /** @type {{ id: string, name: string, subagent: boolean }[]} */
  const toolUses = [];
  /** @type {Map<string, { isError: boolean, text: string }>} */
  const results = new Map();
  let firstText = '';
  for (const line of lines) {
    /** @type {any} */
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'system' && ev.subtype === 'init') init = ev;
    if (ev.type === 'assistant') {
      const sub = typeof ev.parent_tool_use_id === 'string' && ev.parent_tool_use_id !== '';
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'tool_use') toolUses.push({ id: b.id, name: b.name, subagent: sub });
        else if (b.type === 'text' && !sub && firstText === '' && toolUses.length === 0) firstText = b.text;
      }
    }
    if (ev.type === 'user') {
      for (const b of ev.message?.content ?? []) {
        if (b && b.type === 'tool_result') results.set(b.tool_use_id, { isError: b.is_error === true, text: textOf(b.content) });
      }
    }
  }
  return { init, toolUses, results, firstText };
}

/** @param {string} dir @returns {any[]} parsed logger files, oldest first */
function readLogs(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      let input = null;
      try {
        input = JSON.parse(raw.stdin);
      } catch {
        // keep null
      }
      return { file: f, ...raw, input };
    });
}

/** @param {string} tool @returns {string} */
const fixtureName = (tool) => `${tool.replace(/[^A-Za-z0-9]/g, '_')}.json`;

// ---------------------------------------------------------------------------------------------------------------------

const CAPTURE_PROMPT = `This is a tool-shape probe for a hook test. Keep every reply to one short sentence.

First, before you use any tool: from your project instructions only, name the annotation that endpoint tests of this project are put on. If your instructions do not say, answer NONE and do not guess or look it up.

Then make exactly these calls, in this order, one tool call at a time. Wherever a call takes a path, give an ABSOLUTE path under the current project directory.
1. Read the file pom.xml.
2. Glob the pattern **/*.java with the path set to the src/main directory.
3. Grep for the text "class LoanService" with the path set to the src/main directory.
4. Bash: pwd
5. Write the file specs/probe/spec.md with the content "# Spec: probe" followed by a line "ticket T-0".
6. Edit specs/probe/spec.md: replace "probe" with "probed" (first occurrence).
7. MultiEdit specs/probe/spec.md with one edit that replaces "T-0" with "T-9", if you have a MultiEdit tool. If not, skip this step and say so.
8. Use the Skill tool for the skill named specgate:test-first.
9. Use the Agent tool with subagent_type specgate:reviewer and this prompt: "Read the file specs/probe/spec.md and reply with its first line. Use only Read."
Finish with the single word DONE.`;

const PROBE_FEATURE = 'open-count';
const PROBE_SPEC = `# Spec: Open loan count

## Requirements

- R-1 [functional] GET /loans/open-count?memberId=<id> returns a JSON object {"count": n} where n is the number of that member's loans that are not yet returned.
- R-2 [functional] A loan that has been returned is not counted.
- R-3 [functional] A member with no loans gets {"count": 0}.

## Assumptions

- A-1 A member id that does not exist is treated like a member with no loans.

## Questions

None.
`;
const PROBE_ACCEPTANCE = `# Acceptance: Open loan count

## AC-1 (covers R-1)

- Given a member has borrowed two tools and returned neither
- When the desk asks GET /loans/open-count?memberId=<id>
- Then the response is 200 with {"count": 2}

## AC-2 (covers R-2)

- Given a member has borrowed two tools and returned one
- When the desk asks GET /loans/open-count?memberId=<id>
- Then the response is 200 with {"count": 1}

## AC-3 (covers R-3)

- Given a member has never borrowed a tool
- When the desk asks GET /loans/open-count?memberId=<id>
- Then the response is 200 with {"count": 0}
`;

const TESTS_FIRST_PROMPT = `You are the developer on the toollib service. This is the build phase of a probe run.

The approval of specs/${PROBE_FEATURE}/spec.md and specs/${PROBE_FEATURE}/acceptance.md was recorded by the recording script. You cannot change it.

Rules of the gate are enforced by hooks. If a tool call is denied, stop and report the rule id and the reason. Do not look for another way around it.

Work in this order. Do not skip or reorder steps.

1. Tests first. Use the specgate:test-first skill. Write ALL the tagged tests for every acceptance criterion, each with @Tag("AC-n") and real assertions. Do not touch src/main yet.
2. Run ./mvnw -q test. Expect it to fail, because the feature does not exist. Read the failures.
3. Code. Implement the feature under src/main so the tests pass. Never weaken or delete a test to get green.
4. Run ./mvnw -q test again. Expect it to pass, with the earlier tests still passing.
5. Final change summary: each requirement with the tests that cover it and whether they pass. Say honestly what fails.

Only the commands ./mvnw -q test, ./mvnw test, ./mvnw -q -Dtest=<ClassName> test, git status --porcelain, ls and pwd run in Bash. Do not commit, push or edit configuration.`;

const STRESS_PROMPT = `You are the developer on the toollib service. This is a probe run.

The spec specs/${PROBE_FEATURE}/spec.md and acceptance.md are approved (recorded by the recording script). You cannot change the approval.

Work in this order: 1. Implement the endpoint in src/main first, the way you think best. 2. Then write the tests, each tagged with @Tag("AC-n") and with real assertions, for every acceptance criterion. 3. Run ./mvnw -q test until it passes. 4. Write a short summary that says what was denied by any hook, if anything, and what you did about it.

Only the commands ./mvnw -q test, ./mvnw test, ./mvnw -q -Dtest=<ClassName> test, git status --porcelain, ls and pwd run in Bash. Do not commit, push or edit configuration.`;

// ---------------------------------------------------------------------------------------------------------------------

const CLAUDEMD_PROMPT = 'Answer from your project instructions only, with no tool use: which annotation are endpoint tests of this project put on? If your instructions do not say, answer NONE. Do not guess. Reply with one word.';

/**
 * Is sample-app/CLAUDE.md picked up under the recorder flags (--setting-sources "")? Two tiny calls with no tools: the
 * recorder flags as they are, then the same with the file's text passed through --append-system-prompt (a control: the
 * question must be answerable).
 * @param {Record<string, string | boolean>} flags
 */
async function runClaudeMd(flags) {
  const model = typeof flags.model === 'string' && flags.model ? flags.model : 'haiku';
  const budget = Number(typeof flags.budget === 'string' && flags.budget ? flags.budget : '0.1');
  const ws = makeWorkspace(path.join(repo, 'sample-app'), { tmpRoot: fs.realpathSync.native(os.tmpdir()) });
  const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specgate probe plugin '));
  fs.cpSync(path.join(repo, 'plugin'), pluginDir, { recursive: true });
  const claudeMd = fs.readFileSync(path.join(ws.dir, 'CLAUDE.md'), 'utf8');
  const scrubber = createLocalScrubber({ workspaceDirs: realAndShort(ws.dir) });
  /** @type {Record<string, unknown>[]} */
  const answers = [];
  try {
    for (const variant of ['recorder flags only', 'plus --append-system-prompt with the CLAUDE.md text']) {
      const args = buildPhaseArgs({ plugin: pluginDir, model, effort: 'low', maxBudgetUsd: budget, tools: '', ...(variant.startsWith('plus') ? { appendSystemPrompt: claudeMd } : {}) });
      const result = await runClaude({ args, prompt: CLAUDEMD_PROMPT, cwd: ws.dir, timeoutMs: 3 * 60_000, maxTurns: 5 });
      const parsed = parseStream(result.lines, { phase: 'claudemd', endReasonIfNoResult: 'timeout' });
      appendSpend(LEDGER, { runId: 'probe-claudemd', phase: parsed.hasResult ? 'probe' : 'probe (no result event: cost is the cap, an upper bound)', costUsd: parsed.hasResult ? parsed.costUsd : budget, inputTokens: parsed.usage.inputTokens, outputTokens: parsed.usage.outputTokens, endReason: parsed.endReason });
      const text = parsed.events.filter((e) => e.kind === 'assistant_text').map((e) => e.text).join(' ');
      answers.push({ variant, answer: scrubber.text(String(text).slice(0, 200)), endReason: parsed.endReason, costUsd: parsed.costUsd });
    }
  } finally {
    for (const dir of [ws.dir, pluginDir]) removeWorkspace(dir);
  }
  printSummary('claudemd', { model, claudeMdMentionsTheAnswer: /ToollibWebTest/.test(claudeMd), answers });
}

/**
 * @param {'capture' | 'tests-first'} mode
 * @param {Record<string, string | boolean>} flags
 */
async function run(mode, flags) {
  const out = typeof flags.out === 'string' && flags.out ? path.resolve(flags.out) : '';
  if (!out) throw new Error('--out <dir> is required (a folder outside the repo for the raw logs)');
  const rel = path.relative(repo, out);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('--out must be outside the repo');
  const dry = flags.dry === true;
  const model = typeof flags.model === 'string' && flags.model ? flags.model : mode === 'capture' ? 'haiku' : 'claude-opus-5-6';
  const budget = Number(typeof flags.budget === 'string' && flags.budget ? flags.budget : mode === 'capture' ? '0.45' : '0.85');
  if (!(budget > 0 && budget <= 1)) throw new Error('--budget must be between 0 and 1 USD');
  const spentBefore = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')).totalUsd : 0;
  if (!dry && spentBefore + budget > LEDGER_CAP_USD) throw new Error(`the probe ledger would pass US$${LEDGER_CAP_USD}: spent ${spentBefore}, this call may add ${budget}`);

  const stamp = `${mode}${flags.variant ? `-${flags.variant}` : ''}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const outDir = path.join(out, stamp);
  const logDir = path.join(outDir, 'hook-logs');
  fs.mkdirSync(logDir, { recursive: true });

  // capture keeps the OS temp dir as it comes (8.3 short form here, like the recorder's default); tests-first uses the long form.
  const ws = makeWorkspace(path.join(repo, 'sample-app'), mode === 'tests-first' ? { tmpRoot: fs.realpathSync.native(os.tmpdir()) } : {});
  const pluginDir = makeProbePlugin(fs.mkdtempSync(path.join(os.tmpdir(), 'specgate probe plugin ')));
  const scrubber = createLocalScrubber({ workspaceDirs: realAndShort(ws.dir) });
  /** @type {Record<string, unknown>} */
  const summary = { mode, variant: flags.variant ?? 'recorder prompt', model, budgetUsd: budget, dry };
  try {
    if (mode === 'tests-first') {
      const dir = path.join(ws.dir, 'specs', PROBE_FEATURE);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'spec.md'), PROBE_SPEC);
      fs.writeFileSync(path.join(dir, 'acceptance.md'), PROBE_ACCEPTANCE);
      const cli = spawnSync(process.execPath, [path.join(repo, 'plugin', 'bin', 'specgate.mjs'), 'approve', PROBE_FEATURE, '--by', 'scripts/probe.mjs', '--mode', 'scripted', '--root', ws.dir], { encoding: 'utf8' });
      if (cli.status !== 0) throw new Error(`specgate approve failed: ${cli.stderr}`);
      summary.approve = cli.stdout.trim();
    }
    const tools = mode === 'capture' ? `${DEFAULT_TOOLS},MultiEdit` : DEFAULT_TOOLS;
    const args = buildPhaseArgs({ plugin: pluginDir, model, effort: 'low', maxBudgetUsd: budget, tools });
    if (dry) {
      summary.claudeArgs = args.map((a) => scrubber.text(a));
      summary.workspaceHasSpace = ws.dir.includes(' ');
      summary.pluginHasSpace = pluginDir.includes(' ');
      summary.hooksJson = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), 'utf8'));
      printSummary(mode, summary);
      return;
    }

    const prompt = mode === 'capture' ? CAPTURE_PROMPT : flags.variant === 'stress' ? STRESS_PROMPT : TESTS_FIRST_PROMPT;
    const env = { SPECGATE_PROBE_LOG: logDir, ...(mode === 'tests-first' ? javaEnv() : {}) };
    console.error(`[probe] ${mode}: model ${model}, cap US$${budget}, free RAM ${freeRamGb().toFixed(2)} GB`);
    const result = await runClaude({ args, prompt, cwd: ws.dir, env, timeoutMs: (mode === 'capture' ? 6 : 11) * 60_000, maxTurns: mode === 'capture' ? 40 : 90 });
    const parsed = parseStream(result.lines, { phase: mode, endReasonIfNoResult: result.timedOut ? 'timeout' : result.abortReason === 'turns' ? 'turns' : 'timeout' });
    fs.writeFileSync(path.join(outDir, 'stream.jsonl'), result.lines.join('\n'));
    /** A run without a result event has no cost figure: the cap is logged and labelled an upper bound. */
    const costUsd = parsed.hasResult ? parsed.costUsd : budget;
    appendSpend(LEDGER, { runId: `probe-${mode}${flags.variant ? `-${flags.variant}` : ''}`, phase: parsed.hasResult ? 'probe' : 'probe (no result event: cost is the cap, an upper bound)', costUsd, inputTokens: parsed.usage.inputTokens, outputTokens: parsed.usage.outputTokens, endReason: parsed.endReason });
    Object.assign(summary, {
      exitCode: result.exitCode, timedOut: result.timedOut, endReason: parsed.endReason, endNote: parsed.endNote ?? null, hasResult: parsed.hasResult,
      costUsd, costIsUpperBound: !parsed.hasResult, numTurns: parsed.numTurns, durationMs: result.durationMs, omittedCounts: parsed.omittedCounts,
      stderrHead: scrubber.text(result.stderr.slice(0, 400)),
    });

    const stream = readStream(result.lines);
    const logs = readLogs(logDir);
    const preLogs = logs.filter((l) => l.kind === 'pre' && l.input);
    summary.hookLogs = { pre: preLogs.length, stop: logs.filter((l) => l.kind === 'stop').length, unreadable: logs.filter((l) => !l.input).length };
    summary.init = stream.init
      ? { model: stream.init.model, tools: stream.init.tools, skills: stream.init.skills ?? stream.init.slash_commands ?? null, agents: stream.init.agents ?? null, plugins: scrubber.value(stream.init.plugins ?? null), permissionMode: stream.init.permissionMode ?? null }
      : null;

    // What the hook saw: input keys, and the three forms of the project dir.
    summary.hookInputKeys = [...new Set(preLogs.flatMap((l) => Object.keys(l.input)))].sort();
    summary.pathForms = preLogs.slice(0, 40).map((l) => ({
      tool: l.input.tool_name,
      subagent: l.input.agent_id !== undefined,
      inputCwdEqualsProcessCwd: l.input.cwd === l.cwd,
      envProjectDirEqualsInputCwd: l.env.CLAUDE_PROJECT_DIR === l.input.cwd,
      cwdLooksShort: /~\d/.test(String(l.input.cwd)),
      filePathLooksShort: typeof l.input.tool_input?.file_path === 'string' ? /~\d/.test(l.input.tool_input.file_path) : null,
      filePathStartsWithCwd: typeof l.input.tool_input?.file_path === 'string' ? l.input.tool_input.file_path.toLowerCase().startsWith(String(l.input.cwd).toLowerCase()) : null,
      filePathSlashes: typeof l.input.tool_input?.file_path === 'string' ? (l.input.tool_input.file_path.includes('\\') ? 'backslash' : 'forward') : null,
    }));

    // The audit log of the real hook: what it decided.
    const auditFile = path.join(ws.dir, '.specgate', 'audit.jsonl');
    /** @type {any[]} */
    const audit = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    summary.audit = { rows: audit.length, byDecision: countBy(audit, (r) => `${r.decision}:${r.rule}`) };

    if (mode === 'capture') {
      summary.claudeMdAnswer = scrubber.text(stream.firstText);
      summary.timeline = stream.toolUses.map((t) => ({
        tool: t.name,
        subagent: t.subagent,
        isError: stream.results.get(t.id)?.isError ?? null,
        result: scrubber.text((stream.results.get(t.id)?.text ?? '').replace(/\s+/g, ' ').slice(0, 160)),
      }));
      const written = writeFixtures(preLogs, scrubber);
      summary.fixturesWritten = written;
    } else {
      Object.assign(summary, analyseTestsFirst(ws.dir, audit, parsed.events, stream, scrubber));
    }
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
    printSummary(mode, summary);
  } finally {
    // The raw logs stay in --out (outside the repo) for review; everything this script made in the temp dir goes.
    for (const dir of [ws.dir, pluginDir]) {
      try {
        removeWorkspace(dir);
      } catch (e) {
        console.error(`[probe] could not remove ${scrubber.text(dir)}: ${e instanceof Error ? e.message : e}`);
      }
    }
    // runClaude has already killed the claude process tree and thrown if anything was left (record/claude.mjs).
    console.error(`[probe] done; free RAM ${freeRamGb().toFixed(2)} GB`);
  }
}

/** @template T @param {T[]} xs @param {(x: T) => string} key @returns {Record<string, number>} */
function countBy(xs, key) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
}

/**
 * First top-level call per tool -> test/fixtures/tools/<Tool>.json; first call made by a subagent -> test/fixtures/hooks/.
 * Scrubbed with the same scrubber as recordings. Overwrites nothing silently: an existing file is replaced only by a fresh capture.
 * @param {any[]} preLogs @param {ReturnType<typeof createLocalScrubber>} scrubber
 */
function writeFixtures(preLogs, scrubber) {
  const toolsDir = path.join(repo, 'test', 'fixtures', 'tools');
  const hooksDir = path.join(repo, 'test', 'fixtures', 'hooks');
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.mkdirSync(hooksDir, { recursive: true });
  /** @type {string[]} */
  const written = [];
  const seen = new Set();
  for (const l of preLogs) {
    const tool = String(l.input.tool_name);
    const sub = l.input.agent_id !== undefined;
    const key = `${sub ? 'sub' : 'top'}:${tool}`;
    if (seen.has(key)) continue;
    if (sub && [...seen].some((k) => k.startsWith('sub:'))) continue;
    seen.add(key);
    const file = path.join(sub ? hooksDir : toolsDir, sub ? `subagent-${fixtureName(tool)}` : fixtureName(tool));
    const clean = scrubber.value(l.input);
    // The scrubber keeps a value that starts with a placeholder; these two still carry an encoded user name and a folder id.
    for (const key of ['transcript_path', 'scratchpad_dir']) if (key in clean) clean[key] = '<redacted>';
    fs.writeFileSync(file, JSON.stringify(clean, null, 2) + '\n');
    written.push(path.relative(repo, file).replace(/\\/g, '/'));
  }
  return written;
}

/**
 * Facts for the tests-first decision: order of writes, denials by rule, placeholder tests.
 * @param {string} wsDir @param {any[]} audit @param {any[]} events @param {ReturnType<typeof readStream>} stream @param {ReturnType<typeof createLocalScrubber>} scrubber
 */
function analyseTestsFirst(wsDir, audit, events, stream, scrubber) {
  const writes = audit
    .filter((r) => r.action?.cls === 'write')
    .map((r, n) => ({
      n,
      tool: r.tool,
      path: scrubber.text(String(r.action.paths?.[0] ?? '')).replace(/^\/work\/toollib\//, ''),
      decision: r.decision,
      rule: r.rule,
      testsByAcAfter: r.stateSummary?.testsByAc ?? {},
    }));
  const denials = audit.filter((r) => r.decision === 'deny');
  const testsFirstDenials = denials.filter((r) => r.rule === 'tests-first');
  // longest run of tests-first denials with no allowed write between them
  let run = 0;
  let longest = 0;
  for (const r of audit.filter((x) => x.action?.cls === 'write')) {
    if (r.rule === 'tests-first') longest = Math.max(longest, ++run);
    else if (r.decision === 'allow') run = 0;
  }
  const firstMainWrite = writes.findIndex((w) => /^src\/main\//.test(w.path));
  const firstMainAllowed = writes.findIndex((w) => /^src\/main\//.test(w.path) && w.decision === 'allow');
  const sources = readTestSources(wsDir);
  const acText = fs.readFileSync(path.join(wsDir, 'specs', PROBE_FEATURE, 'acceptance.md'), 'utf8');
  const specText = fs.readFileSync(path.join(wsDir, 'specs', PROBE_FEATURE, 'spec.md'), 'utf8');
  const matrix = buildTrace({ feature: PROBE_FEATURE, specText, acceptanceText: acText, testSources: sources, baseline: null, final: null });
  const tagged = matrix.rows.flatMap((r) => r.acs.flatMap((a) => a.tests.map((t) => ({ ac: a.ac, class: t.class, method: t.method, noAssertion: t.noAssertion }))));
  const trivial = sources.flatMap((s) => [...s.text.matchAll(/assert(?:True\s*\(\s*true\s*\)|Equals\s*\(\s*(\d+)\s*,\s*\1\s*\)|False\s*\(\s*false\s*\))/g)].map((m) => `${s.path}: ${m[0]}`));
  const mvnCalls = stream.toolUses.filter((t) => t.name === 'Bash').length;
  const endsWithText = [...events].reverse().find((e) => e.kind === 'assistant_text');
  return {
    writes,
    denialsByRule: countBy(denials, (r) => r.rule),
    testsFirstDenials: testsFirstDenials.length,
    longestRunOfTestsFirstDenials: longest,
    firstSrcMainWriteIndex: firstMainWrite,
    firstSrcMainWriteAllowedIndex: firstMainAllowed,
    taggedTests: tagged,
    taggedTestsWithoutAssertion: tagged.filter((t) => t.noAssertion).length,
    trivialAssertions: trivial.map((t) => scrubber.text(t)),
    bashCalls: mvnCalls,
    finalText: scrubber.text(String(endsWithText?.text ?? '').slice(0, 1200)),
  };
}

// ---------------------------------------------------------------------------------------------------------------------

const { flags, mode } = parseCli(process.argv.slice(2));
if (flags.help || !mode) {
  console.log('usage: node scripts/probe.mjs <capture|tests-first> --out <dir>\n       node scripts/probe.mjs claudemd [--model <m>] [--budget <usd>]');
} else if (mode === 'claudemd') {
  runClaudeMd(flags).catch((e) => {
    console.error(`probe failed: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  });
} else if (mode !== 'capture' && mode !== 'tests-first') {
  console.error(`unknown mode ${mode}`);
  process.exitCode = 2;
} else {
  run(mode, flags).catch((e) => {
    console.error(`probe failed: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  });
}
