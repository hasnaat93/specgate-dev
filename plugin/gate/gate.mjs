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
//                          src/CLAUDE.md and sub/.env are protected too); read of an .env* file; Glob or Grep into .git;
//                          a Glob pattern or Grep glob that can match .env* or .git, that has a backslash, or (Grep) whose
//                          last segment has no written-out file extension (patternProblem: a glob overrides .gitignore).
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
 * literal start of an absolute one is inside root; a segment that names or can match `.git` is the protected tree; a segment
 * that names or can match an `.env*` file (see segmentsOf) is a secret. A leading "!" (an exclusion) is skipped for the
 * .git and secret checks. A Grep with no glob, or with only exclusions, searches what ripgrep does not ignore, and `.env`
 * is ignored when the project's .gitignore lists it. A positive glob overrides that ignore file: `*`, `**` or `src/` would
 * reach an ignored `.env`. So for Grep every positive entry must end in a written-out source extension (hasSafeExtension), and
 * Glob, which only lists names, is checked for the .env and .git names alone.
 * A backslash is always denied: ripgrep reads it as an escape (`.e\nv` is `.env`), so the text the gate sees would not be the
 * text that matches. The pattern is also checked with the escapes removed, so the reason is the exact one.
 * @param {string} root @param {string} pattern @param {string} tool
 * @returns {{ kind: 'escape' | 'git' | 'secret' | 'backslash', why: string } | null}
 */
function patternProblem(root, pattern, tool) {
  const forms = [{ text: pattern.replace(/\\/g, '/'), start: true }];
  if (pattern.includes('\\')) forms.push({ text: pattern.replace(/\\([\s\S]|$)/g, '$1'), start: false });
  for (const form of forms) {
    const hit = formProblem(root, form.text, form.start, tool === 'Grep');
    if (hit) return hit;
  }
  if (pattern.includes('\\')) return { kind: 'backslash', why: 'it contains a backslash, which ripgrep reads as an escape (".e\\nv" is ".env"), so the gate cannot tell what it names' };
  return null;
}

/**
 * @param {string} root @param {string} p one spelling of the pattern @param {boolean} checkStart check an absolute start
 * @param {boolean} needExtension every positive entry must end in a written-out source extension (Grep)
 * @returns {{ kind: 'escape' | 'git' | 'secret', why: string } | null}
 */
