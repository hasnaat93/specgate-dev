// The documents must stay short where a reader starts, point at files that exist, and not contradict the CI that ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (/** @type {string} */ p) => readFileSync(join(root, p), 'utf8');
const readme = read('README.md');
const docs = readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md'));

test('README stays short enough to read in one sitting', () => {
  const words = readme.split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 1800, `README has ${words} words, the limit is 1800: move detail to docs/`);
});

test('README opens with one sentence that says what the tool is, and shows the skills table before any results', () => {
  const lines = readme.split('\n');
  assert.match(lines[2], /^A Claude Code plugin that /);
  const skills = readme.indexOf('## What this shows');
  assert.ok(skills > 0, 'skills section exists');
  for (const later of ['## Results', '## Limits', '## Run it']) assert.ok(readme.indexOf(later) > skills, `${later} comes after the skills table`);
});

test('every relative link in the README and the docs points at a file that exists', () => {
  for (const file of ['README.md', ...docs.map((d) => `docs/${d}`)]) {
    const base = dirname(join(root, file));
    for (const m of read(file).matchAll(/\]\((?!https?:|#|mailto:)([^)\s#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(join(base, m[1])), `${file} links to ${m[1]}, which does not exist`);
    }
  }
});

test('no document says the CI never ran or that the Vercel deploy was never tried', () => {
  const stale = /never run on a GitHub runner|CI job `sample` has never run|not yet tested on Vercel|not tested on Vercel itself|before the plan was written/i;
  for (const file of ['README.md', 'CLAUDE.md', ...docs.map((d) => `docs/${d}`)]) assert.doesNotMatch(read(file), stale, `${file} has a stale statement`);
});

test('docs name the CI run that the test count comes from, and the same run in every place', () => {
  const runs = new Set();
  for (const file of ['README.md', ...docs.map((d) => `docs/${d}`)]) for (const m of read(file).matchAll(/run `?(\d{11})`?/g)) runs.add(m[1]);
  assert.equal(runs.size, 1, `documents cite different CI runs: ${[...runs].join(', ')}`);
});

test('the Node version in package.json engines is one that CI runs', () => {
  const min = Number(/"node":\s*">=(\d+)/.exec(read('package.json'))?.[1]);
  assert.ok(min > 0, 'engines.node is ">=N"');
  const ci = read('.github/workflows/ci.yml');
  const versions = [...ci.matchAll(/node-version: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(versions.includes(min), `engines allows Node ${min} and CI never runs it (CI runs ${versions.join(', ')})`);
  assert.doesNotMatch(readme, /Node 22 or newer/);
});

test('CI runs the node job on Linux as well as Windows, without cancelling the other leg', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /os: \[windows-latest, ubuntu-latest\]/);
  assert.match(ci, /fail-fast: false/);
});

test('every count of gate cases in the README and the docs is the number of rows in evals/gate-cases.json', () => {
  const rows = JSON.parse(read('evals/gate-cases.json'));
  const n = rows.length;
  let seen = 0;
  for (const file of ['README.md', ...docs.map((d) => `docs/${d}`)]) {
    const text = read(file);
    for (const m of text.matchAll(/(\d+) passed of (\d+)|(\d+) gate cases, (\d+) passed|eval:gate`:? (\d+) of (\d+)/g)) {
      const nums = m.slice(1).filter(Boolean).map(Number);
      seen += 1;
      assert.ok(nums.every((x) => x === n), `${file}: "${m[0]}" but the case file has ${n} rows`);
    }
  }
  assert.ok(seen >= 4, `only ${seen} gate case counts found: the pattern in this test may have drifted from the prose`);
});

test('the per-rule counts in the rule table of how-it-works.md are the rows of each rule in the case file', () => {
  const rows = JSON.parse(read('evals/gate-cases.json'));
  const table = [...read('docs/how-it-works.md').matchAll(/^\| \d+ \| `([a-z-]+)` \|.*\| (\d+) \|$/gm)];
  assert.ok(table.length >= 11, `found ${table.length} rule rows`);
  for (const [, rule, count] of table) {
    const have = rows.filter((/** @type {{ rule: string }} */ r) => r.rule === rule).length;
    assert.equal(Number(count), have, `how-it-works.md says ${count} cases for ${rule}, the case file has ${have}`);
  }
});
