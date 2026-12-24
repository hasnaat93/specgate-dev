#!/usr/bin/env node
// specgate CLI. OWNER: spec-state worker.
//   specgate approve <feature> --by <label> --mode scripted|human [--root <dir>]   exit 0 ok, 1 refused, 2 usage
//   specgate status [--root <dir>]            one line per feature: name, approval clear|held|stale, AC count, open questions
//   specgate lint [<feature>] [--root <dir>]  prints lint issues as JSON; exit 1 if any error
//   specgate trace [<feature>] [--root <dir>] [--baseline <surefire.json>] [--final <surefire.json>]   prints TraceMatrix JSON
//   specgate check '<json>' [--root <dir>]    dry-run: { tool_name, tool_input } through the gate, prints { decision, rule, reason, action }
//                                             exit 0 if allowed, 1 if denied, 2 if the JSON cannot be read (same code as the hook, no audit row)
// `approve` refuses (exit 1, reasons on stderr) when lint has errors or any [OPEN] question remains; otherwise it writes
// .specgate/approvals.json (merge, never drop other features) with specHash, acHash, by, mode, at.
//
// Exit codes: 0 ok, 1 refused or found problems (lint errors, unknown feature, malformed approvals.json), 2 usage error
// (bad flags, unreadable --baseline or --final file, command not available). Output formats:
//   status: "<feature>  approval=<clear|held|stale>  acs=<n>  open=<n>  errors=<n>", or "no features under specs/".
//   lint:   one JSON object { "<feature>": { errors, openQuestions, warnings } }.
//   trace:  the TraceMatrix JSON (with no feature argument and exactly one feature, that feature; otherwise exit 2).
// The matrix says "tests exist and passed, not that behaviour is verified". Nothing here proves behaviour.

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { approvalStatus, canApprove } from '../gate/approval.mjs';
import { lintFeature } from '../gate/spec.mjs';
import { buildTrace } from '../gate/trace.mjs';
import { gateToolCall, resolveProject } from '../hooks/hook-core.mjs';
import { hashText, isFeatureName, listFeatures, loadConfig, loadState, readApprovals, readFeatureTexts, readTestSources } from '../gate/state.mjs';

const USAGE = [
  'usage:',
  '  specgate approve <feature> --by <label> --mode scripted|human [--root <dir>]',
  '  specgate status [--root <dir>]',
  '  specgate lint [<feature>] [--root <dir>]',
  '  specgate trace [<feature>] [--root <dir>] [--baseline <surefire.json>] [--final <surefire.json>]',
  "  specgate check '<json>' [--root <dir>]",
].join('\n');

/** @param {string} msg @returns {number} */
function usageError(msg) {
  process.stderr.write(`specgate: ${msg}\n${USAGE}\n`);
  return 2;
}

/** @param {string} msg @returns {number} */
function refuse(msg) {
  process.stderr.write(`specgate: ${msg}\n`);
  return 1;
}

