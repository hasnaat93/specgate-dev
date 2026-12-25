// AC-16: the scrubber has a positive test with planted strings, and the repo scan (tracked and untracked-but-not-ignored
// files, plus recordings/) finds nothing personal. All literals live in test/scrub.patterns.mjs, which the scan skips.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createScrubber, createLocalScrubber, SCRUB_VERSION, VIRTUAL_ROOT } from '../record/scrub.mjs';
import {
  EMAIL_RE, FAKE, PLANTED, PUBLIC_EMAIL, RECORDING_ONLY_PATTERNS, SCAN_EXCLUDE, SCAN_PATTERNS, isAllowedEmail,
} from './scrub.patterns.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/**
 * @typedef {{ userNames: string[], dirs: string[] }} Personal
 * Everything that finds leaks in a text: the static patterns, non-public emails, and the personal values of a machine.
 * @param {string} text @param {Personal} personal @param {boolean} [inRecording]
 * @returns {{ id: string, match: string }[]}
 */
function findLeaks(text, personal, inRecording = false) {
  /** @type {{ id: string, match: string }[]} */
  const hits = [];
  for (const p of [...SCAN_PATTERNS, ...(inRecording ? RECORDING_ONLY_PATTERNS : [])]) {
    for (const m of text.matchAll(new RegExp(p.re.source, p.re.flags))) hits.push({ id: p.id, match: m[0] });
  }
  for (const m of text.matchAll(new RegExp(EMAIL_RE.source, EMAIL_RE.flags))) {
    if (!isAllowedEmail(m[0])) hits.push({ id: 'email', match: m[0] });
  }
  for (const dir of personal.dirs) {
    for (const variant of [dir, dir.replace(/\\/g, '/'), dir.replace(/\\/g, '\\\\')]) {
      if (variant.length > 3 && text.toLowerCase().includes(variant.toLowerCase())) hits.push({ id: 'personal-dir', match: variant });
    }
  }
  for (const name of personal.userNames) {
    if (name.length < 2) continue;
    // the bare name is fine (it is the owner's public name); the name as a path segment is not
    const re = new RegExp(`[\\\\/]${escapeRe(name)}(?:[\\\\/"'\`]|$|\\s)`, 'gim');
    for (const m of text.matchAll(re)) hits.push({ id: 'user-in-path', match: m[0] });
  }
  return hits;
}

/** @returns {Personal} */
function machinePersonal() {
  const home = os.homedir();
  const dirs = new Set([home, os.tmpdir()]);
  for (const d of [home, os.tmpdir()]) {
    try {
      dirs.add(fs.realpathSync.native(d));
    } catch {
      // keep the plain form
    }
  }
  const userNames = new Set([path.basename(home)]);
  try {
    userNames.add(os.userInfo().username);
  } catch {
    // no user info
  }
  return { userNames: [...userNames], dirs: [...dirs] };
}

const FAKE_PERSONAL = { userNames: [FAKE.userName], dirs: [FAKE.homeWin, FAKE.tempWin] };

function fakeScrubber() {
  return createScrubber({
    workspaceDirs: [FAKE.workspaceWin],
    homeDirs: [FAKE.homeWin, FAKE.home83],
    userNames: [FAKE.userName],
    tempDirs: [FAKE.tempWin],
    jdkDirs: [FAKE.jdkWin],
  });
}

test('scrub version is set', () => {
  assert.equal(typeof SCRUB_VERSION, 'string');
  assert.ok(SCRUB_VERSION.length > 0);
});

for (const sample of PLANTED) {
  test(`planted string: ${sample.id}`, () => {
    // the scan sees the planted leak, so scan and scrubber are tested against each other
    const before = findLeaks(sample.text, FAKE_PERSONAL);
    if (sample.leak.length > 0) assert.ok(before.length > 0, `the scan does not flag the planted string ${sample.id}`);
    else assert.deepEqual(before, [], `false positive on ${sample.id}`);

    const scrubber = fakeScrubber();
    const out = scrubber.text(sample.text);
    for (const leak of sample.leak) {
      assert.ok(!out.toLowerCase().includes(leak.toLowerCase()), `${sample.id}: "${leak}" survived in: ${out}`);
    }
    if (sample.expectIn) assert.ok(out.includes(sample.expectIn), `${sample.id}: expected ${sample.expectIn} in: ${out}`);
    for (const keep of sample.keep ?? []) assert.ok(out.includes(keep), `${sample.id}: ${keep} was replaced in: ${out}`);
    assert.deepEqual(findLeaks(out, FAKE_PERSONAL), [], `${sample.id}: the scan still flags the scrubbed text: ${out}`);

    if (sample.leak.length > 0) assert.ok(scrubber.counts.total > 0, 'a replacement must be counted');
    else assert.equal(scrubber.counts.total, 0, `${sample.id}: nothing should have been replaced`);

    // scrubbing is idempotent: a second pass replaces nothing
    const total = scrubber.counts.total;
    assert.equal(scrubber.text(out), out);
    assert.equal(scrubber.counts.total, total);
  });
}

