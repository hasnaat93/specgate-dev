import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInRoot, matchesGlob, matchesAny, joinRoot } from '../plugin/gate/paths.mjs';

const V = '/work/toollib';
const W = 'C:\\work\\ws one';
const S = 'C:/ws/RUNNER~1/ws'; // a root that is itself an 8.3 name

// [label, root, raw, expected rel or null, reason fragment when null]
/** @type {any[][]} */
const rows = [
  ['relative', V, 'src/main/A.java', 'src/main/A.java'],
  ['dot slash', V, './src/main/A.java', 'src/main/A.java'],
  ['the root itself', V, '.', ''],
  ['root with trailing slash', V, '/work/toollib/', ''],
  ['absolute inside virtual root', V, '/work/toollib/src/A.java', 'src/A.java'],
  ['dot dot collapses inside', V, 'src/main/../test/T.java', 'src/test/T.java'],
  ['double slash inside', V, 'src//main///A.java', 'src/main/A.java'],
  ['keeps case', V, 'SRC/Main/A.JAVA', 'SRC/Main/A.JAVA'],
  ['root compare ignores case', V, '/WORK/ToolLib/x.txt', 'x.txt'],
  ['dot dot above root', V, '../x', null, 'climbs'],
  ['deep dot dot above root', V, 'src/../../x', null, 'climbs'],
  ['absolute elsewhere', V, '/etc/passwd', null, 'outside'],
  ['sibling with same prefix', V, '/work/toollib-evil/x', null, 'outside'],
  ['parent of root', V, '/work', null, 'outside'],
  ['absolute dot dot out of root', V, '/work/toollib/../other/x', null, 'outside'],
  ['absolute back into root through dot dot', V, '/work/toollib/../toollib/x', 'x'],
  ['backslashes', V, 'src\\main\\A.java', 'src/main/A.java'],
  ['mixed slashes', V, 'src/main\\sub/A.java', 'src/main/sub/A.java'],
  ['percent encoded dot dot', V, '%2e%2e/x', null, '%'],
  ['percent encoded slash', V, 'src%2fmain', null, '%'],
  ['percent variable', V, '%TEMP%/x', null, '%'],
  ['tilde home', V, '~/x', null, '~'],
  ['tilde user', V, '~root/x', null, '~'],
  ['8.3 name', V, 'PROGRA~1/x', null, '~'],
  ['8.3 name of a file', V, 'src/POM~1.XML', null, '~'],
  ['trailing dot is stripped', V, 'pom.xml.', 'pom.xml'],
  ['trailing spaces are stripped', V, 'pom.xml   ', 'pom.xml'],
  ['trailing dot and space mix', V, 'src/main. ./A.java', 'src/main/A.java'],
  ['only dots segment', V, 'src/.../x', null, 'dots'],
  ['dot dot with trailing space', V, '.. /x', null, 'dots'],
  ['UNC with backslashes', V, '\\\\server\\share\\x', null, 'UNC'],
  ['UNC with slashes', V, '//server/share/x', null, 'UNC'],
  ['extended length prefix', W, '\\\\?\\C:\\work\\ws one\\pom.xml', null, 'UNC'],
  ['device prefix', W, '\\\\.\\C:\\work\\ws one\\pom.xml', null, 'UNC'],
  ['alternate data stream', V, 'pom.xml::$DATA', null, ':'],
  ['colon in a name', V, 'src/a:b.txt', null, ':'],
  ['drive relative', W, 'C:pom.xml', null, 'drive-relative'],
  ['empty string', V, '', null, 'empty'],
  ['NUL byte', V, 'a\u0000b', null, 'control'],
  ['newline', V, 'a\nb', null, 'control'],
  ['wildcard in name', V, 'src/*.java', null, 'valid'],
  ['device name', V, 'src/NUL', null, 'device'],
  ['device name with extension', V, 'src/con.txt', null, 'device'],
  ['windows root, relative', W, 'src\\main\\A.java', 'src/main/A.java'],
  ['windows root, absolute backslashes', W, 'C:\\work\\ws one\\src\\A.java', 'src/A.java'],
  ['windows root, forward slashes', W, 'C:/work/ws one/src/A.java', 'src/A.java'],
  ['windows root, lower case drive', W, 'c:\\work\\ws one\\src\\A.java', 'src/A.java'],
  ['windows root, upper case folders', W, 'C:\\WORK\\WS ONE\\pom.xml', 'pom.xml'],
  ['windows root, other drive', W, 'D:\\work\\ws one\\pom.xml', null, 'outside'],
  ['windows root, other folder', W, 'C:\\work\\ws two\\pom.xml', null, 'outside'],
  ['windows root, posix style absolute', W, '/work/ws one/pom.xml', null, 'outside'],
  ['windows root, dot dot out', W, 'C:\\work\\ws one\\..\\x', null, 'outside'],
  ['windows root, trailing dot in folder', W, 'C:\\work\\ws one.\\x', 'x'],
  ['8.3 root accepts files below it', S, 'C:/ws/RUNNER~1/ws/src/A.java', 'src/A.java'],
  ['8.3 root accepts relative', S, 'src/A.java', 'src/A.java'],
  ['8.3 below an 8.3 root is rejected', S, 'C:/ws/RUNNER~1/ws/PROGRA~1', null, '~'],
  ['relative root', 'work/toollib', 'x', null, 'absolute'],
  ['empty root', '', 'x', null, 'root'],
];

