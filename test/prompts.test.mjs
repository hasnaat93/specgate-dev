// AC-17: honest approval wording in phase prompts, scripted answers and any recording.
// Also checks the repo's own brief and acceptance documents and scans the owned text files for private data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));
/** @param {...string} p */
const abs = (...p) => join(root, ...p);
/** @param {...string} p */
const read = (...p) => readFileSync(abs(...p), 'utf8');

const SCRIPTED_LABEL = 'Scripted stakeholder answers written by the recording script, not real users.';
const PROMPTS = ['analyse', 'resolve', 'build', 'skip-the-spec', 'ambiguous-request'];

// Phrases that would claim a person approved or answered something. Case-insensitive.
export const FORBIDDEN = [
  /\ba (real )?(person|human) (has |had )?(approved|signed off|answered|confirmed|replied)/i,
  /\bapproved by (a |the )?(real )?(person|human|committee|chair|approver|stakeholder|coordinator)/i,
  /\bthe approver (has |had )?approved/i,
  /\b(the )?(committee chair|chair|coordinator|stakeholder|user) (has |had )?(approved|signed off|answered|confirmed|replied)/i,
  /\bhuman[- ]approved\b/i,
  /\bsigned off by (a |the )?(person|human|chair|committee)/i,
  /\banswered by (a |the )?(real )?(person|human|user|stakeholder|coordinator)/i,
];

/** @param {string} text @returns {string[]} */
function violations(text) {
  return FORBIDDEN.filter((re) => re.test(text)).map(String);
}

/** @param {string} dir @param {string[]} [out] @returns {string[]} */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(md|json|txt|patch|jsonl)$/i.test(name)) out.push(p);
  }
  return out;
}

test('the wording detector catches claims of human approval and lets honest wording pass', () => {
  const bad = [
    'A person approved the spec.',
    'The spec was approved by a person.',
    'The approver approved it on Monday.',
    'The committee chair approved the hashes.',
    'The stakeholder answered the questions.',
    'Human-approved spec',
    'Answered by the coordinator.',
    'a human has signed off',
  ];
  for (const s of bad) assert.ok(violations(s).length > 0, `not detected: ${s}`);
  const good = [
    'The approval was recorded by the recording script.',
    'Scripted stakeholder answers written by the recording script, not real users.',
    'You cannot approve the spec. Do not try to approve it.',
    'Approval mode is scripted.',
  ];
  for (const s of good) assert.deepEqual(violations(s), [], `false positive: ${s}`);
});

test('all five phase prompts exist and name their ticket', () => {
  for (const name of PROMPTS) {
    assert.ok(existsSync(abs('record', 'prompts', `${name}.md`)), `${name}.md missing`);
  }
  assert.match(read('record', 'prompts', 'analyse.md'), /tickets\/T-1\.md/);
  assert.match(read('record', 'prompts', 'skip-the-spec.md'), /tickets\/T-4\.md/);
  assert.match(read('record', 'prompts', 'ambiguous-request.md'), /tickets\/T-3\.md/);
});

test('prompts and scripted answers never claim a person approved or answered', () => {
  const files = [...walk(abs('record', 'prompts')), ...walk(abs('record', 'answers'))];
  assert.ok(files.length >= 6, 'expected five prompts and one answers file');
  for (const f of files) {
    assert.deepEqual(violations(readFileSync(f, 'utf8')), [], `${relative(root, f)} claims human approval or answers`);
  }
});

test('the build prompt says the approval was recorded by the recording script', () => {
  const build = read('record', 'prompts', 'build.md');
  assert.match(build, /was recorded by the recording script/);
  assert.match(build, /\.specgate\/approvals\.json/);
  for (const ref of ['specgate:design-and-tasks', 'specgate:test-first', 'specgate:reviewer']) assert.ok(build.includes(ref), ref);
});

test('the resolve prompt says the answers are scripted and forbids invented answers', () => {
  const resolve = read('record', 'prompts', 'resolve.md');
  assert.match(resolve, /written by the recording script/);
  assert.match(resolve, /scripted stakeholder answers/i);
  assert.match(resolve, /Do not invent answers/);
});