function formProblem(root, p, checkStart, needExtension) {
  if (/(^|[/{,])\.\.([/},]|$)/.test(p)) return { kind: 'escape', why: 'it climbs out of the project with ".."' };
  const parsed = segmentsOf(p);
  if (parsed.error !== undefined) return { kind: 'secret', why: `${parsed.error}, so it might match an .env file` };
  const found = parsed.tokens;
  for (const token of found) {
    if (token.segs.includes('..')) return { kind: 'escape', why: 'it climbs out of the project with ".."' };
  }
  if (checkStart) {
    for (const alt of parsed.alts) {
      const start = alt.replace(/^!/, '');
      if (!/^(?:\/|[A-Za-z]:|~)/.test(start)) continue;
      const cut = start.search(/[*?[{]/);
      const literal = cut < 0 ? start : start.slice(0, start.lastIndexOf('/', cut) + 1);
      if (/^(?:~|[A-Za-z]:(?![/]))/.test(literal) || literal === '') return { kind: 'escape', why: 'it starts outside the project' };
      const res = resolveInRoot(root, literal);
      if (!res.ok) return { kind: 'escape', why: 'it starts outside the project' };
      if (underGit(res.rel)) return { kind: 'git', why: 'it points into .git' };
    }
  }
  for (const token of found) {
    const last = token.segs.length - 1;
    for (let i = 0; i <= last; i++) {
      const seg = token.segs[i];
      if (seg.startsWith('.env')) return { kind: 'secret', why: 'it can match an .env file' };
      if (/^\**$/.test(seg)) continue;
      if (/[*?]/.test(seg) && ENV_NAMES.some((name) => matchesGlob(name, seg))) return { kind: 'secret', why: 'it can match an .env file' };
      if (seg === '.git' || (/[*?]/.test(seg) && matchesGlob('.git', seg))) return { kind: 'git', why: 'it can match .git' };
    }
    if (needExtension && last >= 0 && !hasSafeExtension(token.segs[last])) {
      return { kind: 'secret', why: 'a Grep glob must end in a source file extension that is written out (for example **/*.java, **/*.xml, **/*.md); without one, or with another one (such as *.bak or *.json), it can match a directory or an .env.<ext> file, and a glob overrides .gitignore, so it can reach an .env file' };
    }
  }
  return null;
}

const ENV_NAMES = ['.env', '.env.local', '.env.production'];
// The only extensions a Grep glob may end in. A glob overrides .gitignore, and `*.ext` also matches `.env.ext`, so an open list
// (a deny-list of dotenv suffixes) would miss `.env.bak`, `.env.json` and the like. These are extensions that nobody gives a dotenv file.
const GREP_EXTENSIONS = new Set(['java', 'kt', 'kts', 'groovy', 'gradle', 'scala', 'xml', 'md', 'sql', 'html', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'c', 'h', 'cpp', 'cs', 'rb']);

/**
 * Does the last segment of a Grep glob end in a file extension that is written out (".java", not ".[j]ava" or ".java*") and
 * is on the list of source extensions? A positive glob overrides .gitignore, so a last segment that is a directory name, a bare
 * wildcard or any other extension (`*.bak` matches `.env.bak`) could reach an ignored .env file. @param {string} seg lower case @returns {boolean}
 */
function hasSafeExtension(seg) {
  const m = /\.([a-z0-9_+-]+)$/.exec(seg);
  return m !== null && GREP_EXTENSIONS.has(m[1]);
}
const MAX_ALTERNATIVES = 500;

/**
 * Every spelling a Grep glob or Glob pattern can have, as a list of path-like tokens, each with its segments.
 * Lower case. A character class counts as "any one character" (`?`): classes are read FIRST, left to right, with `]` allowed
 * as the first member (`[]e]`, `[!]e]`), so a class that holds a comma, a space, a slash or a brace cannot split the text.
 * Braces are expanded until none are left (nested ones too); Grep's space- or comma-separated lists are split; tokens that
 * are an exclusion ("!name") are dropped. Returns { error } when there are too many alternatives or a brace is left over (unbalanced).
 * `alts` are the brace-expanded spellings of the whole text, `tokens` the list entries with their segments.
 * @param {string} pattern @returns {{ error: string } | { error?: undefined, alts: string[], tokens: { text: string, segs: string[] }[] }}
 */
function segmentsOf(pattern) {
  let s = '';
  const lower = pattern.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    if (lower[i] !== '[') {
      s += lower[i];
      continue;
    }
    let j = i + 1;
    if (lower[j] === '!' || lower[j] === '^') j++;
    if (lower[j] === ']') j++;
    const close = lower.indexOf(']', j);
    if (close < 0) {
      s += '[';
      continue;
    }
    s += '?';
    i = close;
  }
  let list = [s];
  for (let round = 0; round < 2000; round++) {
    let changed = false;
    const next = [];
    for (const g of list) {
      const m = /\{([^{}]*)\}/.exec(g);
      if (!m) {
        next.push(g);
        continue;
      }
      changed = true;
      for (const alt of m[1].split(',')) next.push(g.slice(0, m.index) + alt + g.slice(m.index + m[0].length));
    }
    if (next.length > MAX_ALTERNATIVES) return { error: 'it has too many alternatives to check' };
    list = next;
    if (!changed) break;
    if (round === 1999) return { error: 'its braces are nested too deep to check' };
  }
  if (list.some((g) => /[{}]/.test(g))) return { error: 'its braces do not balance' };
  /** @type {{ text: string, segs: string[] }[]} */
  const out = [];
  for (const g of list) {
    for (const token of g.split(/[\s,]+/)) {
      if (token === '' || token.startsWith('!')) continue;
      out.push({ text: token, segs: token.split('/').filter((x) => x !== '' && x !== '.') });
    }
  }
  return { alts: list, tokens: out };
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
    const hit = patternProblem(config.root, pattern, tool);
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
      const underDotGit = allRels.find((rel) => underGit(rel));
      if (underDotGit !== undefined && tool !== 'Glob' && tool !== 'Grep') {
        return deny('protected-path', `${shown(underDotGit)} is git metadata, which can hold a remote URL with a password in it, and is not readable by the agent. Search the working tree instead (src/, specs/, docs).`);
      }
      if (tool === 'Glob' || tool === 'Grep') {
        const secretPattern = patternHits.find((h) => h.kind === 'secret' || h.kind === 'backslash');
        if (secretPattern !== undefined) {
          return deny('protected-path', `The pattern ${shown(secretPattern.pattern)} is not allowed: ${secretPattern.why}. .env files may hold secrets that the agent does not read. Search the working tree by source file name with forward slashes (for example **/*.java), or ask the user for the setting you need.`);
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
    const gate = writeGate(config, state, action, entries, on, options);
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
 * @param {{ rels: string[] }[]} entries @param {(id: RuleId) => boolean} on @param {import('./types.js').EvalOptions} options
 * @returns {GateDecision | null}
 */
function writeGate(config, state, action, entries, on, options) {
  const rels = entries.flatMap((e) => e.rels);
  /** @type {string[]} */
  const testRels = [];
  let touchesTest = false;
  let touchesTestsFirst = false;
  let gated = false;
  for (const rel of rels) {
    if (matchesAny(rel, config.planGlobs)) continue;
    const isTest = matchesAny(rel, config.testGlobs);
    const isSrc = matchesAny(rel, config.srcGlobs);
    const isFirst = matchesAny(rel, config.testsFirstGlobs);
    if (isTest) {
      touchesTest = true;
      testRels.push(rel);
    }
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

  if (on('risky-test-content') && touchesTest) {
    // The text the call inserts, and (hook only) the whole file as it would be after an Edit or MultiEdit, so that a token
    // split over two edits, or built by deleting a filler string, is seen too.
    const texts = typeof action.content === 'string' ? [action.content] : [];
    if (typeof options.resultOf === 'function') {
      for (const rel of testRels) {
        try {
          const after = options.resultOf(rel);
          if (typeof after === 'string') texts.push(after);
        } catch {
          // the file could not be read: the inserted text was still checked
        }
      }
    }
    const risky = new RegExp(config.riskyTestPattern);
    const m = texts.map((t) => risky.exec(t)).find((x) => x !== null);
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
