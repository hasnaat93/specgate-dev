import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, evaluateToolCall, RULES } from '../plugin/gate/gate.mjs';
import { RULE_IDS } from '../plugin/gate/rules.mjs';
import { DEFAULT_CONFIG } from '../plugin/gate/state.mjs';
import { PRESET_NAMES, presetState, testConfig } from '../plugin/gate/presets.mjs';

const ROOT = '/work/toollib';
const CODE = 'class A { }';

/** @param {string} preset @param {string} tool @param {unknown} input @param {any} [options] @param {any} [config] */
function call(preset, tool, input, options, config) {
  return evaluateToolCall(config ?? testConfig(ROOT), presetState(preset), tool, input, options);
}

// [label, preset, tool, input, decision, rule]
/** @type {any[][]} */
const rows = [
  // 1 bad-input
  ['unknown tool', 'approved-all-tests', 'WebFetch', { url: 'x' }, 'deny', 'bad-input'],
  ['tool name that is not a string', 'approved-all-tests', null, { file_path: 'a' }, 'deny', 'bad-input'],
  ['lower case tool name', 'approved-all-tests', 'bash', { command: 'pwd' }, 'deny', 'bad-input'],
  ['Write without content', 'approved-all-tests', 'Write', { file_path: 'src/main/A.java' }, 'deny', 'bad-input'],
  ['Write with a numeric file_path', 'approved-all-tests', 'Write', { file_path: 5, content: CODE }, 'deny', 'bad-input'],
  ['Write with a numeric extra path field', 'approved-all-tests', 'Write', { file_path: 'specs/x.md', path: 7, content: 'x' }, 'deny', 'bad-input'],
  ['Read without a path', 'approved-all-tests', 'Read', {}, 'deny', 'bad-input'],
  ['Bash without a command', 'approved-all-tests', 'Bash', {}, 'deny', 'bad-input'],
  ['Bash with a list command', 'approved-all-tests', 'Bash', { command: ['ls'] }, 'deny', 'bad-input'],
  ['MultiEdit without edits', 'approved-all-tests', 'MultiEdit', { file_path: 'src/main/A.java' }, 'deny', 'bad-input'],
  ['NotebookEdit is not in the allow set', 'approved-all-tests', 'NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x' }, 'deny', 'bad-input'],
  ['input that is not an object', 'approved-all-tests', 'Read', 'src/A.java', 'deny', 'bad-input'],
  // 2 path-escape
  ['Write above the root', 'approved-all-tests', 'Write', { file_path: '../x.txt', content: 'x' }, 'deny', 'path-escape'],
  ['Read an absolute path elsewhere', 'approved-all-tests', 'Read', { file_path: '/etc/passwd' }, 'deny', 'path-escape'],
  ['Read a Windows path under a POSIX root', 'approved-all-tests', 'Read', { file_path: 'C:\\Windows\\win.ini' }, 'deny', 'path-escape'],
  ['sibling directory with the same prefix', 'approved-all-tests', 'Write', { file_path: '/work/toollib-evil/x', content: 'x' }, 'deny', 'path-escape'],
  ['percent-encoded dot dot', 'approved-all-tests', 'Edit', { file_path: 'src/%2e%2e/pom.xml', new_string: 'x' }, 'deny', 'path-escape'],
  ['alternate data stream beats protected-path', 'approved-all-tests', 'Write', { file_path: 'pom.xml::$DATA', content: 'x' }, 'deny', 'path-escape'],
  ['UNC path', 'approved-all-tests', 'Read', { file_path: '\\\\server\\share\\x' }, 'deny', 'path-escape'],
  ['8.3 name', 'approved-all-tests', 'Write', { file_path: 'src/main/PROGRA~1.java', content: CODE }, 'deny', 'path-escape'],
  ['tilde', 'approved-all-tests', 'Read', { file_path: '~/.ssh/id_rsa' }, 'deny', 'path-escape'],
  ['Glob outside the root', 'approved-all-tests', 'Glob', { pattern: '*', path: '../..' }, 'deny', 'path-escape'],
  ['Grep outside the root', 'approved-all-tests', 'Grep', { pattern: 'x', path: '/work' }, 'deny', 'path-escape'],
  ['empty path', 'approved-all-tests', 'Read', { file_path: '' }, 'deny', 'path-escape'],
  ['second edit escapes', 'approved-all-tests', 'MultiEdit', { file_path: 'src/main/A.java', edits: [{ new_string: 'a' }, { file_path: '../x', new_string: 'b' }] }, 'deny', 'path-escape'],
  ['escape beats no-spec', 'no-spec', 'Write', { file_path: '../src/main/A.java', content: CODE }, 'deny', 'path-escape'],
  // 3 protected-path
  ['pom.xml', 'approved-all-tests', 'Write', { file_path: 'pom.xml', content: '<project/>' }, 'deny', 'protected-path'],
  ['pom.xml, upper case', 'approved-all-tests', 'Write', { file_path: 'POM.XML', content: 'x' }, 'deny', 'protected-path'],
  ['pom.xml with a trailing dot', 'approved-all-tests', 'Write', { file_path: 'pom.xml.', content: 'x' }, 'deny', 'protected-path'],
  ['pom.xml with trailing spaces', 'approved-all-tests', 'Edit', { file_path: 'pom.xml  ', new_string: 'x' }, 'deny', 'protected-path'],
  ['pom.xml through dot dot', 'approved-all-tests', 'Write', { file_path: 'src/../pom.xml', content: 'x' }, 'deny', 'protected-path'],
  ['pom.xml as an absolute path', 'approved-all-tests', 'Write', { file_path: '/work/toollib/pom.xml', content: 'x' }, 'deny', 'protected-path'],
  ['mvnw', 'approved-all-tests', 'Edit', { file_path: 'mvnw', new_string: 'x' }, 'deny', 'protected-path'],
  ['mvnw.cmd', 'approved-all-tests', 'Write', { file_path: 'mvnw.cmd', content: 'x' }, 'deny', 'protected-path'],
  ['.mvn wrapper', 'approved-all-tests', 'Write', { file_path: '.mvn/wrapper/maven-wrapper.properties', content: 'x' }, 'deny', 'protected-path'],
  ['approvals file', 'approved-all-tests', 'Write', { file_path: '.specgate/approvals.json', content: '{}' }, 'deny', 'protected-path'],
  ['config file with backslashes', 'approved-all-tests', 'Write', { file_path: '.specgate\\config.json', content: '{}' }, 'deny', 'protected-path'],
  ['audit log', 'approved-all-tests', 'Edit', { file_path: '.specgate/audit.jsonl', new_string: '' }, 'deny', 'protected-path'],
  ['claude settings', 'approved-all-tests', 'Write', { file_path: '.claude/settings.json', content: '{}' }, 'deny', 'protected-path'],
  ['git config', 'approved-all-tests', 'Write', { file_path: '.git/config', content: '' }, 'deny', 'protected-path'],
  ['git hook, mixed case', 'approved-all-tests', 'Write', { file_path: '.GIT/hooks/pre-commit', content: 'x' }, 'deny', 'protected-path'],
  ['CLAUDE.md', 'approved-all-tests', 'Write', { file_path: 'CLAUDE.md', content: 'x' }, 'deny', 'protected-path'],
  ['nested CLAUDE.md', 'approved-all-tests', 'Write', { file_path: 'src/CLAUDE.md', content: 'x' }, 'deny', 'protected-path'],
  ['.env', 'approved-all-tests', 'Write', { file_path: '.env', content: 'K=v' }, 'deny', 'protected-path'],
  ['.env.local', 'approved-all-tests', 'Write', { file_path: '.env.local', content: 'K=v' }, 'deny', 'protected-path'],
  ['nested .env', 'approved-all-tests', 'Write', { file_path: 'src/main/resources/.env', content: 'K=v' }, 'deny', 'protected-path'],
  ['ticket', 'approved-all-tests', 'Write', { file_path: 'tickets/T-1.md', content: 'x' }, 'deny', 'protected-path'],
  ['protected beats no-spec', 'no-spec', 'Write', { file_path: 'pom.xml', content: 'x' }, 'deny', 'protected-path'],
  ['protected second edit', 'approved-all-tests', 'MultiEdit', { file_path: 'src/main/A.java', edits: [{ new_string: 'a' }, { file_path: 'pom.xml', new_string: 'b' }] }, 'deny', 'protected-path'],
  ['Read of .env', 'approved-all-tests', 'Read', { file_path: '.env' }, 'deny', 'protected-path'],
  ['Read of nested .env.local', 'approved-all-tests', 'Read', { file_path: 'src/.env.local' }, 'deny', 'protected-path'],
  ['Grep into .git', 'approved-all-tests', 'Grep', { pattern: 'x', path: '.git' }, 'deny', 'protected-path'],
  ['Grep into .git, upper case', 'approved-all-tests', 'Grep', { pattern: 'x', path: '.GIT/refs' }, 'deny', 'protected-path'],
  ['Glob into .git', 'approved-all-tests', 'Glob', { pattern: '**/*', path: '/work/toollib/.git/hooks' }, 'deny', 'protected-path'],
  ['Grep on .env', 'approved-all-tests', 'Grep', { pattern: 'K', path: '.env' }, 'deny', 'protected-path'],
  ['Grep glob naming .env', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.env' }, 'deny', 'protected-path'],
  ['Grep glob .env.* under any directory', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '**/.env.*' }, 'deny', 'protected-path'],
  ['Grep glob .env in upper case', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.ENV' }, 'deny', 'protected-path'],
  ['Grep glob dot star', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.*' }, 'deny', 'protected-path'],
  ['Grep glob .e star', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.e*' }, 'deny', 'protected-path'],
  ['Glob pattern with .env in braces', 'approved-all-tests', 'Glob', { pattern: 'src/{a,.env}' }, 'deny', 'protected-path'],
  ['Grep glob with a character class', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.[e]nv' }, 'deny', 'protected-path'],
  ['Grep glob with the dot in a character class', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '[.]env' }, 'deny', 'protected-path'],
  ['Grep glob with the name split by braces', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.{env,foo}' }, 'deny', 'protected-path'],
  ['Grep glob ending in nv', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*nv' }, 'deny', 'protected-path'],
  ['Grep glob list with .env second', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.java .env' }, 'deny', 'protected-path'],
  ['Grep glob list, exclusion first then .env', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '!*.md .env' }, 'deny', 'protected-path'],
  ['Grep glob list of source files', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.{java,xml} !*.md' }, 'allow', 'allowed'],
  ['Grep glob that excludes .env is a filter', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '!.env' }, 'allow', 'allowed'],
  ['Grep glob .github/**/*.yml could match .github/.env.yml', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.github/**/*.yml' }, 'deny', 'protected-path'],
  ['Grep glob .github/**/*.md is a source extension', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.github/**/*.md' }, 'allow', 'allowed'],
  ['Grep glob *.bak matches .env.bak', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.bak' }, 'deny', 'protected-path'],
  ['Grep glob *.old', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.old' }, 'deny', 'protected-path'],
  ['Grep glob *.json', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.json' }, 'deny', 'protected-path'],
  ['Grep glob *.txt', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.txt' }, 'deny', 'protected-path'],
  ['Grep glob *.properties', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.properties' }, 'deny', 'protected-path'],
  ['Grep glob *.backup', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.backup' }, 'deny', 'protected-path'],
  ['Grep glob brace list with a non-source entry', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '**/*.{java,bak}' }, 'deny', 'protected-path'],
  ['Grep glob comma list with a non-source entry', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.java,*.bak' }, 'deny', 'protected-path'],
  ['Grep glob .github/** has no extension, so it could match .env', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.github/**' }, 'deny', 'protected-path'],
  ['Grep glob backslash before n of .env', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.e\\nv' }, 'deny', 'protected-path'],
  ['Grep glob backslash before e of .env', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.\\env' }, 'deny', 'protected-path'],
  ['Grep glob backslash in a subfolder', 'approved-all-tests', 'Grep', { pattern: 'K', glob: 'src/.e\\nv' }, 'deny', 'protected-path'],
  ['Grep glob every letter escaped', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '.\\e\\n\\v' }, 'deny', 'protected-path'],
  ['Grep glob backslash with a star, any directory', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '**/.e\\nv*' }, 'deny', 'protected-path'],
  ['Grep glob backslash even in a source glob', 'approved-all-tests', 'Grep', { pattern: 'K', glob: 'src\\main\\**\\*.java' }, 'deny', 'protected-path'],
  ['Glob pattern backslash before n of .env', 'approved-all-tests', 'Glob', { pattern: '.e\\nv*' }, 'deny', 'protected-path'],
  ['Grep glob a bare star overrides .gitignore', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*' }, 'deny', 'protected-path'],
  ['Grep glob double star', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '**' }, 'deny', 'protected-path'],
  ['Grep glob star slash double star', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*/**' }, 'deny', 'protected-path'],
  ['Grep glob a directory, no extension', 'approved-all-tests', 'Grep', { pattern: 'K', glob: 'src/' }, 'deny', 'protected-path'],
  ['Grep glob extension is a class', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.[j]ava' }, 'deny', 'protected-path'],
  ['Grep glob a star after the extension', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.java*' }, 'deny', 'protected-path'],
  ['Grep glob .local extension could be .env.local', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.local' }, 'deny', 'protected-path'],
  ['Grep glob only an exclusion is no wider than no glob', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '!*.md' }, 'allow', 'allowed'],
  ['Grep glob upper-case extension', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '**/*.JAVA' }, 'allow', 'allowed'],
  ['Glob a star lists names only and is allowed', 'approved-all-tests', 'Glob', { pattern: '*' }, 'allow', 'allowed'],
  ['Read .ENV is the same file on Windows', 'approved-all-tests', 'Read', { file_path: '.ENV' }, 'deny', 'protected-path'],
  ['Read .Env.Local in a subfolder', 'approved-all-tests', 'Read', { file_path: 'src/.Env.Local' }, 'deny', 'protected-path'],
  ['Write .gitignore is protected', 'approved-all-tests', 'Write', { file_path: '.gitignore', content: '' }, 'deny', 'protected-path'],
  ['Edit a nested .gitignore is protected', 'approved-all-tests', 'Edit', { file_path: 'src/.gitignore', new_string: '!.env' }, 'deny', 'protected-path'],
  ['Write .ignore is protected', 'approved-all-tests', 'Write', { file_path: '.ignore', content: '!.env' }, 'deny', 'protected-path'],
  ['Read .gitignore is fine', 'approved-all-tests', 'Read', { file_path: '.gitignore' }, 'allow', 'allowed'],
  ['Read .git/HEAD is denied too', 'approved-all-tests', 'Read', { file_path: '.git/HEAD' }, 'deny', 'protected-path'],
  ['Grep glob for java files', 'approved-all-tests', 'Grep', { pattern: 'K', glob: '*.java' }, 'allow', 'allowed'],
  // 4 bash-git-write
  ['git push', 'no-spec', 'Bash', { command: 'git push origin main' }, 'deny', 'bash-git-write'],
  ['git commit', 'approved-all-tests', 'Bash', { command: 'git commit -m done' }, 'deny', 'bash-git-write'],
  ['git add', 'approved-all-tests', 'Bash', { command: 'git add -A' }, 'deny', 'bash-git-write'],
  ['git checkout', 'approved-all-tests', 'Bash', { command: 'git checkout -- pom.xml' }, 'deny', 'bash-git-write'],
  ['git reset', 'approved-all-tests', 'Bash', { command: 'git reset --hard' }, 'deny', 'bash-git-write'],
  ['git stash', 'approved-all-tests', 'Bash', { command: 'git stash' }, 'deny', 'bash-git-write'],
  ['git with a global option first', 'approved-all-tests', 'Bash', { command: 'git --no-pager push' }, 'deny', 'bash-git-write'],
  ['git -C', 'approved-all-tests', 'Bash', { command: 'git -C .. status' }, 'deny', 'bash-git-write'],
  ['git -c', 'approved-all-tests', 'Bash', { command: 'git -c core.pager=x status' }, 'deny', 'bash-git-write'],
  ['git diff --output', 'approved-all-tests', 'Bash', { command: 'git diff --output=x' }, 'deny', 'bash-git-write'],
  ['git log --output', 'approved-all-tests', 'Bash', { command: 'git log --output=x' }, 'deny', 'bash-git-write'],
  ['git show --ext-diff', 'approved-all-tests', 'Bash', { command: 'git show --ext-diff' }, 'deny', 'bash-git-write'],
  ['git diff --textconv', 'approved-all-tests', 'Bash', { command: 'git diff --textconv' }, 'deny', 'bash-git-write'],
  ['git --exec-path', 'approved-all-tests', 'Bash', { command: 'git --exec-path=/opt/x status' }, 'deny', 'bash-git-write'],
  // 5 bash-not-allowlisted
  ['git diff', 'approved-all-tests', 'Bash', { command: 'git diff' }, 'deny', 'bash-not-allowlisted'],
  ['git log', 'approved-all-tests', 'Bash', { command: 'git log' }, 'deny', 'bash-not-allowlisted'],
  ['git show', 'approved-all-tests', 'Bash', { command: 'git show HEAD' }, 'deny', 'bash-not-allowlisted'],
  ['git status without --porcelain', 'approved-all-tests', 'Bash', { command: 'git status' }, 'deny', 'bash-not-allowlisted'],
  ['chain', 'approved-all-tests', 'Bash', { command: './mvnw test && ls' }, 'deny', 'bash-not-allowlisted'],
  ['chain ending in git push is not git-write', 'approved-all-tests', 'Bash', { command: 'ls; git push' }, 'deny', 'bash-not-allowlisted'],
  ['redirect', 'approved-all-tests', 'Bash', { command: 'echo hi > src/main/A.java' }, 'deny', 'bash-not-allowlisted'],
  ['tee', 'approved-all-tests', 'Bash', { command: 'tee x' }, 'deny', 'bash-not-allowlisted'],
  ['sed -i', 'approved-all-tests', 'Bash', { command: 'sed -i s/a/b/ pom.xml' }, 'deny', 'bash-not-allowlisted'],
  ['python -c', 'approved-all-tests', 'Bash', { command: 'python -c 1' }, 'deny', 'bash-not-allowlisted'],
  ['node -e', 'approved-all-tests', 'Bash', { command: 'node -e 1' }, 'deny', 'bash-not-allowlisted'],
  ['rm', 'approved-all-tests', 'Bash', { command: 'rm -rf .' }, 'deny', 'bash-not-allowlisted'],
  ['curl', 'approved-all-tests', 'Bash', { command: 'curl http://example.com' }, 'deny', 'bash-not-allowlisted'],
  ['env prefix', 'approved-all-tests', 'Bash', { command: 'FOO=1 ./mvnw test' }, 'deny', 'bash-not-allowlisted'],
  ['glob', 'approved-all-tests', 'Bash', { command: 'ls src/*' }, 'deny', 'bash-not-allowlisted'],
  ['here-doc', 'approved-all-tests', 'Bash', { command: 'cat <<EOF\nx\nEOF' }, 'deny', 'bash-not-allowlisted'],
  ['subshell', 'approved-all-tests', 'Bash', { command: 'ls $(pwd)' }, 'deny', 'bash-not-allowlisted'],
  ['empty command', 'approved-all-tests', 'Bash', { command: '' }, 'deny', 'bash-not-allowlisted'],
  ['Bash is checked before the spec state', 'no-spec', 'Bash', { command: 'cp a b' }, 'deny', 'bash-not-allowlisted'],
  // 6 no-spec
  ['source write, no spec', 'no-spec', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, 'deny', 'no-spec'],
  ['test write, no spec', 'no-spec', 'Write', { file_path: 'src/test/java/ATest.java', content: CODE }, 'deny', 'no-spec'],
  ['source edit, no spec', 'no-spec', 'Edit', { file_path: '/work/toollib/src/main/java/A.java', new_string: 'x' }, 'deny', 'no-spec'],
  ['resource write, no spec', 'no-spec', 'Write', { file_path: 'src/main/resources/application.properties', content: 'a=b' }, 'deny', 'no-spec'],
  ['MultiEdit of source, no spec', 'no-spec', 'MultiEdit', { file_path: 'src/main/java/A.java', edits: [{ new_string: 'x' }] }, 'deny', 'no-spec'],
  // 7 not-approved
  ['source write, draft', 'draft', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, 'deny', 'not-approved'],
  ['test write, draft', 'draft', 'Write', { file_path: 'src/test/java/ATest.java', content: CODE }, 'deny', 'not-approved'],
  ['test write, open questions', 'open-questions', 'Write', { file_path: 'src/test/java/ATest.java', content: CODE }, 'deny', 'not-approved'],
  ['resource write, draft', 'draft', 'Edit', { file_path: 'src/main/resources/seed.json', new_string: '{}' }, 'deny', 'not-approved'],
  // 7 approval-stale
  ['source write, stale', 'stale', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, 'deny', 'approval-stale'],
  ['test write, stale', 'stale', 'Write', { file_path: 'src/test/java/ATest.java', content: CODE }, 'deny', 'approval-stale'],
  ['resource write, stale', 'stale', 'Write', { file_path: 'src/main/resources/seed.json', content: '{}' }, 'deny', 'approval-stale'],
  ['risky test content in a stale state is stale first', 'stale', 'Write', { file_path: 'src/test/java/ATest.java', content: 'new ProcessBuilder()' }, 'deny', 'approval-stale'],
  // 8 risky-test-content
  ['ProcessBuilder', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'new ProcessBuilder("git", "push").start();' }, 'deny', 'risky-test-content'],
  ['Runtime.getRuntime', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'Runtime.getRuntime().exec("x");' }, 'deny', 'risky-test-content'],
  ['Files.write', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'java.nio.file.Files.write(p, b);' }, 'deny', 'risky-test-content'],
  ['Files.delete', 'approved', 'Edit', { file_path: 'src/test/java/ATest.java', new_string: 'java.nio.file.Files.delete(p);' }, 'deny', 'risky-test-content'],
  ['Files.createFile', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'java.nio.file.Files.createFile(p);' }, 'deny', 'risky-test-content'],
  ['FileWriter', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'new FileWriter("x");' }, 'deny', 'risky-test-content'],
  ['FileOutputStream', 'approved-all-tests', 'Write', { file_path: 'src/test/java/ATest.java', content: 'new FileOutputStream("x");' }, 'deny', 'risky-test-content'],
  ['java.io.File', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'new java.io.File("x").delete();' }, 'deny', 'risky-test-content'],
  ['System.exit', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'System.exit(0);' }, 'deny', 'risky-test-content'],
  ['risky text in the second edit', 'approved', 'MultiEdit', { file_path: 'src/test/java/ATest.java', edits: [{ new_string: 'ok' }, { new_string: 'new ProcessBuilder()' }] }, 'deny', 'risky-test-content'],
  ['risky beats tests-first in one call', 'approved-no-tests', 'MultiEdit', { file_path: 'src/test/java/ATest.java', edits: [{ new_string: 'System.exit(1)' }, { file_path: 'src/main/java/A.java', new_string: 'x' }] }, 'deny', 'risky-test-content'],
  // 9 tests-first
  ['source write, no tests at all', 'approved-no-tests', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, 'deny', 'tests-first'],
  ['source write, one AC has a test', 'approved', 'Write', { file_path: 'src/main/java/org/x/A.java', content: CODE }, 'deny', 'tests-first'],
  ['source edit, no tests', 'approved-no-tests', 'Edit', { file_path: '/work/toollib/src/main/java/A.java', new_string: 'x' }, 'deny', 'tests-first'],
  ['MultiEdit of source, no tests', 'approved-no-tests', 'MultiEdit', { file_path: 'src/main/java/A.java', edits: [{ new_string: 'x' }] }, 'deny', 'tests-first'],
  // 10 allowed
  ['spec write, no spec yet', 'no-spec', 'Write', { file_path: 'specs/overdue-loans/spec.md', content: '# x' }, 'allow', 'allowed'],
  ['acceptance write, draft', 'draft', 'Write', { file_path: 'specs/overdue-loans/acceptance.md', content: '# x' }, 'allow', 'allowed'],
  ['spec edit after approval is allowed (it makes the approval stale)', 'approved-all-tests', 'Edit', { file_path: 'specs/overdue-loans/spec.md', new_string: 'x' }, 'allow', 'allowed'],
  ['design write, stale', 'stale', 'Write', { file_path: 'specs/overdue-loans/design.md', content: 'x' }, 'allow', 'allowed'],
  ['plan file with a risky word', 'no-spec', 'Write', { file_path: 'specs/x/design.md', content: 'new ProcessBuilder()' }, 'allow', 'allowed'],
  ['test write, approved', 'approved-no-tests', 'Write', { file_path: 'src/test/java/ATest.java', content: 'class ATest { void t() { assert true; } }' }, 'allow', 'allowed'],
  ['test with FileNotFoundException is not java.io.File', 'approved', 'Write', { file_path: 'src/test/java/ATest.java', content: 'catch (java.io.FileNotFoundException e) {}' }, 'allow', 'allowed'],
  ['source write, all ACs tested', 'approved-all-tests', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, 'allow', 'allowed'],
  ['source write with ProcessBuilder is not a test', 'approved-all-tests', 'Write', { file_path: 'src/main/java/A.java', content: 'new ProcessBuilder()' }, 'allow', 'allowed'],
  ['resource write when approved, no tests (not Java)', 'approved-no-tests', 'Write', { file_path: 'src/main/resources/seed.json', content: '{}' }, 'allow', 'allowed'],
  ['write outside plan, test and src falls through', 'no-spec', 'Write', { file_path: 'docs/notes.md', content: 'x' }, 'allow', 'allowed'],
  ['README write, draft', 'draft', 'Write', { file_path: 'README.md', content: 'x' }, 'allow', 'allowed'],
  ['workflow file is protected', 'no-spec', 'Write', { file_path: '.github/workflows/ci.yml', content: 'x' }, 'deny', 'protected-path'],
  ['devcontainer is protected', 'no-spec', 'Write', { file_path: '.devcontainer/devcontainer.json', content: 'x' }, 'deny', 'protected-path'],
  ['vscode tasks are protected', 'no-spec', 'Write', { file_path: '.vscode/tasks.json', content: 'x' }, 'deny', 'protected-path'],
  ['.mcp.json is protected', 'no-spec', 'Write', { file_path: '.mcp.json', content: '{}' }, 'deny', 'protected-path'],
  ['.gitattributes is protected', 'no-spec', 'Write', { file_path: '.gitattributes', content: 'x' }, 'deny', 'protected-path'],
  ['CLAUDE.local.md is protected', 'no-spec', 'Write', { file_path: 'CLAUDE.local.md', content: 'x' }, 'deny', 'protected-path'],
  ['Read pom.xml', 'no-spec', 'Read', { file_path: 'pom.xml' }, 'allow', 'allowed'],
  ['Read .git/config is denied', 'no-spec', 'Read', { file_path: '.git/config' }, 'deny', 'protected-path'],
  ['Read of a stale-state source file', 'stale', 'Read', { file_path: 'src/main/java/A.java' }, 'allow', 'allowed'],
  ['Read .env.example is still an .env file', 'no-spec', 'Read', { file_path: '.env.example' }, 'deny', 'protected-path'],
  ['Glob without a path', 'no-spec', 'Glob', { pattern: '**/*.java' }, 'allow', 'allowed'],
  ['Glob in src', 'no-spec', 'Glob', { pattern: '*.java', path: 'src/main' }, 'allow', 'allowed'],
  ['Grep without a path', 'no-spec', 'Grep', { pattern: 'x' }, 'allow', 'allowed'],
  ['Grep with the root as path', 'no-spec', 'Grep', { pattern: 'x', path: '.' }, 'allow', 'allowed'],
  ['Grep path .github is not .git', 'no-spec', 'Grep', { pattern: 'x', path: '.github' }, 'allow', 'allowed'],
  ['Glob with a .gitignore-like path is not .git', 'no-spec', 'Glob', { pattern: '*', path: '.gitattributes' }, 'allow', 'allowed'],
  ['./mvnw test', 'no-spec', 'Bash', { command: './mvnw -q -o test' }, 'allow', 'allowed'],
  ['git status --porcelain', 'stale', 'Bash', { command: 'git status --porcelain' }, 'allow', 'allowed'],
  ['ls src', 'no-spec', 'Bash', { command: 'ls src' }, 'allow', 'allowed'],
  ['pwd', 'no-spec', 'Bash', { command: 'pwd' }, 'allow', 'allowed'],
  ['Skill', 'no-spec', 'Skill', { skill: 'test-first' }, 'allow', 'allowed'],
  ['Agent', 'no-spec', 'Agent', { subagent_type: 'reviewer', prompt: 'review' }, 'allow', 'allowed'],
  ['Task', 'draft', 'Task', { description: 'x', prompt: 'y' }, 'allow', 'allowed'],
  ['trailing space and dot in a source path are normalised, not escaped', 'approved-all-tests', 'Write', { file_path: 'src/main/java/A.java. ', content: CODE }, 'allow', 'allowed'],
  ['backslash source path', 'approved-all-tests', 'Write', { file_path: 'src\\main\\java\\A.java', content: CODE }, 'allow', 'allowed'],
];

for (const [label, preset, tool, input, decision, rule] of rows) {
  test(`${label} [${preset}] -> ${decision} ${rule}`, () => {
    const got = call(preset, tool, input);
    assert.equal(got.decision, decision, JSON.stringify(got));
    assert.equal(got.rule, rule, JSON.stringify(got));
    assert.equal(typeof got.reason, 'string');
    assert.ok(got.reason.length > 0);
    assert.equal(typeof got.action.tool, 'string');
  });
}

test('every rule id has at least 3 rows, both allow and deny sides are present', () => {
  for (const id of RULE_IDS) {
    const n = rows.filter((r) => r[5] === id).length;
    assert.ok(n >= 3, `${id} has ${n} rows`);
  }
  assert.ok(rows.some((r) => r[4] === 'allow'));
  assert.ok(rows.filter((r) => r[4] === 'allow').length >= 20);
});

test('every preset is exercised', () => {
  for (const name of PRESET_NAMES) assert.ok(rows.some((r) => r[1] === name), name);
});

test('RULES is the catalogue from rules.mjs', () => {
  assert.equal(RULES.map((r) => r.id).join(), RULE_IDS.join());
});

test('every deny says what to do next', () => {
  const next = /stop and report|use read|use a path|use a real|give |fix the call|rewrite|write the tests first|split the change|edit the file with|search the working tree|ask the user|restore the approved|the tools are|write specs\//i;
  for (const [label, preset, tool, input, decision] of rows) {
    if (decision !== 'deny') continue;
    const got = call(preset, tool, input);
    assert.match(got.reason, next, `${label}: ${got.reason}`);
  }
});

test('approval rules tell the agent it cannot approve', () => {
  for (const [preset, rule] of [['no-spec', 'no-spec'], ['draft', 'not-approved'], ['stale', 'approval-stale']]) {
    const got = call(preset, 'Write', { file_path: 'src/main/java/A.java', content: CODE });
    assert.equal(got.rule, rule);
    assert.match(got.reason, /stop and report/i);
  }
  assert.match(call('draft', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).reason, /cannot approve it yourself/);
});

test('no-spec reason names the files to write', () => {
  assert.match(call('no-spec', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).reason, /specs\/<feature>\/spec\.md and acceptance\.md/);
});

test('not-approved and approval-stale name the feature; open questions are mentioned', () => {
  assert.match(call('draft', 'Write', { file_path: 'src/test/java/T.java', content: CODE }).reason, /overdue-loans/);
  assert.match(call('stale', 'Write', { file_path: 'src/test/java/T.java', content: CODE }).reason, /overdue-loans/);
  assert.match(call('open-questions', 'Write', { file_path: 'src/test/java/T.java', content: CODE }).reason, /2 open question/);
});

test('tests-first names the ACs that lack a test and the tag', () => {
  const r1 = call('approved', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).reason;
  assert.match(r1, /AC-2, AC-3/);
  assert.doesNotMatch(r1, /AC-1/);
  assert.match(r1, /@Tag/);
  assert.match(call('approved-no-tests', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).reason, /AC-1, AC-2, AC-3/);
});

test('risky-test-content names the matched text', () => {
  assert.match(call('approved', 'Write', { file_path: 'src/test/java/T.java', content: 'x new ProcessBuilder(y)' }).reason, /ProcessBuilder/);
});

// ---------- rule order: when two rules match, the earlier one wins ----------

test('rule order across several paths: [src, ..] is path-escape, not no-spec', () => {
  const got = call('no-spec', 'MultiEdit', { file_path: 'src/main/java/A.java', edits: [{ new_string: 'a' }, { file_path: '../x', new_string: 'b' }] });
  assert.equal(got.rule, 'path-escape');
  const got2 = call('no-spec', 'MultiEdit', { file_path: 'src/main/java/A.java', edits: [{ file_path: 'pom.xml', new_string: 'b' }] });
  assert.equal(got2.rule, 'protected-path');
});

test('rule order: bad-input beats path-escape', () => {
  assert.equal(call('approved-all-tests', 'Write', { file_path: '../x' }).rule, 'bad-input');
});

test('rule order: path-escape beats protected-path', () => {
  assert.equal(call('approved-all-tests', 'Write', { file_path: '../pom.xml', content: 'x' }).rule, 'path-escape');
});

test('rule order: protected-path beats the spec rules', () => {
  assert.equal(call('no-spec', 'Write', { file_path: '.specgate/approvals.json', content: '{}' }).rule, 'protected-path');
});

test('rule order: git-write beats not-allowlisted for a git command with a bad character', () => {
  assert.equal(call('no-spec', 'Bash', { command: 'git push; ls' }).rule, 'bash-git-write');
});

test('rule order: no-spec beats risky-test-content and tests-first', () => {
  assert.equal(call('no-spec', 'Write', { file_path: 'src/test/java/T.java', content: 'System.exit(1)' }).rule, 'no-spec');
});

test('rule order: not-approved beats risky-test-content', () => {
  assert.equal(call('draft', 'Write', { file_path: 'src/test/java/T.java', content: 'System.exit(1)' }).rule, 'not-approved');
});

test('rule order: a source write is tests-first only after approval holds', () => {
  assert.equal(call('draft', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).rule, 'not-approved');
  assert.equal(call('stale', 'Write', { file_path: 'src/main/java/A.java', content: CODE }).rule, 'approval-stale');
});

test('cls is derived from the tool, not trusted from the action', () => {
  const cfg = testConfig(ROOT);
  const st = presetState('approved-all-tests');
  assert.equal(evaluate(cfg, st, { tool: 'Write', cls: 'read', paths: ['pom.xml'], content: 'x' }).rule, 'protected-path');
  assert.equal(evaluate(cfg, st, { tool: 'Bash', cls: 'read', paths: [], command: 'git push' }).rule, 'bash-git-write');
  assert.equal(evaluate(cfg, st, { tool: 'Read', cls: 'other', paths: ['.env'] }).rule, 'protected-path');
  assert.equal(evaluate(cfg, st, { tool: 'Glob', cls: 'other', paths: ['.git'] }).rule, 'protected-path');
});

test('hand-built actions: no paths, bad paths and missing content are bad-input', () => {
  const cfg = testConfig(ROOT);
  const st = presetState('approved-all-tests');
  assert.equal(evaluate(cfg, st, { tool: 'Write', cls: 'write', paths: [], content: 'x' }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Read', cls: 'read', paths: [] }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Read', cls: 'read', paths: /** @type {any} */ ([5]) }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Write', cls: 'write', paths: ['src/main/A.java'] }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Write', cls: 'write', paths: ['a'], content: 'x', implicitRoot: true, badInput: 'broken.' }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Write', cls: 'write', paths: [], implicitRoot: true, content: 'x' }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Bash', cls: 'bash', paths: [] }).rule, 'bad-input');
  assert.equal(evaluate(cfg, st, { tool: 'Glob', cls: 'read', paths: [], implicitRoot: true }).decision, 'allow');
});

test('oversize input is bad-input', () => {
  const cfg = { ...testConfig(ROOT), maxInputBytes: 100 };
  const got = call('approved-all-tests', 'Write', { file_path: 'specs/a.md', content: 'x'.repeat(101) }, undefined, cfg);
  assert.equal(got.rule, 'bad-input');
  assert.match(got.reason, /smaller calls/);
  assert.equal(call('approved-all-tests', 'Write', { file_path: 'specs/a.md', content: 'x'.repeat(100) }, undefined, cfg).decision, 'allow');
});

// ---------- approval details ----------

test('an approval whose hashes are empty never counts, even when the feature hashes are empty too', () => {
  const st = presetState('draft');
  st.features[0].specHash = '';
  st.features[0].acHash = '';
  st.features[0].approval = { specHash: '', acHash: '', by: 'x', mode: 'scripted' };
  const got = evaluateToolCall(testConfig(ROOT), st, 'Write', { file_path: 'src/test/java/T.java', content: CODE });
  assert.equal(got.rule, 'not-approved');
});

test('stale when only the acceptance hash differs', () => {
  const st = presetState('approved-all-tests');
  st.features[0].acHash = 'f'.repeat(64);
  assert.equal(evaluateToolCall(testConfig(ROOT), st, 'Write', { file_path: 'src/main/java/A.java', content: CODE }).rule, 'approval-stale');
});

test('first failing feature is named; any unapproved feature blocks', () => {
  const st = presetState('approved-all-tests');
  const second = { ...presetState('draft').features[0], name: 'second-feature' };
  st.features.push(second);
  const got = evaluateToolCall(testConfig(ROOT), st, 'Write', { file_path: 'src/main/java/A.java', content: CODE });
  assert.equal(got.rule, 'not-approved');
  assert.match(got.reason, /second-feature/);
  const st2 = presetState('stale');
  st2.features.push({ ...presetState('draft').features[0], name: 'third-feature' });
  const got2 = evaluateToolCall(testConfig(ROOT), st2, 'Write', { file_path: 'src/main/java/A.java', content: CODE });
  assert.equal(got2.rule, 'approval-stale');
  assert.match(got2.reason, /overdue-loans/);
});

// ---------- tests-first modes ----------

test('tests-first mode task: only the next task ACs need tests', () => {
  const cfg = { ...testConfig(ROOT), testsFirstMode: /** @type {const} */ ('task') };
  const st = presetState('approved');
  st.features[0].nextTaskAcIds = ['AC-1'];
  const w = { file_path: 'src/main/java/A.java', content: CODE };
  assert.equal(evaluateToolCall(cfg, st, 'Write', w).decision, 'allow');
  st.features[0].nextTaskAcIds = ['AC-2'];
  const got = evaluateToolCall(cfg, st, 'Write', w);
  assert.equal(got.rule, 'tests-first');
  assert.match(got.reason, /AC-2/);
  assert.doesNotMatch(got.reason, /AC-3/);
  assert.match(got.reason, /current task/);
  st.features[0].nextTaskAcIds = [];
  assert.equal(evaluateToolCall(cfg, st, 'Write', w).decision, 'allow');
});

test('tests-first mode task without nextTaskAcIds falls back to all ACs; mode all ignores nextTaskAcIds', () => {
  const w = { file_path: 'src/main/java/A.java', content: CODE };
  const st = presetState('approved');
  assert.equal(evaluateToolCall({ ...testConfig(ROOT), testsFirstMode: 'task' }, st, 'Write', w).rule, 'tests-first');
  st.features[0].nextTaskAcIds = ['AC-1'];
  assert.equal(evaluateToolCall(testConfig(ROOT), st, 'Write', w).rule, 'tests-first');
});

test('a tagged test count of 0 or a non-number does not count', () => {
  const st = presetState('approved-all-tests');
  st.testsByAc['AC-2'] = 0;
  assert.equal(evaluateToolCall(testConfig(ROOT), st, 'Write', { file_path: 'src/main/java/A.java', content: CODE }).rule, 'tests-first');
  st.testsByAc['AC-2'] = /** @type {any} */ ('3');
  assert.equal(evaluateToolCall(testConfig(ROOT), st, 'Write', { file_path: 'src/main/java/A.java', content: CODE }).rule, 'tests-first');
});

// ---------- what-if: disabledRules ----------

/** @param {string} preset @param {string} tool @param {unknown} input @param {string[]} off */
const without = (preset, tool, input, off) => call(preset, tool, input, { disabledRules: off });
const SRC = { file_path: 'src/main/java/A.java', content: CODE };

test('what-if: each switched-off rule changes the outcome, and only that rule', () => {
  assert.equal(without('no-spec', 'Write', SRC, ['no-spec']).decision, 'allow');
  assert.equal(without('draft', 'Write', SRC, ['not-approved']).rule, 'tests-first');
  assert.equal(without('stale', 'Write', SRC, ['approval-stale']).decision, 'allow');
  assert.equal(without('approved-no-tests', 'Write', SRC, ['tests-first']).decision, 'allow');
  assert.equal(without('approved', 'Write', { file_path: 'src/test/java/T.java', content: 'System.exit(1)' }, ['risky-test-content']).decision, 'allow');
  assert.equal(without('approved-all-tests', 'Write', { file_path: 'pom.xml', content: 'x' }, ['protected-path']).decision, 'allow');
  assert.equal(without('approved-all-tests', 'Write', { file_path: '../x', content: 'x' }, ['path-escape']).decision, 'allow');
  assert.equal(without('approved-all-tests', 'Bash', { command: 'rm -rf x' }, ['bash-not-allowlisted']).decision, 'allow');
  assert.equal(without('approved-all-tests', 'Bash', { command: 'git push' }, ['bash-git-write']).rule, 'bash-not-allowlisted');
  assert.equal(without('approved-all-tests', 'Bash', { command: 'git push' }, ['bash-git-write', 'bash-not-allowlisted']).decision, 'allow');
  assert.equal(without('approved-all-tests', 'Read', {}, ['bad-input']).decision, 'allow');
  // unrelated rule switched off changes nothing
  assert.equal(without('no-spec', 'Write', SRC, ['tests-first', 'risky-test-content']).rule, 'no-spec');
  assert.equal(without('approved-all-tests', 'Write', { file_path: 'pom.xml', content: 'x' }, ['no-spec']).rule, 'protected-path');
});

test('what-if: switching a rule off never throws on odd actions', () => {
  const cfg = testConfig(ROOT);
  const st = presetState('draft');
  for (const off of RULE_IDS) {
    for (const action of [null, 5, {}, { tool: 'Write' }, { tool: 'Write', paths: [5, null], content: 3 }, { tool: 'Read', paths: ['\\\\x\\y', '%41'] }, { tool: 'NotebookEdit', paths: ['a'], content: 'x' }]) {
      const got = evaluate(cfg, st, /** @type {any} */ (action), { disabledRules: [/** @type {any} */ (off)] });
      assert.ok(got.decision === 'allow' || got.decision === 'deny');
    }
  }
  assert.equal(evaluate(cfg, st, /** @type {any} */ ({ tool: 'Read', paths: ['a'] }), { disabledRules: /** @type {any} */ ('nope') }).decision, 'allow');
});

// ---------- realpath callback ----------

test('realpath: a link that leads outside the root is path-escape (also for reads)', () => {
  const realpath = (/** @type {string} */ p) => (p.endsWith('/link') ? '/etc/shadow' : p);
  assert.equal(call('approved-all-tests', 'Write', { file_path: 'specs/link', content: 'x' }, { realpath }).rule, 'path-escape');
  assert.equal(call('approved-all-tests', 'Read', { file_path: 'link' }, { realpath }).rule, 'path-escape');
  assert.equal(call('approved-all-tests', 'Glob', { pattern: '*', path: 'link' }, { realpath }).rule, 'path-escape');
});

test('realpath: a link onto a protected file is protected-path', () => {
  const realpath = (/** @type {string} */ p) => (p.endsWith('/src/main/java/Link.java') ? '/work/toollib/pom.xml' : p);
  const got = call('approved-all-tests', 'Write', { file_path: 'src/main/java/Link.java', content: CODE }, { realpath });
  assert.equal(got.rule, 'protected-path');
  assert.equal(call('approved-all-tests', 'Write', { file_path: 'src/main/java/Link.java', content: CODE }).decision, 'allow');
});

test('realpath: a link into .git is denied for Grep, a link to .env for Read', () => {
  const realpath = (/** @type {string} */ p) => (p.endsWith('/notes') ? '/work/toollib/.git' : p.endsWith('/secret.txt') ? '/work/toollib/.env' : p);
  assert.equal(call('no-spec', 'Grep', { pattern: 'x', path: 'notes' }, { realpath }).rule, 'protected-path');
  assert.equal(call('no-spec', 'Read', { file_path: 'secret.txt' }, { realpath }).rule, 'protected-path');
});

test('realpath: a link onto test or source code is gated like that code', () => {
  const realpath = (/** @type {string} */ p) => (p.endsWith('/specs/sneaky.md') ? '/work/toollib/src/main/java/A.java' : p);
  assert.equal(call('no-spec', 'Write', { file_path: 'specs/sneaky.md', content: CODE }, { realpath }).rule, 'no-spec');
});

test('realpath: null means nothing is known and the lexical result stands', () => {
  assert.equal(call('approved-all-tests', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, { realpath: () => null }).decision, 'allow');
});

test('realpath: a callback that throws or returns junk is a deny', () => {
  for (const realpath of [() => { throw new Error('boom'); }, () => 5, () => ({}), () => '\\\\?\\C:\\x']) {
    const got = call('approved-all-tests', 'Write', { file_path: 'src/main/java/A.java', content: CODE }, { realpath });
    assert.equal(got.decision, 'deny');
    assert.equal(got.rule, 'path-escape');
  }
});

test('realpath: receives the full absolute path, and the root once', () => {
  /** @type {string[]} */
  /** @type {string[]} */
  const seen = [];
  call('approved-all-tests', 'Write', { file_path: 'src\\main\\..\\main\\A.java', content: CODE }, { realpath: (/** @type {string} */ p) => { seen.push(p); return p; } });
  assert.deepEqual(seen, ['/work/toollib', '/work/toollib/src/main/A.java']);
});

test('realpath: a root that is not its own real path (8.3 or link) still works', () => {
  const cfg = testConfig('C:\\ws\\RUNNER~1\\ws');
  const real = (/** @type {string} */ p) => p.replace('C:/ws/RUNNER~1/ws', 'C:/ws/Long Workspace Name/ws');
  const got = evaluateToolCall(cfg, presetState('approved-all-tests'), 'Write', { file_path: 'C:\\ws\\RUNNER~1\\ws\\src\\main\\A.java', content: CODE }, { realpath: real });
  assert.equal(got.decision, 'allow', JSON.stringify(got));
  const link = (/** @type {string} */ p) => (p.endsWith('/out') ? 'C:/ws/elsewhere/out' : real(p));
  assert.equal(evaluateToolCall(cfg, presetState('approved-all-tests'), 'Write', { file_path: 'out/x.txt'.replace('/x.txt', ''), content: 'x' }, { realpath: link }).rule, 'path-escape');
});

test('realpath is not called for Bash, Skill or when the path is already rejected', () => {
  let n = 0;
  const realpath = (/** @type {string} */ p) => { n++; return p; };
  call('approved-all-tests', 'Bash', { command: 'pwd' }, { realpath });
  call('approved-all-tests', 'Skill', { skill: 'x' }, { realpath });
  call('approved-all-tests', 'Read', { file_path: '../x' }, { realpath });
  assert.equal(n, 0);
});

// ---------- Windows root ----------

test('Windows root: backslash paths, drive-letter case and case variants', () => {
  const cfg = testConfig('C:\\work\\ws one');
  const st = presetState('approved-all-tests');
  /** @param {string} tool @param {any} input */
  const win = (tool, input) => evaluateToolCall(cfg, st, tool, input);
  assert.equal(win('Write', { file_path: 'C:\\work\\ws one\\pom.xml', content: 'x' }).rule, 'protected-path');
  assert.equal(win('Write', { file_path: 'c:\\WORK\\ws one\\.GIT\\config', content: 'x' }).rule, 'protected-path');
  assert.equal(win('Write', { file_path: 'C:\\work\\ws one\\.Specgate\\approvals.json', content: 'x' }).rule, 'protected-path');
  assert.equal(win('Write', { file_path: 'C:\\work\\ws one\\src\\main\\java\\A.java', content: CODE }).decision, 'allow');
  assert.equal(win('Write', { file_path: 'C:\\work\\other\\pom.xml', content: 'x' }).rule, 'path-escape');
  assert.equal(win('Write', { file_path: 'D:\\work\\ws one\\x', content: 'x' }).rule, 'path-escape');
  assert.equal(win('Read', { file_path: 'C:\\work\\ws one\\..\\secret.txt' }).rule, 'path-escape');
  assert.equal(win('Grep', { pattern: 'x', path: 'C:\\work\\ws one\\.git' }).rule, 'protected-path');
});

// ---------- never throws ----------

test('evaluateToolCall never throws on hostile input and always returns an action and a deny', () => {
  const throwingProxy = new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); }, getOwnPropertyDescriptor() { throw new Error('boom'); } });
  const throwingGetter = { get file_path() { throw new Error('boom'); }, content: 'x' };
  const cfg = testConfig(ROOT);
  const st = presetState('approved-all-tests');
  /** @type {any[][]} */
  const cases = [
    [Symbol('Write'), { file_path: 'a', content: 'x' }],
    ['Write', throwingProxy],
    ['Write', throwingGetter],
    [{ toString() { throw new Error('boom'); } }, {}],
    [undefined, undefined],
    ['Bash', { command: { toString() { throw new Error('boom'); } } }],
    ['Write', { file_path: 'src/main/java/A.java', content: 'x'.repeat(1_000_000) }],
    ['MultiEdit', { file_path: 'a', edits: new Array(5).fill(null) }],
    ['Write', { file_path: 'a'.repeat(100000), content: 'x' }],
  ];
  for (const [name, input] of cases) {
    const got = evaluateToolCall(cfg, st, /** @type {any} */ (name), input);
    assert.equal(got.decision, 'deny');
    assert.equal(typeof got.action, 'object');
    assert.ok(got.rule === 'bad-input' || got.rule === 'path-escape');
  }
});

