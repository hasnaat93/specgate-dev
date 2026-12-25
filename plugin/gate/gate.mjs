// The gate. PURE: no fs, no crypto. Runs in Node (hooks) and in the browser (bench, viewer).
// Rules apply in catalogue order, first match wins. Rule catalogue: rules.mjs. Types: types.d.ts.
//
// evaluate(config, state, action, options) applies the rules in catalogue order across ALL paths of the action
// (so [src/main/A.java, ../x] is path-escape, not no-spec):
//   1 bad-input            tool not in the allow set (NotebookEdit is not in it), action.badInput set, a read or write tool
//                          without a path (Glob and Grep may use implicitRoot), a non-string path, a write without string
//                          content, a Bash call without a string command, input larger than config.maxInputBytes.
//                          `action.cls` is NOT trusted: the class is derived from `action.tool`.
//   2 path-escape          any path outside config.root (see paths.mjs), or that leaves it through a link (realpath).
//   3 protected-path       write tool on a protected glob (a glob without "/" also matches in any directory, so
//                          src/CLAUDE.md and sub/.env are protected too); read of an .env* file; Glob or Grep into .git.
//   4 bash-git-write       Bash classified as git-write.
//   5 bash-not-allowlisted Bash that is not an allowed shape (a git-write command lands here when rule 4 is off).
//   6 no-spec              write under testGlobs, srcGlobs or testsFirstGlobs while state.features is empty.
//   7 not-approved / approval-stale   first failing feature (state order) is named. An approval counts only if both of its
//                          hashes are non-empty and equal the feature's current hashes; empty hashes never count.
//   8 risky-test-content   write under testGlobs whose content matches config.riskyTestPattern (an invalid pattern throws,
//                          which becomes a deny).
//   9 tests-first          write under testsFirstGlobs while an AC has no tagged test (mode 'all': every AC of every feature;
//                          mode 'task': Feature.nextTaskAcIds, falling back to 'all' where a feature has none).
//  10 allowed              everything else: plan files, writes outside plan/test/src that are not protected, reads, Skill,
//                          Agent, Task and allowed Bash shapes.
// A path under planGlobs is never gated by 6 to 9.
//
// options.disabledRules: what-if simulation only, the listed rules are skipped (nothing else changes).
// options.realpath: Node hook only. Contract: it receives the FULL absolute normalised path (slashes, drive letter as
//   configured) of the target, which need not exist, and returns its full real path with every existing link resolved
//   (the callback finds the nearest existing ancestor and appends the rest), or null when it cannot tell. It is also called
//   with the root, once per checked path. The gate then checks the real path against the real root (path-escape) and checks the real path
//   against protected globs too, so a link to pom.xml or out of the tree is caught. A callback that throws is a deny
//   (path-escape): the check could not be made.
// evaluate never throws: any internal error is a deny with rule bad-input. The browser cannot pass realpath.

import { RULES } from './rules.mjs';
import { toAction } from './shapes.mjs';
import { classifyBash } from './bash.mjs';
import { resolveInRoot, joinRoot, matchesGlob, matchesAny } from './paths.mjs';

export { RULES };

/** Tools the gate allows (rule 1). NotebookEdit is deliberately missing. */
const GATE_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'Bash', 'Skill', 'Agent', 'Task'];
/** @type {Record<string, 'read' | 'write' | 'bash' | 'other'>} */
const CLASS_OF = { Read: 'read', Glob: 'read', Grep: 'read', Write: 'write', Edit: 'write', MultiEdit: 'write', NotebookEdit: 'write', Bash: 'bash', Skill: 'other', Agent: 'other', Task: 'other' };

/**
 * @typedef {import('./types.js').GateDecision} GateDecision
 * @typedef {import('./types.js').RuleId} RuleId
 * @typedef {import('./types.js').GateConfig} GateConfig
 * @typedef {import('./types.js').GateState} GateState
 * @typedef {import('./types.js').GateAction} GateAction
 * @typedef {import('./types.js').FeatureState} FeatureState
 */

/** @param {RuleId} rule @param {string} reason @returns {GateDecision} */
function deny(rule, reason) {
  return { decision: 'deny', rule, reason };
}

/** @param {unknown} s @returns {string} */
function shown(s) {
  const t = typeof s === 'string' ? s : '(not a string)';
  return JSON.stringify(t.length > 120 ? `${t.slice(0, 117)}...` : t);
}

/** @param {unknown} e @returns {string} */
function errorText(e) {
  try {
    return e instanceof Error ? e.message.slice(0, 160) : 'unknown error';
  } catch {
    return 'unknown error';
  }
}

