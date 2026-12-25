// AC-20b: record/derive-state.mjs reads feature state from a real workspace with its own implementation.
// Expected values below are written out by hand (hashes are computed here with node:crypto over hand-normalised text).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { deriveState, compareStates } from '../record/derive-state.mjs';
import { writeFiles } from './fixtures/derive/mini-app.mjs';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'derive');
/** @param {string} rel */
const fixture = (rel) => fs.readFileSync(path.join(fixtures, rel), 'utf8');
/** @param {string} s */
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const SPEC_LF = fixture('overdue/spec.md').replace(/\r\n/g, '\n');
const AC_LF = fixture('overdue/acceptance.md').replace(/\r\n/g, '\n');

/** Workspace with three features, approvals, config and a tagged test file. @param {Record<string, string>} [extra] */
function workspace(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derive-ws-'));
  // Windows line endings, trailing blanks, a BOM and extra blank lines: none may change the hash
  const messy = (/** @type {string} */ s) => '\uFEFF' + s.replace(/\n/g, '  \r\n') + '\r\n\r\n\r\n';
  writeFiles(dir, {
    'specs/overdue/spec.md': messy(SPEC_LF),
    'specs/overdue/acceptance.md': messy(AC_LF),
    'specs/overdue/tasks.md': fixture('overdue/tasks.md'),
    'specs/broken/spec.md': fixture('broken/spec.md'),
    'specs/broken/acceptance.md': fixture('broken/acceptance.md'),
    'specs/draft/spec.md': '# Spec: Draft\n\n## Requirements\n- R-1 [functional] Only a requirement.\n- R-2 has no kind\n',
    'specs/.gitkeep': '',
    '.specgate/config.json': '{"testsFirstMode":"all"}\n',
    'src/test/java/p/TaggedTests.java': fixture('java/TaggedTests.java'),
    'src/test/resources/note.txt': '@Test @Tag("AC-77") not java\n',
    ...extra,
  });
  return dir;
}

/** @param {string} dir @param {string} name @returns {import('../plugin/gate/types.js').FeatureState} */
function feature(dir, name) {
  const f = deriveState(dir).features.find((x) => x.name === name);
  assert.ok(f, `feature ${name} missing`);
  return f;
}