/** @param {string} root @param {string} feature */
function featureExists(root, feature) {
  try {
    return statSync(join(root, 'specs', feature)).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} root @param {string | undefined} feature @returns {{ names: string[] } | { error: number }} */
function pickFeatures(root, feature) {
  if (feature === undefined) return { names: listFeatures(root) };
  if (!isFeatureName(feature) || !featureExists(root, feature)) return { error: refuse(`no feature named "${feature}" under specs/`) };
  return { names: [feature] };
}

/** @param {string} root @param {string} feature @param {string} by @param {string} mode */
function approve(root, feature, by, mode) {
  if (!isFeatureName(feature) || !featureExists(root, feature)) return refuse(`no feature named "${feature}" under specs/`);
  const { specText, acceptanceText } = readFeatureTexts(root, feature);
  const verdict = canApprove(lintFeature(specText, acceptanceText));
  if (!verdict.ok) {
    process.stderr.write(`specgate: refused to approve ${feature}:\n`);
    for (const r of verdict.reasons) process.stderr.write(`  - ${r}\n`);
    return 1;
  }
  const { approvals, malformed } = readApprovals(root);
  if (malformed) return refuse('.specgate/approvals.json exists but is not a JSON object; fix or remove it first, nothing was written');
  const entry = { specHash: hashText(specText), acHash: hashText(acceptanceText), by, mode, at: new Date().toISOString() };
  const merged = { ...approvals, [feature]: entry };
  const dir = join(root, '.specgate');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `approvals.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n');
  renameSync(tmp, join(dir, 'approvals.json'));
  process.stdout.write(`approved ${feature} by ${by} (${mode}) spec=${entry.specHash.slice(0, 12)} acceptance=${entry.acHash.slice(0, 12)}\n`);
  return 0;
}

/** @param {string} root */
function status(root) {
  const state = loadState(root, loadConfig(root));
  if (state.features.length === 0) {
    process.stdout.write('no features under specs/\n');
    return 0;
  }
  for (const f of state.features) {
    process.stdout.write(`${f.name}  approval=${approvalStatus(f)}  acs=${f.acIds.length}  open=${f.lint.openQuestions}  errors=${f.lint.errors}\n`);
  }
  return 0;
}

/** @param {string} root @param {string | undefined} feature */
function lint(root, feature) {
  const picked = pickFeatures(root, feature);
  if ('error' in picked) return picked.error;
  /** @type {Record<string, import('../gate/types.js').LintResult>} */
  const out = {};
  let failed = false;
  for (const name of picked.names) {
    const { specText, acceptanceText } = readFeatureTexts(root, name);
    out[name] = lintFeature(specText, acceptanceText);
    if (out[name].errors.length > 0) failed = true;
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  return failed ? 1 : 0;
}

/** @param {string | undefined} file @param {string} flag @returns {import('../gate/types.js').SurefireResult | null | { bad: string }} */
function readSurefire(file, flag) {
  if (file === undefined) return null;
  try {
    const json = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!json || typeof json !== 'object' || !Array.isArray(json.tests)) return { bad: `${flag}: not a surefire result JSON (expected an object with a "tests" array)` };
    return json;
  } catch (e) {
    return { bad: `${flag}: cannot read ${file}: ${e instanceof Error ? e.message.split('\n')[0] : 'error'}` };
  }
}

/** @param {string} root @param {string | undefined} feature @param {string | undefined} baselineFile @param {string | undefined} finalFile */
function trace(root, feature, baselineFile, finalFile) {
  let name = feature;
  if (name === undefined) {
    const all = listFeatures(root);
    if (all.length === 0) return refuse('no features under specs/');
    if (all.length > 1) return usageError(`several features found (${all.join(', ')}); name one`);
    name = all[0];
  }
  if (!isFeatureName(name) || !featureExists(root, name)) return refuse(`no feature named "${name}" under specs/`);
  const baseline = readSurefire(baselineFile, '--baseline');
  if (baseline && 'bad' in baseline) return usageError(baseline.bad);
  const final = readSurefire(finalFile, '--final');
  if (final && 'bad' in final) return usageError(final.bad);
  const { specText, acceptanceText } = readFeatureTexts(root, name);
  const matrix = buildTrace({
    feature: name,
    specText: specText ?? '',
    acceptanceText: acceptanceText ?? '',
    testSources: readTestSources(root),
    baseline,
    final,
  });
  process.stdout.write(JSON.stringify(matrix, null, 2) + '\n');
  return 0;
}

/**
 * Dry run of one tool call through the same gate code as the hook (hook-core.mjs): real-path check included, no audit row.
 * Exit 0 when the call would be allowed, 1 when it would be denied, 2 when the JSON cannot be read.
 * @param {string} root @param {string | undefined} json
 */
function check(root, json) {
  if (json === undefined) return usageError('check needs a JSON argument: { "tool_name": ..., "tool_input": ... }');
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return usageError('check: the argument is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return usageError('check: the argument must be a JSON object');
  const call = /** @type {Record<string, unknown>} */ (parsed);
  const project = resolveProject({ CLAUDE_PROJECT_DIR: root }, null, root);
  if (!project) return refuse(`check: the project directory ${root} does not exist`);
  const out = gateToolCall({ toolName: call.tool_name, toolInput: call.tool_input, project, audit: false });
  process.stdout.write(JSON.stringify({ decision: out.decision, rule: out.rule, reason: out.reason, action: out.action }, null, 2) + '\n');
  return out.decision === 'allow' ? 0 : 1;
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
  /** @type {ReturnType<typeof parseArgs>} */
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        root: { type: 'string' },
        by: { type: 'string' },
        mode: { type: 'string' },
        baseline: { type: 'string' },
        final: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    return usageError(e instanceof Error ? e.message : 'bad arguments');
  }
  const { values, positionals } = parsed;
  const [command, arg, ...extra] = positionals;
  if (values.help || !command) return usageError(values.help ? 'help' : 'a command is required');
  if (extra.length > 0) return usageError(`unexpected argument "${extra[0]}"`);
  const root = resolve(typeof values.root === 'string' ? values.root : process.cwd());
  switch (command) {
    case 'approve': {
      if (!arg) return usageError('approve needs a feature name');
      const by = typeof values.by === 'string' ? values.by.trim() : '';
      if (!by) return usageError('approve needs --by <label>');
      if (values.mode !== 'scripted' && values.mode !== 'human') return usageError('approve needs --mode scripted or --mode human');
      return approve(root, arg, by, values.mode);
    }
    case 'status':
      return arg ? usageError('status takes no argument') : status(root);
    case 'lint':
      return lint(root, arg);
    case 'trace':
      return trace(root, arg, /** @type {string | undefined} */ (values.baseline), /** @type {string | undefined} */ (values.final));
    case 'check':
      return check(root, arg);
    default:
      return usageError(`unknown command "${command}"`);
  }
}

process.exitCode = main(process.argv.slice(2));
