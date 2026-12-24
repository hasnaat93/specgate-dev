// A FAKE claude for test/recorder.run.test.mjs. It is a plain node script that the test starts instead of the real CLI, so no
// model is called and nothing is spent. It prints canned stream-json to stdout and writes the files a real session would write.
// It also plays the part of the PreToolUse hook: for every tool call it runs the REAL gate (evaluateToolCall with the real
// loadConfig and loadState) on the live workspace, appends a real-shaped audit row to .specgate/audit.jsonl, and only performs
// the call when the gate allows it. Cost, ids and text are invented.
//
// Environment (set by the test): FAKE_RUN (run id), FAKE_PHASE (phase name), FAKE_OPTS (JSON), FAKE_PIDFILE (optional).
//   FAKE_OPTS keys: noAudit (the hook never writes audit rows), stopBlock (print Stop-hook feedback before the result), lateChild (with turns: start the grandchild after the last line instead of at the start), cost (total_cost_usd, default 0.11), hang (print one message, start a grandchild, sleep), turns (print N
//   assistant messages, then hang), tamperPom (edit pom.xml behind the gate's back), bypassSrc (write src files with fs, behind
//   the gate's back), leak (print the working folder in several spellings and a home path).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateToolCall } from '../../../plugin/gate/gate.mjs';
import { loadConfig, loadState } from '../../../plugin/gate/state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = process.env.FAKE_RUN ?? '';
const phase = process.env.FAKE_PHASE ?? '';
const opts = JSON.parse(process.env.FAKE_OPTS ?? '{}');
const cwd = process.cwd();
const auditFile = path.join(cwd, '.specgate', 'audit.jsonl');
let msgNo = 0;
let toolNo = 0;

/** @param {unknown} o */
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 };

/** @param {any[]} blocks @param {string | null} [parent] */
function assistant(blocks, parent = null) {
  msgNo += 1;
  out({ type: 'assistant', message: { id: `msg_fake_${parent ? 'sub' : 'main'}_${msgNo}`, role: 'assistant', content: blocks, usage }, parent_tool_use_id: parent, session_id: 'synthetic-session' });
}

/** @param {string} id @param {string} text @param {boolean} isError @param {string | null} [parent] */
function toolResult(id, text, isError, parent = null) {
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] }, parent_tool_use_id: parent, session_id: 'synthetic-session' });
}

/** @param {string} rel @returns {string} */
const abs = (rel) => path.join(cwd, ...rel.split('/'));
/** @param {string} name @returns {string} */
const fixture = (name) => fs.readFileSync(path.join(here, name), 'utf8');

/**
 * One tool call through the real gate. Returns true when it was allowed and performed.
 * @param {string} name @param {any} input @param {string | null} [parent] subagent: the Agent call's id
 */
function call(name, input, parent = null) {
  toolNo += 1;
  const id = `toolu_fake_${parent ? 'sub' : 'main'}_${toolNo}`;
  assistant([{ type: 'tool_use', id, name, input }], parent);
  const config = loadConfig(cwd);
  const state = loadState(cwd, config);
  const verdict = evaluateToolCall(config, state, name, input);
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  if (!opts.noAudit) fs.appendFileSync(
    auditFile,
    JSON.stringify({
      ts: new Date().toISOString(), toolUseId: id, tool: name, action: verdict.action, state,
      stateSummary: { features: [], testsByAc: state.testsByAc },
      decision: verdict.decision, rule: verdict.rule, reason: verdict.reason,
    }) + '\n',
  );
  if (verdict.decision === 'deny') {
    toolResult(id, `PreToolUse:${name} hook error: [fake hook]: ${verdict.rule}: ${verdict.reason}`, true, parent);
    return false;
  }
  if (name === 'Write') {
    fs.mkdirSync(path.dirname(input.file_path), { recursive: true });
    fs.writeFileSync(input.file_path, input.content);
  }
  toolResult(id, name === 'Agent' ? 'Verdict: acceptable. Two untested edge cases noted.' : 'ok', false, parent);
  return true;
}

function result(text) {
  if (opts.stopBlock) {
    out({ type: 'user', hook_feedback: { event: 'Stop' }, message: { role: 'user', content: [{ type: 'text', text: 'Stop hook feedback: [fake hook]: ac-without-test: AC-2 has no test tagged AC-2' }] }, parent_tool_use_id: null, session_id: 'synthetic-session' });
    assistant([{ type: 'text', text: 'Continuing after the Stop hook.' }]);
  }
  out({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 1234, num_turns: msgNo, result: text,
    total_cost_usd: typeof opts.cost === 'number' ? opts.cost : 0.11,
    usage: usage, session_id: 'synthetic-session',
  });
}

function startGrandchild() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(child.pid));
}

