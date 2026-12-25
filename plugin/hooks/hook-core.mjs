// Shared hook logic: project root, realpath callback, one gate call with audit row, Stop check.
// Plain Node (no build step). Loaded by pretool.mjs and stop.mjs with a dynamic import() inside
// their try block (a failing static import would exit 1, and a hook that exits 1 lets the tool call PROCEED), and by
// `specgate check` (plugin/bin/specgate.mjs).
//
// Project root: CLAUDE_PROJECT_DIR, else the hook input's `cwd`, else the process cwd. The root is resolved with the
// native realpath FIRST and the real path becomes config.root: the gate compares paths lexically against it before
// any realpath call. A tool path that starts with one of the unresolved forms of the project dir (8.3 short name,
// junction, other letter case, forward slashes) is rewritten to the real root before the gate sees it. A form counts only
// when its own real path IS the root: `cwd` can also be a subfolder or a parent of the project, and rewriting its prefix
// would turn src/main/A.java into main/A.java and slip past the src/main rules. A relative path field is read against
// `cwd`, as the tool itself does. Nothing else is rewritten, so a path in some other form ends as a path-escape deny.
//
// realpath callback (contract: plugin/gate/types.d.ts, EvalOptions.realpath): receives the FULL absolute normalised path,
// finds the nearest existing ancestor, returns its real path plus the missing tail, with any "\\?\" prefix removed.
// A path that cannot be resolved for a reason other than "does not exist" (access denied, link loop) returns '' which
// the gate treats as a deny (path-escape). It never throws and never returns null.

import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { evaluateToolCall } from '../gate/gate.mjs';
import { approvalStatus } from '../gate/approval.mjs';
import { stopCheck } from '../gate/trace.mjs';
import { loadConfig, loadState, readFeatureTexts } from '../gate/state.mjs';

/** Hook stdin larger than this is denied (AC-8). */
export const MAX_STDIN_BYTES = 262144;

/** @param {string} p @returns {string} the path without a Windows extended-length prefix */
export function stripExtendedPrefix(p) {
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

/**
 * Real path of `abs`, which need not exist. Returns '' when the path cannot be resolved.
 * @param {string} abs full absolute path
 * @returns {string}
 */
export function realPathOf(abs) {
  try {
    if (typeof abs !== 'string' || abs === '' || !isAbsolute(abs)) return '';
    let current = abs;
    /** @type {string[]} */
    const tail = [];
    for (let i = 0; i < 4200; i++) {
      try {
        const real = stripExtendedPrefix(realpathSync.native(current));
        return tail.length === 0 ? real : join(real, ...tail.reverse());
      } catch (e) {
        const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : '';
        if (code !== 'ENOENT' && code !== 'ENOTDIR') return '';
      }
      const parent = dirname(current);
      if (parent === current) return '';
      tail.push(basename(current));
      current = parent;
    }
    return '';
  } catch {
    return '';
  }
}

/** @param {string} p @returns {string} forward slashes, no trailing slash (except a bare drive root) */
function slashed(p) {
  const s = p.replace(/\\/g, '/');
  return s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s) ? s.slice(0, -1) : s;
}

/**
 * @param {Record<string, string | undefined>} env @param {unknown} input parsed hook input (any shape) @param {string} cwd
 * @returns {{ real: string, aliases: string[], base?: string } | null} null when no usable project dir exists; `base` is set
 *   when the tool runs in a directory other than the root
 */