test('the workspace dir becomes the virtual root before any temp or home rule, in every spelling', () => {
  const ws = FAKE.workspaceWin;
  const scrubber = fakeScrubber();
  const spellings = [
    `${ws}\\src\\main\\A.java`,
    `${ws.replace(/\\/g, '/')}/src/main/A.java`,
    `${ws.replace(/\\/g, '\\\\')}\\\\src\\\\main\\\\A.java`,
    `${FAKE.workspaceMsys}/src/main/A.java`,
    `${FAKE.workspaceMixedCase}\\src\\main\\A.java`,
    `${ws}\\src/main\\A.java`,
  ];
  for (const s of spellings) assert.equal(scrubber.text(s), `${VIRTUAL_ROOT}/src/main/A.java`, s);
  assert.equal(scrubber.text(`cd "${ws}" && ls`), `cd "${VIRTUAL_ROOT}" && ls`);
  // a sibling folder that merely starts with the same name is not the workspace
  assert.equal(scrubber.text(`${ws}2\\x`).startsWith(VIRTUAL_ROOT), false);
  assert.ok(!scrubber.text(`${ws}2\\x`).includes('Jane Roe'));
});

test('a short (8.3) form is scrubbed when the caller lists it', () => {
  const short = FAKE.workspace83;
  const scrubber = createScrubber({ workspaceDirs: [FAKE.workspaceWin, short], homeDirs: [FAKE.homeWin], userNames: [], tempDirs: [FAKE.tempWin] });
  assert.equal(scrubber.text(`${short}\\src\\test\\T.java`), `${VIRTUAL_ROOT}/src/test/T.java`);
});

test('structured values: gate action paths, config root, hook fields; input is not mutated', () => {
  const scrubber = fakeScrubber();
  const ws = FAKE.workspaceWin;
  const original = {
    action: { tool: 'Write', paths: [`${ws}\\src\\main\\A.java`], content: 'class A {}' },
    gateConfig: { root: ws, planGlobs: ['specs/**'] },
    hook: { cwd: ws, session_id: FAKE.sessionId, transcript_path: `${FAKE.homeWin}\\.claude\\projects\\C--Users-${FAKE.userName}-x\\t.jsonl`, other: 1 },
    outside: { cwd: FAKE.otherDir },
    [`${ws}\\key`]: true,
  };
  const frozen = JSON.stringify(original);
  const out = scrubber.value(original);
  assert.equal(JSON.stringify(original), frozen);
  assert.deepEqual(out.action.paths, ['/work/toollib/src/main/A.java']);
  assert.equal(out.gateConfig.root, VIRTUAL_ROOT);
  assert.equal(out.hook.cwd, VIRTUAL_ROOT);
  assert.equal(out.hook.session_id, '<redacted>');
  assert.equal(out.hook.transcript_path, '<redacted>');
  assert.equal(out.hook.other, 1);
  assert.equal(out.outside.cwd, '<redacted>');
  assert.equal(out.action.content, 'class A {}');
  assert.ok('/work/toollib/key' in out);
  assert.deepEqual(findLeaks(JSON.stringify(out), FAKE_PERSONAL), []);
});

test('counts: total, and the part made inside tool inputs', () => {
  const scrubber = fakeScrubber();
  scrubber.text(`see ${FAKE.homeWin}\\a`);
  assert.deepEqual(scrubber.counts, { total: 1, insideToolInputs: 0 });
  const inside = scrubber.inToolInput(() => scrubber.value({ command: `cd ${FAKE.workspaceWin} && ls`, note: FAKE.privateEmail }));
  assert.deepEqual(inside, { command: 'cd /work/toollib && ls', note: '<email>' });
  assert.deepEqual(scrubber.counts, { total: 3, insideToolInputs: 2 });
  scrubber.text(`${FAKE.uuidA}`);
  assert.deepEqual(scrubber.counts, { total: 4, insideToolInputs: 2 });
  // nested scopes unwind
  scrubber.inToolInput(() => scrubber.inToolInput(() => scrubber.text(FAKE.uuidB)));
  scrubber.text(FAKE.uuidA);
  assert.deepEqual(scrubber.counts, { total: 6, insideToolInputs: 3 });
});

test('model prose, code and the owner identity are not touched', () => {
  const scrubber = fakeScrubber();
  const prose = [
    'An overdue loan is one not returned two open days after the due date.',
    'Portfolio project by Hasnat Ahmed',
    `Contact: ${PUBLIC_EMAIL}`,
    'LoanService#borrow(long memberId, long toolId) throws IllegalStateException',
    'src/main/java/org/lanternst/toollib/loan/LoanService.java:42',
    '- R-1 [functional] A member with an overdue loan cannot borrow.',
    'cwd is the working directory, session is a word',
  ].join('\n');
  assert.equal(scrubber.text(prose), prose);
  assert.equal(scrubber.counts.total, 0);
});

