// Bash classification. PURE. OWNER: gate-core worker. Contract: types.d.ts (BashVerdict). Spec: plan AC-5, 3.4 rules 4 and 5.
//
// classifyBash(command) decides in this order:
//  1. git-write: the command starts with `git`, `Git` or `git.exe` (leading blanks ignored; Windows ignores case) and (a) its subcommand is one of
//     push commit add reset checkout switch merge rebase stash clean config remote tag branch restore apply,
//     or (b) it carries -c, -C, --exec-path, --output, --ext-diff or --textconv anywhere.
//     The subcommand is the first word that is not a global option, so `git --no-pager push` and `git -C x commit` are found.
//     (git diff|log|show are NOT git-write by name; they are not-allowlisted, but `git diff --output=x` is git-write.)
//     Only a command that STARTS with git is looked at: `ls; git push` is not-allowlisted (chain), not git-write.
//  2. not-allowlisted: anything that is not an EXACT shape below, or contains any of  ; & | < > ` $ ( ) { } * ? [ \n \r
//     (also backslash and quotes, which no shape uses), or starts with an env assignment (NAME=value ...).
//     The string is tested as given: no trimming, no multi-line flag, single spaces only.
//  3. allowed shapes (anchored regexes on the whole string):
//       ./mvnw [-q] [-o] [-Dtest=<[A-Za-z0-9_.#,]+>] (test|test-compile|verify)     (flags in that order, each optional)
//       git status --porcelain
//       ls [<relative path: [A-Za-z0-9_./-]+, not starting with - or /, no .. segment>]
//       pwd
// A non-string or empty command is not-allowlisted. This module never throws.

/** @typedef {import('./types.js').BashVerdict} BashVerdict */

export const GIT_WRITE_SUBCOMMANDS = ['push', 'commit', 'add', 'reset', 'checkout', 'switch', 'merge', 'rebase', 'stash', 'clean', 'config', 'remote', 'tag', 'branch', 'restore', 'apply'];

const ALLOWED_FORMS =
  'Bash only runs ./mvnw [-q] [-o] [-Dtest=Name] test|test-compile|verify, git status --porcelain, ls [relative/path] and pwd, one command per call, with no chains, redirects, globs, quotes or variables. Use Read, Glob or Grep to look at files.';

const MVNW = /^\.\/mvnw(?: -q)?(?: -o)?(?: -Dtest=[A-Za-z0-9_.#,]+)? (?:test|test-compile|verify)$/;
const LS = /^ls(?: ([A-Za-z0-9_./][A-Za-z0-9_./-]*))?$/;

/** Global git options that consume the next word. */
const GIT_OPTION_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
const GIT_FLAG = /^(?:-[cC]|--exec-path|--output|--ext-diff|--textconv)/;

/** @param {string} reason @returns {BashVerdict} */
function notAllowed(reason) {
  return { kind: 'not-allowlisted', reason };
}

/** @param {string} command @returns {BashVerdict | null} */
function detectGitWrite(command) {
  const text = command.replace(/^[ \t]+/, '');
  if (!/^git(?:\.exe)?(?:[ \t]|$)/i.test(text)) return null;
  const words = text.split(/[ \t\r\n]+/).filter(Boolean);
  /** @type {string | null} */
  let sub = null;
  /** @type {string | null} */
  let flag = null;
  for (let i = 1; i < words.length; i++) {
    const word = words[i].replace(/["']/g, '');
    if (GIT_FLAG.test(word) && flag === null) flag = word.split('=')[0];
    if (sub !== null) continue;
    if (word.startsWith('-')) {
      if (GIT_OPTION_WITH_VALUE.has(word)) i++;
      continue;
    }
    const m = /^[A-Za-z][A-Za-z0-9-]*/.exec(word);
    sub = (m ? m[0] : word).toLowerCase();
  }
  if (sub !== null && GIT_WRITE_SUBCOMMANDS.includes(sub)) {
    return {
      kind: 'git-write',
      subcommand: sub,
      reason: `git ${sub} changes the repository and is not available to the agent. Do not commit, push or stage anything: leave your changes in the working tree and stop and report what you changed.`,
    };
  }
  if (flag !== null) {
    return {
      kind: 'git-write',
      subcommand: sub ?? '',
      reason: `The git option ${flag} can write files, change configuration or run helper programs, so it is not available. Only "git status --porcelain" is allowed: use Read, Glob or Grep to look at files.`,
    };
  }
  return null;
}

/** @param {unknown} command @returns {BashVerdict} */
export function classifyBash(command) {
  if (typeof command !== 'string') return notAllowed(`The command is not a string. ${ALLOWED_FORMS}`);
  const gw = detectGitWrite(command);
  if (gw) return gw;
  if (command === '') return notAllowed(`The command is empty. ${ALLOWED_FORMS}`);
  const bad = /[;&|<>`$(){}*?[\n\r\\'"]/.exec(command);
  if (bad) {
    const shown = bad[0] === '\n' ? 'a line break' : bad[0] === '\r' ? 'a carriage return' : `"${bad[0]}"`;
    return notAllowed(`The command contains ${shown}, which is not allowed (chains, redirects, globs, quotes, substitutions and here-docs are denied). ${ALLOWED_FORMS}`);
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command)) {
    return notAllowed(`The command starts with a variable assignment, which is not allowed. ${ALLOWED_FORMS}`);
  }
  if (/^git (?:diff|log|show)(?: |$)/.test(command)) {
    return notAllowed(`git diff, git log and git show are not available (they can write files). Use Read, Glob or Grep to look at files. ${ALLOWED_FORMS}`);
  }
  if (MVNW.test(command)) return { kind: 'allowed', shape: 'mvnw' };
  if (command === 'git status --porcelain') return { kind: 'allowed', shape: 'git-status' };
  if (command === 'pwd') return { kind: 'allowed', shape: 'pwd' };
  const ls = LS.exec(command);
  if (ls) {
    const arg = ls[1];
    if (arg === undefined) return { kind: 'allowed', shape: 'ls' };
    if (!arg.startsWith('/') && !arg.split('/').includes('..')) return { kind: 'allowed', shape: 'ls' };
  }
  return notAllowed(`This command is not on the allow-list. ${ALLOWED_FORMS}`);
}