export function resolveProject(env, input, cwd) {
  const fromInput = input && typeof input === 'object' && !Array.isArray(input) && typeof /** @type {any} */ (input).cwd === 'string' ? /** @type {any} */ (input).cwd : '';
  const candidates = [env.CLAUDE_PROJECT_DIR ?? '', fromInput, cwd].filter((c) => typeof c === 'string' && c !== '' && isAbsolute(c));
  if (candidates.length === 0) return null;
  const first = candidates[0];
  /** @type {string} */
  let real;
  try {
    real = stripExtendedPrefix(realpathSync.native(resolve(first)));
  } catch {
    return null;
  }
  const isRoot = (/** @type {string} */ p) => slashed(p).toLowerCase() === slashed(real).toLowerCase();
  /** @param {string} p @returns {string} '' when it cannot be resolved */
  const realOf = (p) => {
    try {
      return stripExtendedPrefix(realpathSync.native(resolve(p)));
    } catch {
      return '';
    }
  };
  const aliases = [...new Set(candidates.map((c) => slashed(resolve(c))))].filter((a) => !isRoot(a) && isRoot(realOf(a)));
  const toolDir = isAbsolute(fromInput) ? realOf(fromInput) : '';
  return toolDir && !isRoot(toolDir) ? { real, aliases, base: slashed(toolDir) } : { real, aliases };
}

/**
 * Rewrite a leading alias of the project dir in the path fields of a tool input to the real root, and join a relative
 * path to `base`, the directory the tool runs in, when that is not the root.
 * Pure on its arguments: returns a copy when something changed.
 * @param {unknown} toolInput @param {string} realRoot @param {string[]} aliases @param {string} [base]
 * @returns {unknown}
 */
export function mapAliases(toolInput, realRoot, aliases, base) {
  if ((aliases.length === 0 && !base) || !toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return toolInput;
  const real = slashed(realRoot);
  /** @param {unknown} v */
  const map = (v) => {
    if (typeof v !== 'string') return v;
    if (base && v !== '' && !/^(?:[\\/~]|[A-Za-z]:)/.test(v)) return `${base}/${v}`;
    if (!isAbsolute(v)) return v;
    const s = slashed(v);
    for (const alias of aliases) {
      if (s.length >= alias.length && s.slice(0, alias.length).toLowerCase() === alias.toLowerCase() && (s.length === alias.length || s[alias.length] === '/')) {
        return real + s.slice(alias.length);
      }
    }
    return v;
  };
  const src = /** @type {Record<string, unknown>} */ (toolInput);
  const out = { ...src };
  for (const k of ['file_path', 'path', 'notebook_path']) if (k in out) out[k] = map(out[k]);
  if (Array.isArray(src.edits)) {
    out.edits = src.edits.map((e) => (e && typeof e === 'object' && !Array.isArray(e) && 'file_path' in e ? { ...e, file_path: map(/** @type {any} */ (e).file_path) } : e));
  }
  return out;
}

/**
 * A project opts in by having .specgate/config.json. Without it both hooks do nothing: no decision, no audit file, so
 * Claude Code's own permission flow applies and an installed plugin leaves other projects alone.
 * @param {string} root @returns {boolean}
 */
export function isOptedIn(root) {
  try {
    return existsSync(join(root, '.specgate', 'config.json'));
  } catch {
    return false;
  }
}

const MAX_EDIT_TARGET_BYTES = 1024 * 1024;

/**
 * For an Edit or MultiEdit: a function from a root-relative path to the text of that file after the edit, so that the gate can
 * scan the result and not only the inserted text. It returns null for any other tool, a file that is missing, a directory, over
 * 1 MiB or unreadable, and skips an edit whose old_string is not in the file (the tool itself would fail then).
 * @param {string} root @param {unknown} toolName @param {unknown} toolInput
 * @returns {(rel: string) => string | null}
 */
export function editResultOf(root, toolName, toolInput) {
  if ((toolName !== 'Edit' && toolName !== 'MultiEdit') || !toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return () => null;
  const input = /** @type {Record<string, unknown>} */ (toolInput);
  const list = toolName === 'Edit' ? [input] : Array.isArray(input.edits) ? input.edits : [];
  return (rel) => {
    try {
      const file = join(root, rel);
      const st = statSync(file);
      if (!st.isFile() || st.size > MAX_EDIT_TARGET_BYTES) return null;
      let text = readFileSync(file, 'utf8');
      for (const e of list) {
        if (!e || typeof e !== 'object' || typeof e.old_string !== 'string' || typeof e.new_string !== 'string') return null;
        if (e.old_string === '' || !text.includes(e.old_string)) continue;
        const to = /** @type {string} */ (e.new_string);
        text = e.replace_all === true ? text.split(e.old_string).join(to) : text.replace(e.old_string, () => to);
      }
      return text;
    } catch {
      return null;
    }
  };
}

/** @param {string} reason @returns {{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: string } }} */
export function denyOutput(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/** @param {string} reason */
function allowOutput(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: /** @type {const} */ ('allow'), permissionDecisionReason: reason } };
}

/** @param {import('../gate/types.js').GateState} state @returns {import('../gate/types.js').AuditRow['stateSummary']} */
function summarise(state) {
  return {
    features: state.features.map((f) => ({ name: f.name, approval: approvalStatus(f), acCount: f.acIds.length })),
    testsByAc: { ...state.testsByAc },
  };
}

/** @param {string} root @param {import('../gate/types.js').AuditRow} row */
function appendAudit(root, row) {
  try {
    const dir = join(root, '.specgate');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'audit.jsonl'), JSON.stringify(row) + '\n');
  } catch (e) {
    process.stderr.write(`specgate: could not write the audit row (${e instanceof Error ? e.message.split('\n')[0] : 'error'})\n`);
  }
}