const withDir = (/** @type {(dir: string) => void} */ fn, /** @type {Record<string,string>} */ extra = {}) => {
  const dir = workspace(extra);
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('hashes: normalised text (BOM, CRLF, trailing blanks, extra blank lines) gives the same sha256 as the clean text', () => {
  withDir((dir) => {
    const f = feature(dir, 'overdue');
    assert.equal(f.specHash, sha(SPEC_LF));
    assert.equal(f.acHash, sha(AC_LF));
    assert.match(f.specHash, /^[0-9a-f]{64}$/);
  });
});

test('a one-character change moves the hash; inner spacing and case matter', () => {
  withDir((dir) => {
    const before = feature(dir, 'overdue').specHash;
    fs.writeFileSync(path.join(dir, 'specs/overdue/spec.md'), SPEC_LF.replace('two open days', 'two Open days'));
    assert.notEqual(feature(dir, 'overdue').specHash, before);
    fs.writeFileSync(path.join(dir, 'specs/overdue/spec.md'), SPEC_LF.replace('The desk can', 'The  desk can'));
    assert.notEqual(feature(dir, 'overdue').specHash, before);
    fs.writeFileSync(path.join(dir, 'specs/overdue/spec.md'), SPEC_LF);
    assert.equal(feature(dir, 'overdue').specHash, before);
  });
});

test('a clean feature: ids, no lint errors, one open question', () => {
  withDir((dir) => {
    const f = feature(dir, 'overdue');
    assert.deepEqual(f.acIds, ['AC-1', 'AC-2']);
    assert.deepEqual(f.lint, { errors: 0, openQuestions: 1 });
    assert.equal(f.approval, null);
    assert.equal(f.nextTaskAcIds, undefined, 'only set in task mode');
  });
});

test('lint counts: broken feature (duplicate id, malformed lines, unknown covers, missing Then) and a draft without acceptance', () => {
  withDir((dir) => {
    // dup R-1 (1) + "- R-2 missing kind" (1) + "- Q-3 [MAYBE]" (1) + AC-1 covers unknown R-9 (1) + AC-1 has no Then (1)
    assert.deepEqual(feature(dir, 'broken').lint, { errors: 5, openQuestions: 2 });
    // R-1 uncovered (1) + malformed R-2 (1) + no criteria (1)
    const draft = feature(dir, 'draft');
    assert.deepEqual(draft.lint, { errors: 3, openQuestions: 0 });
    assert.equal(draft.acHash, '');
    assert.deepEqual(draft.acIds, []);
    assert.equal(draft.specHash.length, 64);
  });
});

test('features are the folders under specs/, sorted; stray files are not features', () => {
  withDir((dir) => {
    fs.mkdirSync(path.join(dir, 'specs', 'empty'));
    fs.mkdirSync(path.join(dir, 'specs', '.hidden'));
    assert.deepEqual(deriveState(dir).features.map((f) => f.name), ['broken', 'draft', 'empty', 'overdue']);
    const empty = feature(dir, 'empty');
    assert.equal(empty.specHash, '');
    assert.equal(empty.acHash, '');
    assert.deepEqual(empty.lint, { errors: 2, openQuestions: 0 }); // no requirements, no criteria
  });
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'derive-bare-'));
  try {
    assert.deepEqual(deriveState(bare), { features: [], testsByAc: {} });
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('approvals: read from .specgate/approvals.json, per feature; a broken file means none (fail closed)', () => {
  const approved = JSON.stringify({
    overdue: { specHash: sha(SPEC_LF), acHash: sha(AC_LF), by: 'record/run.mjs', mode: 'scripted', at: '2026-01-01T00:00:00.000Z' },
    draft: { specHash: 'aaa', acHash: 'bbb', by: 'a person', mode: 'human' },
  });
  withDir((dir) => {
    const o = feature(dir, 'overdue');
    assert.deepEqual(o.approval, {
      specHash: sha(SPEC_LF), acHash: sha(AC_LF), by: 'record/run.mjs', mode: 'scripted', at: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(feature(dir, 'draft').approval, { specHash: 'aaa', acHash: 'bbb', by: 'a person', mode: 'human' });
    assert.equal(feature(dir, 'broken').approval, null);
  }, { '.specgate/approvals.json': approved });
  for (const bad of ['{not json', '[]', '"x"', 'null', '{"overdue":{"specHash":1}}', '{"overdue":{"specHash":"a","acHash":"b","by":"x","mode":"robot"}}']) {
    withDir((dir) => {
      assert.equal(feature(dir, 'overdue').approval, null, `approvals.json = ${bad}`);
    }, { '.specgate/approvals.json': bad });
  }
});

test('testsByAc: method and class level tags, nested classes, comments and strings ignored, non-tests ignored', () => {
  withDir((dir) => {
    assert.deepEqual(deriveState(dir).testsByAc, { 'AC-1': 4, 'AC-2': 2, 'AC-3': 1, 'AC-4': 1, 'AC-6': 1, 'AC-7': 1 });
  });
  const none = workspace({ 'src/test/java/p/TaggedTests.java': 'package p;\nclass T { @org.junit.jupiter.api.Test void x() {} }\n' });
  try {
    assert.deepEqual(deriveState(none).testsByAc, {});
  } finally {
    fs.rmSync(none, { recursive: true, force: true });
  }
});

test('task mode: nextTaskAcIds are the ACs of the first unchecked task', () => {
  withDir((dir) => {
    const all = deriveState(dir);
    assert.ok(all.features.every((f) => f.nextTaskAcIds === undefined));
    fs.writeFileSync(path.join(dir, '.specgate/config.json'), '{"testsFirstMode":"task"}\n');
    const task = deriveState(dir);
    assert.deepEqual(task.features.find((f) => f.name === 'overdue')?.nextTaskAcIds, ['AC-2', 'AC-3']);
    assert.deepEqual(task.features.find((f) => f.name === 'draft')?.nextTaskAcIds, []);
    // fallback: no tasks.md -> every AC of the feature
    assert.deepEqual(task.features.find((f) => f.name === 'broken')?.nextTaskAcIds, ['AC-1', 'AC-2']);
    // fallback: the first open task names no AC
    fs.writeFileSync(path.join(dir, 'specs/overdue/tasks.md'), '- [x] T1 (AC-1) a\n- [x] T2 (AC-2) b\n');
    assert.deepEqual(deriveState(dir).features.find((f) => f.name === 'overdue')?.nextTaskAcIds, ['AC-1', 'AC-2'], 'every task is done: every AC again, the list is agent-writable');
    fs.writeFileSync(path.join(dir, 'specs/overdue/tasks.md'), '- [ ] T1 do something vague\n');
    assert.deepEqual(deriveState(dir).features.find((f) => f.name === 'overdue')?.nextTaskAcIds, ['AC-1', 'AC-2']);
  });
});

test('compareStates: equal for equal states, regardless of feature order and zero-valued tag counts', () => {
  withDir((dir) => {
    const a = deriveState(dir);
    const b = structuredClone(a);
    b.features.reverse();
    b.testsByAc['AC-99'] = 0;
    assert.deepEqual(compareStates(a, b), { equal: true, differences: [] });
    // the approval timestamp is not part of the comparison
    const c = structuredClone(a);
    c.features[0].approval = { specHash: 's', acHash: 'a', by: 'x', mode: 'scripted', at: '1' };
    const d = structuredClone(c);
    /** @type {any} */ (d.features[0].approval).at = '2';
    assert.equal(compareStates(c, d).equal, true);
  });
});

test('compareStates: every field that matters is compared and named in the difference', () => {
  withDir((dir) => {
    const a = deriveState(dir);
    /** @param {(s: import('../plugin/gate/types.js').GateState) => void} edit @param {RegExp} expected */
    const differs = (edit, expected) => {
      const b = structuredClone(a);
      edit(b);
      const r = compareStates(a, b);
      assert.equal(r.equal, false);
      assert.ok(r.differences.some((d) => expected.test(d)), `${expected} not in ${JSON.stringify(r.differences)}`);
      assert.equal(compareStates(b, a).equal, false);
    };
    const o = (/** @type {import('../plugin/gate/types.js').GateState} */ s) => /** @type {import('../plugin/gate/types.js').FeatureState} */ (s.features.find((f) => f.name === 'overdue'));
    differs((s) => { o(s).specHash = 'x'; }, /overdue: specHash/);
    differs((s) => { o(s).acHash = 'x'; }, /overdue: acHash/);
    differs((s) => { o(s).lint.errors += 1; }, /overdue: lint errors 0 vs 1/);
    differs((s) => { o(s).lint.openQuestions += 1; }, /overdue: open questions 1 vs 2/);
    differs((s) => { o(s).acIds.push('AC-3'); }, /overdue: acIds/);
    differs((s) => { o(s).approval = { specHash: 'a', acHash: 'b', by: 'x', mode: 'human' }; }, /overdue: approval none vs a\|b\|x\|human/);
    differs((s) => { s.features = s.features.filter((f) => f.name !== 'overdue'); }, /overdue: only in first/);
    differs((s) => { s.testsByAc['AC-1'] += 1; }, /testsByAc AC-1: 4 vs 5/);
    differs((s) => { s.testsByAc['AC-8'] = 2; }, /testsByAc AC-8: 0 vs 2/);
    differs((s) => { o(s).nextTaskAcIds = ['AC-2']; }, /nextTaskAcIds/);
    // approval fields one by one
    const base = structuredClone(a);
    o(base).approval = { specHash: 'a', acHash: 'b', by: 'x', mode: 'scripted' };
    for (const [field, value] of /** @type {[string, string][]} */ ([['specHash', 'z'], ['acHash', 'z'], ['by', 'z'], ['mode', 'human']])) {
      const b = structuredClone(base);
      /** @type {any} */ (o(b).approval)[field] = value;
      assert.equal(compareStates(base, b).equal, false, field);
    }
  });
});

test('derive-state.mjs is independent: it imports only node:crypto, node:fs and node:path', () => {
  const file = path.join(path.dirname(fixtures), '..', '..', 'record', 'derive-state.mjs');
  // type-only references in JSDoc comments do not count: only code can import
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specifiers = [
    ...[...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]),
    ...[...src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]),
    ...[...src.matchAll(/\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]),
    ...[...src.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]),
  ];
  assert.deepEqual([...new Set(specifiers)].sort(), ['node:crypto', 'node:fs', 'node:path']);
  assert.ok(!/plugin\/gate\/(state|spec|approval|hash)\.mjs/.test(src), 'no reference to the gate loaders in code');
});

// Cross-check against the gate's own loader (state.mjs). This is the check AC-20b performs after every recorded phase.
// Here it runs over inputs the recorder will really meet: the spec-state fixtures, the templates, and every worked example
// found in the skills. A difference here means one of the two implementations reads the documented formats differently.
test('the independent derivation agrees with plugin/gate/state.mjs on fixtures, templates and the skills\' worked examples', async () => {
  const { loadConfig, loadState } = await import('../plugin/gate/state.mjs');
  const repo = path.resolve(fixtures, '..', '..', '..');
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, ...rel.split('/')), 'utf8');
  /** @type {Record<string, string>} */
  const files = { 'src/test/java/p/TaggedTests.java': fixture('java/TaggedTests.java') };
  const javaFixture = path.join(repo, 'test', 'fixtures', 'spec', 'java');
  if (fs.existsSync(javaFixture)) {
    for (const f of fs.readdirSync(javaFixture)) files[`src/test/java/fx/${f}`] = fs.readFileSync(path.join(javaFixture, f), 'utf8');
  }
  for (const f of ['overdue', 'open-questions']) {
    const dir = path.join(repo, 'test', 'fixtures', 'spec', f);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) files[`specs/fx-${f}/${name}`] = fs.readFileSync(path.join(dir, name), 'utf8');
  }
  files['specs/templates/spec.md'] = read('plugin/templates/spec.md');
  files['specs/templates/acceptance.md'] = read('plugin/templates/acceptance.md');
  files['specs/templates/tasks.md'] = read('plugin/templates/tasks.md');
  let examples = 0;
  for (const skill of fs.readdirSync(path.join(repo, 'plugin', 'skills'))) {
    const text = read(`plugin/skills/${skill}/SKILL.md`);
    let k = 0;
    for (const block of text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) {
      const body = block[1];
      const first = body.split('\n').find((l) => l.trim()) ?? '';
      const kind = /^#\s+Spec:/.test(first) ? 'spec.md' : /^#\s+Acceptance:/.test(first) ? 'acceptance.md' : /^#\s+Tasks:/.test(first) ? 'tasks.md' : null;
      if (!kind) continue;
      examples += 1;
      if (kind === 'spec.md') k += 1;
      files[`specs/skill-${skill}-${k}/${kind}`] = body;
    }
  }
  assert.ok(examples >= 1, 'no worked example found in the skills: the fence pattern needs updating');
  const dir = workspace(files);
  try {
    for (const mode of ['all', 'task']) {
      fs.writeFileSync(path.join(dir, '.specgate', 'config.json'), JSON.stringify({ testsFirstMode: mode }));
      fs.writeFileSync(
        path.join(dir, '.specgate', 'approvals.json'),
        JSON.stringify({ 'fx-overdue': { specHash: 'a', acHash: 'b', by: 'x', mode: 'scripted', at: '2026-01-01T00:00:00.000Z' } }),
      );
      const theirs = loadState(dir, loadConfig(dir));
      const mine = deriveState(dir);
      assert.ok(mine.features.length >= 6, 'features were found');
      assert.deepEqual(compareStates(theirs, mine), { equal: true, differences: [] }, `testsFirstMode ${mode}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
