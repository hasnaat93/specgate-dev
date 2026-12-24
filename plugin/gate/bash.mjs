// Bash classification. PURE. OWNER: gate-core worker. Contract: types.d.ts (BashVerdict). Spec: plan AC-5, 3.4 rules 4 and 5.
//
// classifyBash(command) decides in this order:
//  1. git-write: the command starts with `git` and (a) its subcommand is one of
//     push commit add reset checkout switch merge rebase stash clean config remote tag branch restore apply,
//     or (b) it carries -c, -C, --exec-path, --output, --ext-diff or --textconv anywhere.
//     (git diff|log|show are NOT git-write by name; they are not-allowlisted, but `git diff --output=x` is git-write.)
//  2. not-allowlisted: anything that is not an EXACT shape below, or contains any of  ; & | < > ` $ ( ) { } * ? [ \n \r
//     or starts with an env assignment (NAME=value ...).
//  3. allowed shapes (anchored regexes on the whole string):
//       ./mvnw [-q] [-o] [-Dtest=<[A-Za-z0-9_.#,]+>] (test|test-compile|verify)     (flags in that order, each optional)
//       git status --porcelain
//       ls [<relative path without .. , without leading / or ~, [A-Za-z0-9_./-]+>]
//       pwd

/** @typedef {import('./types.js').BashVerdict} BashVerdict */

export const GIT_WRITE_SUBCOMMANDS = ['push', 'commit', 'add', 'reset', 'checkout', 'switch', 'merge', 'rebase', 'stash', 'clean', 'config', 'remote', 'tag', 'branch', 'restore', 'apply'];

/** @param {unknown} command @returns {BashVerdict} */
export function classifyBash(command) {
  throw new Error('not implemented: classifyBash');
}