/** @param {string} rel @returns {string} */
function baseName(rel) {
  const i = rel.lastIndexOf('/');
  return i < 0 ? rel : rel.slice(i + 1);
}

/** Best-effort path text used only when path-escape is switched off (what-if) and a path did not resolve. @param {string} raw */
function fallbackRel(raw) {
  return raw.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '').replace(/^(\.\/)+/, '');
}

/**
 * @param {string} rel @param {string[]} globs
 * A glob without "/" also matches the base name in any directory.
 */
function isProtected(rel, globs) {
  if (matchesAny(rel, globs)) return true;
  const base = baseName(rel);
  return globs.some((g) => !g.includes('/') && matchesGlob(base, g));
}

/** @param {string} rel */
function underGit(rel) {
  return /^\.git(\/|$)/i.test(rel);
}

/**
 * Glob `pattern` and Grep `glob` can name a place without being a path. Heuristic on the text, not containment:
 * a `..` segment anywhere (also inside {a,b}), or a start that is absolute, drive-lettered or `~`, is an escape unless the
 * literal start of an absolute one is inside root; a `.git` segment is the protected tree; a segment that names or can
 * match an `.env*` file (see canMatchEnv) is a secret. A leading "!" (an exclusion) is skipped for the
 * .git and secret checks. A bare `*` or no glob at all is not caught: a Grep with no glob searches every file that
 * ripgrep does not ignore, and `.env` is not ignored unless the project's .gitignore lists it.
 * @param {string} root @param {string} pattern
 * @returns {{ kind: 'escape' | 'git' | 'secret', why: string } | null}
 */