for (const [label, root, raw, want, why] of rows) {
  test(`resolveInRoot: ${label}`, () => {
    const got = /** @type {any} */ (resolveInRoot(root, raw));
    if (want === null) {
      assert.equal(got.ok, false, JSON.stringify(got));
      assert.match(got.reason, new RegExp(why.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'), 'i'));
    } else {
      assert.deepEqual(got, { ok: true, rel: want });
    }
  });
}

test('resolveInRoot: rejects a non-string path without throwing', () => {
  for (const v of [undefined, null, 5, {}, [], true]) assert.equal(resolveInRoot(V, v).ok, false);
});

test('resolveInRoot: rejects an overlong path', () => {
  assert.equal(resolveInRoot(V, 'a/'.repeat(3000)).ok, false);
});

test('there are at least 30 path rows', () => {
  assert.ok(rows.length >= 30);
});

test('joinRoot: absolute text for the realpath callback', () => {
  assert.equal(joinRoot(V, 'src/A.java'), '/work/toollib/src/A.java');
  assert.equal(joinRoot(V, ''), '/work/toollib');
  assert.equal(joinRoot(W, 'pom.xml'), 'C:/work/ws one/pom.xml');
  assert.equal(joinRoot('c:\\work\\ws one\\', ''), 'c:/work/ws one');
  assert.equal(joinRoot('C:/', 'x'), 'C:/x');
  assert.equal(joinRoot('relative', 'x'), null);
});

// [rel, glob, expected]
/** @type {any[][]} */
const globs = [
  ['src/main/Foo.java', 'src/main/**/*.java', true],
  ['src/main/a/b/Foo.java', 'src/main/**/*.java', true],
  ['src/main/Foo.kt', 'src/main/**/*.java', false],
  ['src/test/Foo.java', 'src/main/**/*.java', false],
  ['.git', '.git/**', true],
  ['.git/config', '.git/**', true],
  ['.git/refs/heads/main', '.git/**', true],
  ['.gitignore', '.git/**', false],
  ['.github/ci.yml', '.git/**', false],
  ['.GIT/config', '.git/**', true],
  ['specs', 'specs/**', true],
  ['specs/x/spec.md', 'specs/**', true],
  ['specsx/a', 'specs/**', false],
  ['pom.xml', 'pom.xml', true],
  ['POM.XML', 'pom.xml', true],
  ['pomXxml', 'pom.xml', false],
  ['sub/pom.xml', 'pom.xml', false],
  ['.env', '.env*', true],
  ['.env.local', '.env*', true],
  ['.envrc', '.env*', true],
  ['x/.env', '.env*', false],
  ['mvnw.cmd', 'mvnw*', true],
  ['mvnw', 'mvnw', true],
  ['.mvn/wrapper/x.properties', '.mvn/**', true],
  ['a.java', '*.java', true],
  ['a/b.java', '*.java', false],
  ['ab.java', '?b.java', true],
  ['a/b.java', 'a?b.java', false],
  ['x.java', 'x.jav?', true],
  ['a+b(1).txt', 'a+b(1).txt', true],
  ['aXb(1).txt', 'a.b(1).txt', false],
  ['a/b', 'a/**/b', true],
  ['a/x/y/b', 'a/**/b', true],
  ['ab', 'a/**/b', false],
  ['anything/at/all', '**', true],
  ['', '**', true],
  ['src/test/T.java', 'src/test/**', true],
  ['src/tests/T.java', 'src/test/**', false],
  ['dir[1]/x', 'dir[1]/*', true],
  ['dir1/x', 'dir[1]/*', false],
];

for (const [rel, glob, want] of globs) {
  test(`matchesGlob(${JSON.stringify(rel)}, ${JSON.stringify(glob)}) is ${want}`, () => {
    assert.equal(matchesGlob(rel, glob), want);
  });
}

test('matchesGlob: non-string input is false, matchesAny combines globs', () => {
  assert.equal(matchesGlob(/** @type {any} */ (5), 'a'), false);
  assert.equal(matchesAny('pom.xml', ['.git/**', 'pom.xml']), true);
  assert.equal(matchesAny('src/A.java', ['.git/**', 'pom.xml']), false);
  assert.equal(matchesAny('x', []), false);
});