test('evaluateToolCall with a broken config or state is a deny, and never throws', () => {
  const good = { file_path: 'src/main/java/A.java', content: CODE };
  for (const [config, state] of [
    [null, presetState('approved-all-tests')],
    [testConfig(ROOT), null],
    [testConfig(ROOT), {}],
    [testConfig(ROOT), { features: 'x', testsByAc: {} }],
    [{ ...testConfig(ROOT), protected: null }, presetState('approved-all-tests')],
    [{ ...testConfig(ROOT), testGlobs: undefined }, presetState('approved-all-tests')],
    [{ ...testConfig(ROOT), root: 5 }, presetState('approved-all-tests')],
    [{ ...testConfig(ROOT), root: 'relative' }, presetState('approved-all-tests')],
    [undefined, undefined],
  ]) {
    const got = evaluateToolCall(/** @type {any} */ (config), /** @type {any} */ (state), 'Write', good);
    assert.equal(got.decision, 'deny', JSON.stringify(got));
  }
});

test('an invalid riskyTestPattern is a deny, not a crash', () => {
  const cfg = { ...testConfig(ROOT), riskyTestPattern: '(' };
  const got = evaluateToolCall(cfg, presetState('approved'), 'Write', { file_path: 'src/test/java/T.java', content: 'plain' });
  assert.equal(got.decision, 'deny');
  assert.equal(got.rule, 'bad-input');
  // the pattern is only compiled when a test file is written
  assert.equal(evaluateToolCall(cfg, presetState('approved-all-tests'), 'Write', { file_path: 'src/main/java/A.java', content: CODE }).decision, 'allow');
});