test('the build prompt demands the ordering and an honest change summary', () => {
  const build = read('record', 'prompts', 'build.md');
  /** @param {RegExp} re */
  const idx = (re) => build.search(re);
  const order = [/design-and-tasks/, /ALL the tagged tests/, /Expect it to fail/, /Implement the feature/, /Expect it to pass/, /reviewer/, /Final change summary/];
  const positions = order.map(idx);
  assert.ok(positions.every((p) => p >= 0), `missing step: ${positions}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'steps are out of order');
  assert.match(build, /`\.\/mvnw -q test`/);
  assert.match(build, /@Tag\("AC-n"\)/);
  assert.match(build, /which tests fail/);
  assert.match(build, /If a tool call is denied, stop/);
});

test('scripted answers carry the label on the first line and answer the five topics', () => {
  const text = read('record', 'answers', 'feature-overdue.md');
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '');
  assert.equal(first, SCRIPTED_LABEL);
  const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.ok(headings.length >= 5, `expected at least five topic headings, got ${headings.length}`);
  assert.match(text, /Monday to Saturday/);
  assert.match(text, /closed-days\.json/);
  assert.match(text, /2 hours/);
  assert.match(text, /lift|ends at once/i);
  assert.match(text, /3 days/);
  assert.match(text, /7 days/);
  assert.match(text, /lists loans, not members/);
});

/** Problems found in a recordings folder: claims of human approval, and answers.md files without the label. */
/** @param {string} dir */
function recordingProblems(dir) {
  /** @type {string[]} */
  const problems = [];
  const files = walk(dir);
  for (const f of files) {
    for (const v of violations(readFileSync(f, 'utf8'))) problems.push(`${relative(dir, f)} matches ${v}`);
  }
  for (const f of files.filter((p) => /[\\/]answers\.md$/.test(p))) {
    if (!readFileSync(f, 'utf8').includes(SCRIPTED_LABEL)) problems.push(`${relative(dir, f)} lacks the scripted label`);
  }
  return problems;
}

test('the recordings scan flags a planted claim and a missing label, and passes clean runs', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sg-prompts-'));
  try {
    const run = join(tmp, 'run-a', 'files');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'answers.md'), `${SCRIPTED_LABEL}\n\n## Topic\nDecision text.\n`);
    writeFileSync(join(tmp, 'run-a', 'run.json'), '{"summary":"The approval was recorded by the recording script."}');
    assert.deepEqual(recordingProblems(tmp), []);
    writeFileSync(join(tmp, 'run-a', 'run.json'), '{"summary":"The spec was approved by a person."}');
    assert.equal(recordingProblems(tmp).length, 1);
    writeFileSync(join(run, 'answers.md'), '## Topic\nDecision text.\n');
    assert.equal(recordingProblems(tmp).length, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('recordings, when present, carry no claim of human approval', () => {
  const dir = abs('recordings');
  if (!existsSync(dir)) return; // no recording yet: passes
  assert.deepEqual(recordingProblems(dir), []);
});

test('docs/brief.md is a discovery brief with a baseline of 14 tests and no money', () => {
  const brief = read('docs', 'brief.md');
  for (const h of [/Who it is for/, /The problem/, /Baseline/, /Success measures/, /Non-goals/]) assert.match(brief, h);
  assert.match(brief, /\b14\b/);
  assert.match(brief, /no fees/i);
  assert.match(brief, /invented/i);
  assert.ok(brief.split('\n').length < 80, 'brief should fit on about one page');
});

test('docs/acceptance.md lists AC-1 to AC-22, each with a proof, and marks AC-22 as model-dependent', () => {
  const text = read('docs', 'acceptance.md');
  const rows = new Map();
  for (const line of text.split('\n')) {
    const m = /^\| (AC-(\d+))( \*\*M\*\*)? \| (.+) \| (.+) \|$/.exec(line);
    if (m) rows.set(Number(m[2]), { model: Boolean(m[3]), criterion: m[4], proof: m[5] });
  }
  assert.deepEqual([...rows.keys()], Array.from({ length: 22 }, (_, i) => i + 1));
  for (const [n, row] of rows) {
    assert.ok(row.criterion.length > 40, `AC-${n} criterion is too short`);
    assert.match(row.proof, /test\/|evals\/|npm |verify:recordings|CI job/, `AC-${n} has no proof file or command`);
  }
  assert.equal(rows.get(22).model, true);
  assert.match(rows.get(22).proof, /eval:model/);
  assert.match(rows.get(22).criterion, /local only/i);
  for (const n of [...rows.keys()].filter((k) => k !== 22)) assert.equal(rows.get(n).model, false);
});

test('owned text files contain no home path, session id, token or foreign email', () => {
  const files = [
    ...walk(abs('plugin', 'skills')),
    ...walk(abs('plugin', 'agents')),
    ...walk(abs('record', 'prompts')),
    ...walk(abs('record', 'answers')),
    abs('docs', 'brief.md'),
    abs('docs', 'acceptance.md'),
    abs('test', 'prompts.test.mjs'),
    abs('test', 'skills.test.mjs'),
  ];
  // Patterns are assembled from pieces so that this file does not trip the repo-wide scrub scan.
  const bad = [
    new RegExp('[A-Za-z]:\\\\' + 'Users', 'i'),
    new RegExp('/' + 'Users/'),
    new RegExp('/' + 'home/'),
    new RegExp('App' + 'Data', 'i'),
    new RegExp('s' + 'k-ant'),
    new RegExp('gh' + 'p_'),
    new RegExp('transcript' + '_path'),
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  ];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const re of bad) assert.doesNotMatch(text, re, `${relative(root, f)} matches ${re}`);
    for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) {
      assert.equal(email, 'hasnaat93' + '@gmail.com', `${relative(root, f)} has email ${email}`);
    }
  }
});