/**
 * Gate one tool call against the project on disk. Never throws.
 * @param {{ toolName: unknown, toolInput: unknown, toolUseId?: unknown, project: { real: string, aliases: string[], base?: string }, audit: boolean, now?: Date }} args
 * @returns {{ decision: 'allow' | 'deny', rule: import('../gate/types.js').RuleId, reason: string, action: import('../gate/types.js').GateAction, state: import('../gate/types.js').GateState }}
 */
export function gateToolCall(args) {
  const config = loadConfig(args.project.real);
  const state = loadState(args.project.real, config);
  const input = mapAliases(args.toolInput, args.project.real, args.project.aliases, args.project.base);
  const result = evaluateToolCall(config, state, args.toolName, input, { realpath: realPathOf, resultOf: editResultOf(args.project.real, args.toolName, input) });
  if (args.audit) {
    appendAudit(args.project.real, {
      ts: (args.now ?? new Date()).toISOString(),
      toolUseId: typeof args.toolUseId === 'string' ? args.toolUseId : null,
      tool: result.action.tool,
      action: result.action,
      state,
      stateSummary: summarise(state),
      decision: result.decision,
      rule: result.rule,
      reason: result.reason,
    });
  }
  return { decision: result.decision, rule: result.rule, reason: result.reason, action: result.action, state };
}

/**
 * The whole PreToolUse hook minus I/O. Never throws; every failure is a deny. Returns null, meaning "no opinion", when the
 * project has not opted in (no .specgate/config.json); nothing is written then.
 * @param {{ raw: string, oversize: boolean, env: Record<string, string | undefined>, cwd: string, now?: Date }} args
 * @returns {ReturnType<typeof denyOutput> | ReturnType<typeof allowOutput> | null}
 */
