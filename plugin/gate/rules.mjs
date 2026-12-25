// Rule catalogue. Data only: ids are stable (tests, traces, gate cases and the UI use them).
// Evaluation order is the array order, first match wins (gate.mjs implements it).

/** @typedef {import('./types.js').RuleInfo} RuleInfo */

/** @type {RuleInfo[]} */
export const RULES = [
  { id: 'bad-input', order: 1, title: 'Unreadable tool call', description: 'The call is malformed, uses a tool that is not on the allow set, or has a path field that is not a string. Fail closed.' },
  { id: 'path-escape', order: 2, title: 'Path outside the project', description: 'Any path that resolves outside the project root: .., absolute paths elsewhere, UNC, 8.3 names, URL-encoded and similar tricks.' },
  { id: 'protected-path', order: 3, title: 'Protected file', description: 'A write tool aimed at .specgate, .claude, .git, pom.xml, the Maven wrapper, CLAUDE.md, .env files, ignore files (.gitignore) or tickets. Any read tool aimed at .env files or .git is denied too, and so is a Glob or Grep pattern that can match one, contains a backslash or (for Grep) does not end in a source extension.' },
  { id: 'bash-git-write', order: 4, title: 'Git write command', description: 'Bash that starts with a git command which changes state, or carries -c, -C, --exec-path, --output, --ext-diff or --textconv.' },
  { id: 'bash-not-allowlisted', order: 5, title: 'Bash not on the allow-list', description: 'Only exact shapes pass: ./mvnw test runs, git status --porcelain, ls and pwd. Chains, redirects, globs, subshells and env prefixes are denied.' },
  { id: 'no-spec', order: 6, title: 'No spec yet', description: 'A write to source or tests while nothing exists under specs/.' },
  { id: 'not-approved', order: 7, title: 'Spec not approved', description: 'A write to source or tests while a feature spec has no approval on record.' },
  { id: 'approval-stale', order: 7, title: 'Approval is stale', description: 'The spec or acceptance text changed after it was approved, so the approval no longer matches.' },
  { id: 'risky-test-content', order: 8, title: 'Risky test content', description: 'A test under src/test that spawns processes or writes files. A pattern filter, not containment: it stops the obvious spellings only, and src/main is not scanned.' },
  { id: 'tests-first', order: 9, title: 'Tests come first', description: 'A write to Java source under src/main before every approved acceptance criterion has a tagged test. It checks that a tagged test exists, not that it asserts anything.' },
  { id: 'allowed', order: 10, title: 'Allowed', description: 'No rule matched. Includes specs/, tests after approval, and read-only tools.' },
];

export const RULE_IDS = RULES.map((r) => r.id);