function patternProblem(root, pattern) {
  const p = pattern.replace(/\\/g, '/');
  if (/(^|[/{,])\.\.([/},]|$)/.test(p)) return { kind: 'escape', why: 'it climbs out of the project with ".."' };
  const start = p.replace(/^!/, '');
  if (/^(?:\/|[A-Za-z]:|~)/.test(start)) {
    const cut = start.search(/[*?[{]/);
    const literal = cut < 0 ? start : start.slice(0, start.lastIndexOf('/', cut) + 1);
    if (/^(?:~|[A-Za-z]:(?![/]))/.test(literal) || literal === '') return { kind: 'escape', why: 'it starts outside the project' };
    const res = resolveInRoot(root, literal);
    if (!res.ok) return { kind: 'escape', why: 'it starts outside the project' };
    if (underGit(res.rel)) return { kind: 'git', why: 'it points into .git' };
  }
  // Grep's glob may be a list: only the entries that are exclusions ("!name") are skipped.
  const wanted = p.split(p.includes('{') ? /\s+/ : /[\s,]+/).filter((t) => !t.startsWith('!')).join(' ');
  if (/(^|[/{,\s])\.git([/},\s]|$)/i.test(wanted)) return { kind: 'git', why: 'it names .git' };
  if (canMatchEnv(wanted.toLowerCase())) return { kind: 'secret', why: 'it can match an .env file' };
  return null;
}

const ENV_NAMES = ['.env', '.env.local', '.env.production'];

/**
 * Can one segment of a glob match an `.env*` file? Braces are expanded, a character class counts as "any one character"
 * and Grep's space- or comma-separated lists are split, so `.[e]nv`, `.{env,x}`, `*nv` and `*.java .env` are all caught.
 * `*` and `**` alone are left out: they say no more than a search with no pattern.
 * @param {string} pattern lower case, forward slashes @returns {boolean}
 */
function canMatchEnv(pattern) {
  let list = [pattern];
  for (let round = 0; round < 6; round++) {
    const next = list.flatMap((g) => {
      const m = /\{([^{}]*)\}/.exec(g);
      return m ? m[1].split(',').map((alt) => g.slice(0, m.index) + alt + g.slice(m.index + m[0].length)) : [g];
    });
    if (next.length > 500) return true; // too many alternatives to judge
    if (next.length === list.length && next.every((g, i) => g === list[i])) break;
    list = next;
  }
  for (const token of list.flatMap((g) => g.split(/[/{},\s]+/))) {
    if (token.startsWith('.env')) return true;
    const glob = token.replace(/\[[^\]]+\]/g, '?');
    if (/^\**$/.test(glob)) continue;
    if (/[*?]/.test(glob) && ENV_NAMES.some((name) => matchesGlob(name, glob))) return true;
  }
  return false;
}

/** @param {string} rel */
function isSecret(rel) {
  return baseName(rel).toLowerCase().startsWith('.env');
}

/**
 * Decide one normalised action.
 * @param {GateConfig} config
 * @param {GateState} state
 * @param {GateAction} action
 * @param {import('./types.js').EvalOptions} [options]
 * @returns {GateDecision}
 */
export function evaluate(config, state, action, options) {
  try {
    return run(config, state, action, options ?? {});
  } catch (e) {
    return deny('bad-input', `The gate could not evaluate this call (${errorText(e)}), so it is denied. Stop and report this to the user; do not retry the same call.`);
  }
}

/**
 * @param {GateConfig} config @param {GateState} state @param {GateAction} action @param {import('./types.js').EvalOptions} options
 * @returns {GateDecision}
 */
function run(config, state, action, options) {
  const off = new Set(Array.isArray(options.disabledRules) ? options.disabledRules : []);
  const on = (/** @type {RuleId} */ id) => !off.has(id);
  const tool = action !== null && typeof action === 'object' && typeof action.tool === 'string' ? action.tool : '';
  const cls = Object.hasOwn(CLASS_OF, tool) ? CLASS_OF[tool] : 'other';
  const files = cls === 'read' || cls === 'write';
  const rawPaths = action && Array.isArray(action.paths) ? action.paths.filter((p) => typeof p === 'string') : [];

  // 1 bad-input
  if (on('bad-input')) {
    const why = badInput(config, action, tool, cls);
    if (why) return deny('bad-input', why);
  }

  // 2 path-escape: resolve every path (and the root, for an implicit-root Glob or Grep).
  /** @type {string[]} raw targets to resolve */
  const targets = files ? [...rawPaths] : [];
  if (files && action.implicitRoot === true && (tool === 'Glob' || tool === 'Grep') && targets.length === 0) targets.push('.');
  /** @type {{ rels: string[] }[]} */
  const entries = [];
  for (const raw of targets) {
    const res = resolveInRoot(config.root, raw);
    /** @type {string[]} */
    const rels = [res.ok ? res.rel : fallbackRel(raw)];
    if (!res.ok && on('path-escape')) {
      return deny('path-escape', `The path ${shown(raw)} is not allowed: ${res.reason}. Use a path inside the project, relative to its root (for example src/main/... or specs/<feature>/spec.md).`);
    }
    if (res.ok && typeof options.realpath === 'function') {
      const escape = checkRealPath(config.root, res.rel, options.realpath, rels);
      if (escape && on('path-escape')) {
        return deny('path-escape', `The path ${shown(raw)} is not allowed: ${escape}. Use a real file or directory inside the project.`);
      }
    }
    entries.push({ rels });
  }
  const allRels = entries.flatMap((e) => e.rels);
  const patterns = cls === 'read' && (tool === 'Glob' || tool === 'Grep') && Array.isArray(action.patterns) ? action.patterns.filter((x) => typeof x === 'string') : [];
  /** @type {{ pattern: string, kind: string, why: string }[]} */
  const patternHits = [];
  for (const pattern of patterns) {
    const hit = patternProblem(config.root, pattern);
    if (hit) patternHits.push({ pattern, ...hit });
  }
  const escaped = patternHits.find((h) => h.kind === 'escape');
  if (escaped && on('path-escape')) {
    return deny('path-escape', `The pattern ${shown(escaped.pattern)} is not allowed: ${escaped.why}. Search inside the project only, with a pattern relative to its root (for example src/**/*.java).`);
  }

  // 3 protected-path
  if (on('protected-path')) {
    if (cls === 'write') {
      const hit = allRels.find((rel) => isProtected(rel, config.protected));
      if (hit !== undefined) {
        return deny('protected-path', `${shown(hit)} is protected: approvals, plugin settings, git data, the build files and tickets are not editable by the agent. Do not try to change it or work around this. Stop and report to the user what you needed to change.`);
      }
    } else if (cls === 'read') {
      const secret = allRels.find((rel) => isSecret(rel));
      if (secret !== undefined) {
        return deny('protected-path', `${shown(secret)} may hold secrets and is not readable by the agent. Do not try to read it another way. Ask the user for the setting you need.`);
      }
      if (tool === 'Glob' || tool === 'Grep') {
        const secretPattern = patternHits.find((h) => h.kind === 'secret');
        if (secretPattern !== undefined) {
          return deny('protected-path', `The pattern ${shown(secretPattern.pattern)} is not allowed: ${secretPattern.why}, and .env files may hold secrets that the agent does not read. Search the working tree by source file name (for example src/**/*.java), or ask the user for the setting you need.`);
        }
        const git = allRels.find((rel) => underGit(rel)) ?? patternHits.find((h) => h.kind === 'git');
        if (git !== undefined) {
          return deny('protected-path', `${tool} is not allowed inside .git. Search the working tree instead (src/, specs/, docs).`);
        }
      }
    }
  }

  // 4 and 5 Bash
  if (cls === 'bash') {
    const verdict = classifyBash(action.command);
    if (verdict.kind === 'git-write' && on('bash-git-write')) return deny('bash-git-write', verdict.reason);
    if (verdict.kind !== 'allowed' && on('bash-not-allowlisted')) return deny('bash-not-allowlisted', verdict.reason);
    return {
      decision: 'allow',
      rule: 'allowed',
      reason: verdict.kind === 'allowed' ? `Bash shape "${verdict.shape}" is on the allow-list.` : 'No rule blocks this Bash command (the rules that would block it are switched off).',
    };
  }

  if (cls === 'write') {
    const gate = writeGate(config, state, action, entries, on);
    if (gate) return gate;
  }

  return { decision: 'allow', rule: 'allowed', reason: 'No rule blocks this call.' };
}

/**
 * Rule 1 checks. Returns the reason or null.
 * @param {GateConfig} config @param {GateAction} action @param {string} tool @param {string} cls
 * @returns {string | null}
 */
function badInput(config, action, tool, cls) {
  if (action === null || typeof action !== 'object') return 'The tool call is not an object.';
  if (!GATE_TOOLS.includes(tool)) {
    return tool === 'NotebookEdit'
      ? 'NotebookEdit is not available here. Edit the file with Edit or Write instead.'
      : `The tool ${shown(action.tool)} is not available here. The tools are ${GATE_TOOLS.join(', ')}.`;
  }
  if (typeof action.badInput === 'string' && action.badInput !== '') return `${action.badInput} Fix the call and try again.`;
  if (action.paths !== undefined && !Array.isArray(action.paths)) return 'The paths of the call are not a list.';
  if (Array.isArray(action.paths) && action.paths.some((p) => typeof p !== 'string')) return 'A path of the call is not a string.';
  const paths = Array.isArray(action.paths) ? action.paths : [];
  if (cls === 'read' || cls === 'write') {
    const implicit = action.implicitRoot === true && (tool === 'Glob' || tool === 'Grep');
    if (paths.length === 0 && !implicit) return `${tool} needs a path. Give the file path inside the project.`;
  }
  if (cls === 'write' && typeof action.content !== 'string') return `${tool} has no text content to check. Give the full new content as a string.`;
  if (cls === 'bash' && typeof action.command !== 'string') return 'The Bash command is missing or not a string.';
  const limit = typeof config?.maxInputBytes === 'number' ? config.maxInputBytes : 262144;
  const size = (typeof action.content === 'string' ? action.content.length : 0) + (typeof action.command === 'string' ? action.command.length : 0);
  if (size > limit) return `The input is larger than ${limit} bytes. Split the change into smaller calls.`;
  return null;
}

/**
 * Real-path check for one resolved path. Pushes the real relative path into `rels` when it differs.
 * Returns a reason when the path must be denied, else null.
 * @param {string} root @param {string} rel @param {(abs: string) => string | null} realpath @param {string[]} rels
 * @returns {string | null}
 */
function checkRealPath(root, rel, realpath, rels) {
  try {
    const abs = joinRoot(root, rel);
    const rootAbs = joinRoot(root, '');
    if (abs === null || rootAbs === null) return 'the project root could not be resolved';
    const realRootRaw = realpath(rootAbs);
    const realRoot = typeof realRootRaw === 'string' && realRootRaw !== '' ? realRootRaw : rootAbs;
    const real = realpath(abs);
    if (real === null || real === undefined) return null;
    if (typeof real !== 'string') return 'the real path could not be read';
    const res = resolveInRoot(realRoot, real);
    if (!res.ok) return `it leads outside the project through a link (${res.reason})`;
    if (res.rel.toLowerCase() !== rel.toLowerCase()) rels.push(res.rel);
    return null;
  } catch {
    return 'the real path could not be checked';
  }
}

/**
 * Rules 6 to 9 for a write call. Returns a deny or null.
 * @param {GateConfig} config @param {GateState} state @param {GateAction} action
 * @param {{ rels: string[] }[]} entries @param {(id: RuleId) => boolean} on
 * @returns {GateDecision | null}
 */
function writeGate(config, state, action, entries, on) {
  const rels = entries.flatMap((e) => e.rels);
  let touchesTest = false;
  let touchesTestsFirst = false;
  let gated = false;
  for (const rel of rels) {
    if (matchesAny(rel, config.planGlobs)) continue;
    const isTest = matchesAny(rel, config.testGlobs);
    const isSrc = matchesAny(rel, config.srcGlobs);
    const isFirst = matchesAny(rel, config.testsFirstGlobs);
    if (isTest) touchesTest = true;
    if (isFirst) touchesTestsFirst = true;
    if (isTest || isSrc || isFirst) gated = true;
  }
  if (!gated) return null;
  const features = state.features;

  if (on('no-spec') && features.length === 0) {
    return deny('no-spec', 'There is no spec yet. Write specs/<feature>/spec.md and acceptance.md (use the requirements-and-acceptance skill), then stop and report that the spec needs approval. You cannot approve it yourself, and code and tests stay locked until it is approved.');
  }

  for (const feature of features) {
    const verdict = approvalOf(feature);
    if (verdict === 'held' && on('not-approved')) {
      const open = feature.lint && feature.lint.openQuestions > 0 ? ` It still has ${feature.lint.openQuestions} open question(s): they need answers first.` : '';
      return deny('not-approved', `The spec "${feature.name}" has no approval on record, so code and tests are locked.${open} You cannot approve it yourself. Finish specs/${feature.name}/spec.md and acceptance.md if needed, then stop and report that it needs approval.`);
    }
    if (verdict === 'stale' && on('approval-stale')) {
      return deny('approval-stale', `The approval of "${feature.name}" is stale: spec.md or acceptance.md changed after it was approved. Restore the approved text, or stop and report that the changed spec needs a new approval. Code and tests stay locked until then.`);
    }
  }

  if (on('risky-test-content') && touchesTest && typeof action.content === 'string') {
    const m = new RegExp(config.riskyTestPattern).exec(action.content);
    if (m) {
      return deny('risky-test-content', `The test content contains ${shown(m[0])}, which is not allowed in tests here (tests may not start other programs or write, copy, move or delete files). Rewrite the test with plain assertions on the code under test, or stop and report what you need.`);
    }
  }

  if (on('tests-first') && touchesTestsFirst) {
    /** @type {string[]} */
    const missing = [];
    for (const feature of features) {
      const ids = config.testsFirstMode === 'task' && Array.isArray(feature.nextTaskAcIds) ? feature.nextTaskAcIds : feature.acIds;
      for (const id of Array.isArray(ids) ? ids : []) {
        const n = Object.hasOwn(state.testsByAc ?? {}, id) ? state.testsByAc[id] : 0;
        if (!(typeof n === 'number' && n > 0) && !missing.includes(id)) missing.push(id);
      }
    }
    if (missing.length > 0) {
      const scope = config.testsFirstMode === 'task' ? 'for the current task' : 'for every acceptance criterion';
      return deny('tests-first', `Write the tests first: no tagged test yet ${scope}: ${missing.join(', ')}. Add tests under src/test tagged with @Tag("AC-n") for each, run them (they should fail), and only then edit src/main.`);
    }
  }
  return null;
}

/**
 * @param {FeatureState} feature
 * @returns {'held' | 'stale' | 'clear'}
 */
function approvalOf(feature) {
  const a = feature.approval;
  if (!a || typeof a.specHash !== 'string' || typeof a.acHash !== 'string' || a.specHash === '' || a.acHash === '') return 'held';
  return a.specHash === feature.specHash && a.acHash === feature.acHash ? 'clear' : 'stale';
}

/**
 * Convenience used by the hook, the bench, the viewer and the gate cases: raw tool call in, decision out.
 * Never throws: any internal error becomes { decision: 'deny', rule: 'bad-input' }.
 * @param {GateConfig} config
 * @param {GateState} state
 * @param {unknown} toolName
 * @param {unknown} toolInput
 * @param {import('./types.js').EvalOptions} [options]
 * @returns {{ action: GateAction } & GateDecision}
 */
export function evaluateToolCall(config, state, toolName, toolInput, options) {
  /** @type {GateAction} */
  let action = { tool: typeof toolName === 'string' ? toolName.slice(0, 100) : '(not a string)', cls: 'other', paths: [], badInput: 'The tool call could not be read.' };
  try {
    const shaped = toAction(toolName, toolInput);
    action = shaped.action;
    return { action, ...evaluate(config, state, action, options) };
  } catch (e) {
    return { action, ...deny('bad-input', `The gate could not read this call (${errorText(e)}), so it is denied. Stop and report this to the user; do not retry the same call.`) };
  }
}