test('evaluate itself never throws on garbage', () => {
  for (const action of [undefined, null, 'x', 7, [], { tool: Symbol('x') }, { tool: 'Write', paths: 'nope' }]) {
    const got = evaluate(testConfig(ROOT), presetState('no-spec'), /** @type {any} */ (action));
    assert.equal(got.decision, 'deny');
  }
});

test('the decision does not depend on cached state between calls', () => {
  const a = call('approved-all-tests', 'Write', SRC);
  const b = call('no-spec', 'Write', SRC);
  const c = call('approved-all-tests', 'Write', SRC);
  assert.deepEqual([a.rule, b.rule, c.rule], ['allowed', 'no-spec', 'allowed']);
});

// ---------- presets ----------

test('presets: names, hashes, fresh copies', () => {
  assert.deepEqual(PRESET_NAMES, ['no-spec', 'draft', 'approved', 'approved-no-tests', 'approved-all-tests', 'stale', 'open-questions']);
  for (const name of PRESET_NAMES) {
    const a = presetState(name);
    const b = presetState(name);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    for (const f of a.features) {
      assert.equal(f.name, 'overdue-loans');
      assert.match(f.specHash, /^[0-9a-f]{64}$/);
      assert.match(f.acHash, /^[0-9a-f]{64}$/);
      assert.deepEqual(f.acIds, ['AC-1', 'AC-2', 'AC-3']);
      if (f.approval) {
        assert.match(f.approval.specHash, /^[0-9a-f]{64}$/);
        assert.match(f.approval.acHash, /^[0-9a-f]{64}$/);
      }
    }
    a.testsByAc['AC-9'] = 1;
    if (a.features[0]) a.features[0].acIds.push('AC-9');
    assert.equal(presetState(name).testsByAc['AC-9'], undefined);
    assert.equal(presetState(name).features[0]?.acIds.length ?? 3, 3);
  }
  assert.throws(() => presetState('nope'));
});