test('the scrubber for this machine removes this machine\'s home, temp and user name in every slash style', () => {
  const personal = machinePersonal();
  const scrubber = createLocalScrubber({ workspaceDirs: [] });
  const samples = [];
  for (const d of personal.dirs) {
    samples.push(`${d}\\x\\y.txt`, `${d.replace(/\\/g, '/')}/x/y.txt`, `"${d}"`, `${d.replace(/\\/g, '\\\\')}\\\\x`);
  }
  for (const name of personal.userNames) samples.push(`saved under D:\\Backups\\${name}\\docs`);
  for (const s of samples) {
    const leaksBefore = findLeaks(s, personal);
    assert.ok(leaksBefore.length > 0 || s.length > 0);
    const out = scrubber.text(s);
    assert.deepEqual(findLeaks(out, personal), [], `still leaking: ${out}`);
  }
  // the owner's name by itself is allowed to stay, also when it is this machine's user name
  for (const name of personal.userNames) assert.equal(scrubber.text(`Written by ${name}.`), `Written by ${name}.`);
});

/**
 * @param {string} base directory the relative paths are under @param {string[]} files relative paths
 * @param {Personal} personal
 * @returns {string[]} "path:line: rule" for every hit
 */
function scanFiles(base, files, personal) {
  /** @type {string[]} */
  const out = [];
  for (const rel of files) {
    const norm = rel.replace(/\\/g, '/');
    if (SCAN_EXCLUDE.includes(norm)) continue;
    const abs = path.join(base, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 8192).includes(0)) continue; // binary
    const text = buf.toString('utf8');
    const lines = text.split('\n');
    lines.forEach((line, k) => {
      for (const hit of findLeaks(line, personal, norm.startsWith('recordings/'))) out.push(`${norm}:${k + 1}: ${hit.id}`);
    });
  }
  return out;
}

/** @param {string} dir @param {string} rel @returns {string[]} */
function walk(dir, rel = '') {
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

/** @returns {string[]} files of the repo: tracked, plus untracked and not ignored, plus everything under recordings/ */
function repoFiles() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  /** @type {string[]} */
  let files;
  if (r.status === 0) files = r.stdout.split('\0').filter(Boolean);
  else files = walk(root).filter((f) => !/^(node_modules|\.git|\.next|out)\//.test(f));
  const recordings = path.join(root, 'recordings');
  if (fs.existsSync(recordings)) files.push(...walk(recordings).map((f) => `recordings/${f}`));
  return [...new Set(files)].filter((f) => !/^(node_modules|\.next|out)\//.test(f));
}

test('the scan itself finds planted leaks in files and ignores clean ones', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrub-scan-'));
  try {
    /** @type {string[]} */
    const flagged = [];
    /** @type {string[]} */
    const clean = [];
    for (const sample of PLANTED) {
      const file = `${sample.id}.txt`;
      fs.writeFileSync(path.join(tmp, file), `line one\n${sample.text}\nline three\n`);
      (sample.leak.length > 0 ? flagged : clean).push(file);
    }
    const hits = scanFiles(tmp, [...flagged, ...clean], FAKE_PERSONAL);
    for (const f of flagged) assert.ok(hits.some((h) => h.startsWith(`${f}:2:`)), `not flagged: ${f}`);
    for (const f of clean) assert.ok(!hits.some((h) => h.startsWith(f)), `false positive: ${f}`);
    // excluded files are skipped
    fs.mkdirSync(path.join(tmp, 'test'));
    fs.writeFileSync(path.join(tmp, 'test', 'scrub.patterns.mjs'), PLANTED[0].text);
    assert.deepEqual(scanFiles(tmp, ['test/scrub.patterns.mjs'], FAKE_PERSONAL), []);
    // surefire properties are flagged in a recording, not elsewhere
    fs.mkdirSync(path.join(tmp, 'recordings', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'recordings', 'r1', 'surefire.xml'), '<testsuite><properties><property name="a" value="b"/></properties></testsuite>\n');
    fs.writeFileSync(path.join(tmp, 'plain.xml'), '<testsuite><properties><property name="a" value="b"/></properties></testsuite>\n');
    assert.ok(scanFiles(tmp, ['recordings/r1/surefire.xml'], FAKE_PERSONAL).some((h) => h.endsWith('surefire-properties')));
    assert.deepEqual(scanFiles(tmp, ['plain.xml'], FAKE_PERSONAL), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('repo scan: no home path, user name, session id, temp path, non-public email, token or JDK path in any file', () => {
  const files = repoFiles();
  assert.ok(files.length > 10, 'the file list looks empty');
  assert.ok(files.includes('record/scrub.mjs'), 'untracked files must be part of the scan');
  const hits = scanFiles(root, files, machinePersonal());
  assert.deepEqual(hits, [], `personal data found:\n${hits.join('\n')}`);
});

test('repo scan with the directories of a Linux runner: no file names the temp or home folder of the runner', () => {
  // On a Windows machine the scan above cannot see these; on the Linux CI leg it is the same scan with the real values.
  const hits = scanFiles(root, repoFiles(), { userNames: ['runner'], dirs: [['', 'tmp'].join('/'), ['', 'home', 'runner'].join('/')] });
  assert.deepEqual(hits, [], `a Linux runner would report personal data:\n${hits.join('\n')}`);
});