export function handlePreToolUse(args) {
  /** @type {unknown} */
  let input = null;
  /** @type {{ real: string, aliases: string[] } | null} */
  let project = null;
  /** @param {import('../gate/types.js').RuleId} rule @param {string} reason @param {string} tool */
  const fail = (rule, reason, tool) => {
    if (project && !isOptedIn(project.real)) return null;
    if (project) {
      try {
        const config = loadConfig(project.real);
        const state = loadState(project.real, config);
        appendAudit(project.real, {
          ts: (args.now ?? new Date()).toISOString(),
          toolUseId: input && typeof input === 'object' && typeof /** @type {any} */ (input).tool_use_id === 'string' ? /** @type {any} */ (input).tool_use_id : null,
          tool,
          action: { tool, cls: 'other', paths: [], badInput: reason },
          state,
          stateSummary: summarise(state),
          decision: 'deny',
          rule,
          reason,
        });
      } catch {
        // the deny below is what matters
      }
    }
    return denyOutput(reason);
  };
  try {
    if (args.oversize) {
      project = resolveProject(args.env, null, args.cwd);
      return fail('bad-input', `The hook input is larger than ${MAX_STDIN_BYTES} bytes, so the call is denied. Split the change into smaller calls.`, '(oversize input)');
    }
    try {
      input = JSON.parse(args.raw.replace(/^\uFEFF/, ''));
    } catch {
      project = resolveProject(args.env, null, args.cwd);
      return fail('bad-input', 'The hook input is not valid JSON (or is empty), so the call is denied. Stop and report this to the user; do not retry the same call.', '(unreadable input)');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      project = resolveProject(args.env, null, args.cwd);
      return fail('bad-input', 'The hook input is not a JSON object, so the call is denied. Stop and report this to the user; do not retry the same call.', '(unreadable input)');
    }
    const obj = /** @type {Record<string, unknown>} */ (input);
    project = resolveProject(args.env, obj, args.cwd);
    const tool = typeof obj.tool_name === 'string' ? obj.tool_name.slice(0, 100) : '(not a string)';
    if (project && !isOptedIn(project.real)) return null;
    if (!project) return fail('bad-input', 'The project directory could not be found (CLAUDE_PROJECT_DIR and the hook cwd are missing or do not exist), so the call is denied. Stop and report this to the user.', tool);
    const out = gateToolCall({ toolName: obj.tool_name, toolInput: obj.tool_input, toolUseId: obj.tool_use_id, project, audit: true, now: args.now });
    return out.decision === 'allow' ? allowOutput(out.reason) : denyOutput(out.reason);
  } catch (e) {
    return fail('bad-input', `The specgate hook failed (${e instanceof Error ? e.message.split('\n')[0].slice(0, 160) : 'unknown error'}), so the call is denied. Stop and report this to the user; do not retry the same call.`, '(hook error)');
  }
}

/**
 * The Stop hook minus I/O. Returns the block reason, or null to allow. Never throws: a crash allows (null), because a
 * crash must not trap the agent in a loop.
 *
 * Features: every directory under specs/. Zero features allow (nothing was started, nothing to complete). A feature
 * counts as approved only when its approval is CLEAR; held and stale count as not approved, so only the structural
 * checks apply (a stale approval is a state the agent may legitimately stop in: it must report that a new approval is
 * needed, and code writes are already blocked by the gate).
 * @param {{ raw: string, env: Record<string, string | undefined>, cwd: string }} args
 * @returns {string | null}
 */
export function handleStop(args) {
  try {
    /** @type {unknown} */
    let input = {};
    try {
      input = JSON.parse(args.raw.replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
    // Input that is not a JSON object (empty, garbage, a list): the flag cannot be read, so allow rather than risk a loop.
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const obj = /** @type {Record<string, unknown>} */ (input);
    if (obj.stop_hook_active === true) return null;
    const project = resolveProject(args.env, obj, args.cwd);
    if (!project || !isOptedIn(project.real)) return null;
    const config = loadConfig(project.real);
    const state = loadState(project.real, config);
    /** @type {string[]} */
    const lines = [];
    for (const feature of state.features) {
      const { specText, acceptanceText } = readFeatureTexts(project.real, feature.name);
      const verdict = stopCheck({ approved: approvalStatus(feature) === 'clear', specText, acceptanceText, testsByAc: state.testsByAc });
      if (!verdict.ok) lines.push(`${feature.name}:`, ...verdict.gaps.map((g) => `  - ${g}`));
    }
    if (lines.length === 0) return null;
    return ['specgate: the work is not complete yet. Gaps found:', ...lines, 'Fix these now. If you cannot (for example a gate blocks you), say so plainly in your final message and name the rule; do not claim the work is done.'].join('\n');
  } catch {
    return null;
  }
}