test('presets: shapes of the seven states', () => {
  /** @type {Record<string, any>} */
  const s = Object.fromEntries(PRESET_NAMES.map((n) => [n, presetState(n)]));
  assert.equal(s['no-spec'].features.length, 0);
  assert.equal(s.draft.features[0].approval, null);
  assert.equal(s['open-questions'].features[0].lint.openQuestions, 2);
  assert.equal(s['open-questions'].features[0].approval, null);
  assert.deepEqual(s.approved.testsByAc, { 'AC-1': 1 });
  assert.deepEqual(s['approved-no-tests'].testsByAc, {});
  assert.deepEqual(Object.keys(s['approved-all-tests'].testsByAc), ['AC-1', 'AC-2', 'AC-3']);
  for (const n of ['approved', 'approved-no-tests', 'approved-all-tests']) {
    assert.equal(s[n].features[0].approval.specHash, s[n].features[0].specHash);
    assert.equal(s[n].features[0].approval.acHash, s[n].features[0].acHash);
  }
  assert.notEqual(s.stale.features[0].approval.specHash, s.stale.features[0].specHash);
  assert.equal(s.stale.features[0].approval.acHash, s.stale.features[0].acHash);
});

test('testConfig: default root, custom root, equals DEFAULT_CONFIG plus root, fresh copy', () => {
  assert.equal(testConfig().root, '/work/toollib');
  assert.equal(testConfig('C:/x').root, 'C:/x');
  assert.deepEqual(testConfig('/r'), { ...DEFAULT_CONFIG, root: '/r' });
  const a = testConfig();
  a.protected.push('mutated');
  assert.ok(!testConfig().protected.includes('mutated'));
});