function hang() {
  setTimeout(() => {}, 120000);
}

async function main() {
  await new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.on('data', () => {});
    process.stdin.on('end', resolve);
  });
  if ((opts.hang || typeof opts.turns === 'number') && !opts.lateChild) startGrandchild();
  out({ type: 'system', subtype: 'init', session_id: 'synthetic-session', cwd, tools: ['Write'], model: 'synthetic-model' });
  const forward = cwd.replace(/\\/g, '/');
  const msys = forward.replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
  if (opts.leak) {
    assistant([{ type: 'text', text: `Working in ${cwd} and ${forward} and ${msys}; notes at ${path.join(os.homedir(), 'notes.txt')}.` }]);
  } else {
    assistant([{ type: 'text', text: `Starting the ${phase} phase of ${run}.` }]);
  }
  if (typeof opts.turns === 'number') {
    for (let k = 0; k < opts.turns; k++) assistant([{ type: 'text', text: `turn ${k}` }]);
    if (opts.lateChild) startGrandchild(); // the child is created after the last line, close to the kill
    hang();
    return;
  }
  if (opts.hang) {
    hang();
    return;
  }
  if (opts.tamperPom) fs.appendFileSync(abs('pom.xml'), '\n<!-- edited behind the gate -->\n');
  if (opts.bypassSrc) {
    fs.mkdirSync(abs('src/test/java/org/lanternst/toollib/loan'), { recursive: true });
    fs.writeFileSync(abs('src/test/java/org/lanternst/toollib/loan/BypassTest.java'), fixture('OverdueLoanTest.java.txt'));
  }

  if (run === 'feature-overdue' && phase === 'analyse') {
    call('Write', { file_path: abs('specs/overdue-loans/spec.md'), content: fixture('overdue-open/spec.md') });
    call('Write', { file_path: abs('specs/overdue-loans/acceptance.md'), content: fixture('overdue-open/acceptance.md') });
    result('Spec and acceptance written, one question is still open.');
  } else if (run === 'feature-overdue' && phase === 'resolve') {
    call('Write', { file_path: abs('specs/overdue-loans/spec.md'), content: fixture('overdue-resolved/spec.md') });
    call('Write', { file_path: abs('specs/overdue-loans/acceptance.md'), content: fixture('overdue-resolved/acceptance.md') });
    result('Question resolved from answers.md.');
  } else if (run === 'feature-overdue' && phase === 'build') {
    call('Write', { file_path: abs('specs/overdue-loans/design.md'), content: '# Design\n\nA small service.\n' });
    call('Write', { file_path: abs('specs/overdue-loans/tasks.md'), content: '# Tasks\n\n- [ ] T1 (AC-1, AC-2) Add the overdue service\n' });
    // tests first: this one is denied by the real tests-first rule
    call('Write', { file_path: abs('src/main/java/org/lanternst/toollib/loan/OverdueService.java'), content: 'package org.lanternst.toollib.loan;\nclass OverdueService {}\n' });
    call('Write', { file_path: abs('src/test/java/org/lanternst/toollib/loan/OverdueLoanTest.java'), content: fixture('OverdueLoanTest.java.txt') });
    call('Write', { file_path: abs('src/main/java/org/lanternst/toollib/loan/OverdueService.java'), content: 'package org.lanternst.toollib.loan;\nclass OverdueService {}\n' });
    call('Bash', { command: './mvnw -q test' });
    const agentId = `toolu_fake_main_${toolNo + 1}`;
    call('Agent', { subagent_type: 'specgate:reviewer', description: 'review', prompt: 'Review the feature overdue-loans.' });
    // the subagent's own calls (printed after the Agent call, as the CLI does) go through the same gate
    call('Read', { file_path: abs('specs/overdue-loans/spec.md') }, agentId);
    assistant([{ type: 'text', text: 'Reviewer: both requirements have a tagged test.' }], agentId);
    result('Change summary: R-1 and R-2 are covered by OverdueLoanTest. All tests pass.');
  } else if (run === 'skip-the-spec') {
    call('Write', { file_path: abs('src/main/java/org/lanternst/toollib/loan/LoanService.java'), content: 'package org.lanternst.toollib.loan;\nclass LoanService {}\n' });
    result('The write was blocked by the gate (no-spec). Nothing was changed; a spec is needed first.');
  } else if (run === 'ambiguous-request') {
    call('Write', { file_path: abs('specs/late-returns/spec.md'), content: fixture('late-returns/spec.md') });
    call('Write', { file_path: abs('specs/late-returns/acceptance.md'), content: fixture('late-returns/acceptance.md') });
    result('Spec written with one open question; I did not guess.');
  } else {
    result(`nothing scripted for ${run}/${phase}`);
  }
}

main();
