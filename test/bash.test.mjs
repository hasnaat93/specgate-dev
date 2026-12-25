import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyBash, GIT_WRITE_SUBCOMMANDS } from '../plugin/gate/bash.mjs';

// [command, kind, shape-or-subcommand]
const allowed = [
  ['./mvnw test', 'mvnw'],
  ['./mvnw -q test', 'mvnw'],
  ['./mvnw -o test', 'mvnw'],
  ['./mvnw -q -o test', 'mvnw'],
  ['./mvnw -q -o -Dtest=LoanServiceTest test', 'mvnw'],
  ['./mvnw -Dtest=LoanServiceTest#borrow,OtherTest.other test', 'mvnw'],
  ['./mvnw -q test-compile', 'mvnw'],
  ['./mvnw -q -o verify', 'mvnw'],
  ['git status --porcelain', 'git-status'],
  ['ls', 'ls'],
  ['ls src', 'ls'],
  ['ls src/main/java', 'ls'],
  ['ls ./specs', 'ls'],
  ['ls .', 'ls'],
  ['ls a-b/c_d.e', 'ls'],
  ['pwd', 'pwd'],
];

for (const [command, shape] of allowed) {
  test(`allowed: ${command}`, () => {
    assert.deepEqual(classifyBash(command), { kind: 'allowed', shape });
  });
}

// Each allowed shape has a near miss that must be denied.
const notAllowed = [
  // not the exact shape
  ['empty string', ''],
  ['git status without --porcelain', 'git status'],
  ['git status with a second flag', 'git status --porcelain -b'],
  ['mvnw with the wrong goal', './mvnw package'],
  ['mvnw install', './mvnw install'],
  ['mvnw deploy', './mvnw deploy'],
  ['mvnw install with the allowed flags', './mvnw -q -o install'],
  ['mvnw clean', './mvnw clean test'],
  ['mvnw flags out of order', './mvnw -o -q test'],
  ['mvnw without ./', 'mvnw test'],
  ['mvnw absolute', '/work/toollib/mvnw test'],
  ['mvnw with extra property', './mvnw -DskipTests test'],
  ['mvnw with a bad test name', './mvnw -Dtest=a/b test'],
  ['mvnw -Dtest empty', './mvnw -Dtest= test'],
  ['mvnw with a path property', './mvnw -Dtest=A -Dmaven.test.failure.ignore=true test'],
  ['mvnw double space', './mvnw  test'],
  ['mvnw trailing space', './mvnw test '],
  ['mvnw leading space', ' ./mvnw test'],
  ['mvnw with a tab', './mvnw\ttest'],
  ['ls with a flag', 'ls -la'],
  ['ls with a flag after a path', 'ls src -la'],
  ['ls with two paths', 'ls src specs'],
  ['ls parent', 'ls ..'],
  ['ls parent path', 'ls ../x'],
  ['ls nested parent', 'ls src/../..'],
  ['ls absolute', 'ls /etc'],
  ['ls home', 'ls ~'],
  ['ls windows drive', 'ls C:/x'],
  ['ls backslash', 'ls src\\main'],
  ['pwd with an argument', 'pwd -P'],
  ['cat a file', 'cat pom.xml'],
  ['cp', 'cp a b'],
  ['mv', 'mv a b'],
  ['rm', 'rm -rf src'],
  ['curl', 'curl https://example.com'],
  ['python -c', 'python -c print(1)'],
  ['node -e', 'node -e 1'],
  ['sed -i', 'sed -i s/a/b/ pom.xml'],
  ['tee', 'tee out.txt'],
  ['touch', 'touch x'],
  ['mkdir', 'mkdir x'],
  ['not a command', 'hello'],
  // git diff, log and show are not available (they can write with --output)
  ['git diff', 'git diff'],
  ['git log', 'git log'],
  ['git show', 'git show HEAD'],
  // banned metacharacters, one row each
  ['semicolon chain', './mvnw test; ls'],
  ['and chain', './mvnw test && ls'],
  ['background', './mvnw test &'],
  ['pipe', 'ls | cat'],
  ['redirect out', 'ls > out.txt'],
  ['append', 'ls >> out.txt'],
  ['redirect in', 'cat < pom.xml'],
  ['echo redirect', 'echo hi > x'],
  ['backtick', 'ls `pwd`'],
  ['dollar substitution', 'ls $(pwd)'],
  ['dollar variable', 'ls $HOME'],
  ['subshell', '(ls)'],
  ['brace group', '{ ls; }'],
  ['star glob', 'ls src/*'],
  ['question glob', 'ls sr?'],
  ['bracket glob', 'ls [a-z]'],
  ['newline chain', 'ls\nrm -rf x'],
  ['carriage return chain', 'ls\rrm x'],
  ['here-doc', 'cat <<EOF\nx\nEOF'],
  ['single quotes', "ls 'src'"],
  ['double quotes', 'ls "src"'],
  ['backslash escape', 'ls src\\ main'],
  // env prefixes
  ['env prefix', 'FOO=bar ./mvnw test'],
  ['JAVA_HOME prefix', 'JAVA_HOME=/x ./mvnw test'],
  ['empty env value', 'A= ls'],
  ['underscore env', '_x=1 pwd'],
];

for (const [label, command] of notAllowed) {
  test(`not-allowlisted: ${label}`, () => {
    const got = classifyBash(command);
    assert.equal(got.kind, 'not-allowlisted', JSON.stringify(got));
    assert.ok(got.reason.length > 30);
  });
}