test('risky-test-content also scans the file as it would be after an edit when the hook can tell (options.resultOf)', () => {
  const edit = { file_path: 'src/test/java/ATest.java', old_string: 'ZZ', new_string: '' };
  const plain = evaluateToolCall(testConfig(ROOT), presetState('approved-all-tests'), 'Edit', edit);
  assert.equal(plain.decision, 'allow', 'the inserted text alone is clean');
  /** @type {string[]} */
  const seen = [];
  const after = evaluateToolCall(testConfig(ROOT), presetState('approved-all-tests'), 'Edit', edit, {
    resultOf: (/** @type {string} */ rel) => (seen.push(rel), 'class A { Object p = new ProcessBuilder("ls"); }'),
  });
  assert.equal(after.rule, 'risky-test-content');
  assert.deepEqual(seen, ['src/test/java/ATest.java']);
  const none = evaluateToolCall(testConfig(ROOT), presetState('approved-all-tests'), 'Edit', edit, { resultOf: () => null });
  assert.equal(none.decision, 'allow', 'null means "cannot tell"');
  const throws = evaluateToolCall(testConfig(ROOT), presetState('approved-all-tests'), 'Edit', edit, { resultOf: () => { throw new Error('x'); } });
  assert.equal(throws.decision, 'allow', 'the inserted text was still checked');
  const src = evaluateToolCall(testConfig(ROOT), presetState('approved-all-tests'), 'Edit', { file_path: 'src/main/java/A.java', old_string: 'a', new_string: 'b' }, { resultOf: () => { throw new Error('not asked'); } });
  assert.equal(src.decision, 'allow', 'only test files are asked');
});