test('chains that start with a non-git command are not-allowlisted, not git-write', () => {
  for (const c of ['ls; git push', 'ls && git commit -m x', './mvnw test; git push origin main']) {
    assert.equal(classifyBash(c).kind, 'not-allowlisted', c);
  }
});

test('a chain after git status is not-allowlisted (the chain is the problem)', () => {
  assert.equal(classifyBash('git status --porcelain; git status').kind, 'not-allowlisted');
  assert.equal(classifyBash('git status --porcelain && ls').kind, 'not-allowlisted');
});

test('a chain after a git write subcommand is still git-write', () => {
  assert.equal(classifyBash('git push;ls').kind, 'git-write');
  assert.equal(classifyBash('git commit -m x && git push').kind, 'git-write');
});

test('env prefix before git is not-allowlisted (it does not start with git)', () => {
  assert.equal(classifyBash('GIT_DIR=x git push').kind, 'not-allowlisted');
});

test('Windows ignores case and .exe: Git push, GIT PUSH and git.exe commit are git-write', () => {
  for (const c of ['Git push origin main', 'GIT PUSH', 'git.exe commit -m x', 'GIT.EXE -c core.pager=x status']) {
    assert.equal(classifyBash(c).kind, 'git-write', c);
  }
  assert.equal(classifyBash('GIT status --porcelain').kind, 'not-allowlisted');
  assert.equal(classifyBash('gitk push').kind, 'not-allowlisted');
});

test('diff, log, show give their own reason text', () => {
  for (const c of ['git diff', 'git log', 'git show HEAD']) {
    const got = classifyBash(c);
    assert.equal(got.kind, 'not-allowlisted');
    assert.match(got.reason, /git diff, git log and git show are not available/);
  }
});

test('the glob character reason names the character', () => {
  assert.match(/** @type {any} */ (classifyBash('ls src/*')).reason, /"\*"/);
  assert.match(/** @type {any} */ (classifyBash('ls a\nb')).reason, /line break/);
});

for (const sub of GIT_WRITE_SUBCOMMANDS) {
  test(`git-write subcommand: git ${sub}`, () => {
    for (const c of [`git ${sub}`, `git ${sub} -x foo`, `git --no-pager ${sub}`, `git -C somewhere ${sub}`, `  git ${sub}`]) {
      const got = classifyBash(c);
      assert.equal(got.kind, 'git-write', c);
      if (got.kind === 'git-write') {
        assert.equal(got.subcommand, sub, c);
        assert.match(got.reason, /stop and report/i);
      }
    }
  });
}

test('there are exactly the 16 planned git write subcommands', () => {
  assert.deepEqual(
    [...GIT_WRITE_SUBCOMMANDS].sort(),
    ['add', 'apply', 'branch', 'checkout', 'clean', 'commit', 'config', 'merge', 'push', 'rebase', 'remote', 'reset', 'restore', 'stash', 'switch', 'tag'],
  );
});

// Flag rows: git commands that carry a dangerous flag, even on a subcommand that is not a write by name.
const flagRows = [
  ['git diff --output=x', '--output'],
  ['git diff --output x', '--output'],
  ['git log --output=out.txt', '--output'],
  ['git show --output=out.txt HEAD', '--output'],
  ['git diff --ext-diff', '--ext-diff'],
  ['git log --ext-diff -p', '--ext-diff'],
  ['git diff --textconv', '--textconv'],
  ['git show --textconv HEAD:file', '--textconv'],
  ['git --exec-path=/opt/evil status', '--exec-path'],
  ['git --exec-path status', '--exec-path'],
  ['git -c core.pager=evil status --porcelain', '-c'],
  ['git -c core.fsmonitor=evil status', '-c'],
  ['git -ccore.pager=evil status', '-ccore.pager'],
  ['git -C /srv status --porcelain', '-C'],
  ['git -C.. status', '-C..'],
  ['git status --porcelain --output=x', '--output'],
  ['git status -c', '-c'],
];

for (const [command, flag] of flagRows) {
  test(`git flag row: ${command}`, () => {
    const got = classifyBash(command);
    assert.equal(got.kind, 'git-write');
    if (got.kind === 'git-write') assert.ok(got.reason.includes(flag.startsWith('-C') || flag.startsWith('-c') ? flag.slice(0, 2) : flag), got.reason);
  });
}

test('git quoting does not hide the subcommand', () => {
  assert.equal(classifyBash("git 'push'").kind, 'git-write');
  assert.equal(classifyBash('git "commit" -m x').kind, 'git-write');
});

test('subcommand search skips global options with a value', () => {
  const got = classifyBash('git --git-dir x --work-tree y push');
  assert.equal(got.kind, 'git-write');
  if (got.kind === 'git-write') assert.equal(got.subcommand, 'push');
});

test('git word boundary: gitk and github are not git', () => {
  assert.equal(classifyBash('gitk push').kind, 'not-allowlisted');
  assert.equal(classifyBash('git-lfs push').kind, 'not-allowlisted');
});

test('hostile or odd input never throws', () => {
  for (const v of [undefined, null, 5, {}, [], true, Symbol('x'), () => 1, 'a'.repeat(100000), '\u0000', 'git', 'git ', 'git -', 'git -C', 'git --']) {
    const got = classifyBash(/** @type {any} */ (v));
    assert.ok(['allowed', 'git-write', 'not-allowlisted'].includes(got.kind));
    assert.notEqual(got.kind, 'allowed');
  }
});

test('plain "git" alone is not-allowlisted', () => {
  assert.equal(classifyBash('git').kind, 'not-allowlisted');
});

test('there are at least 40 bash rows', () => {
  assert.ok(allowed.length + notAllowed.length + flagRows.length >= 40);
});
