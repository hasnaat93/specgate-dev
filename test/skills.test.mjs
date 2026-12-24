// Checks on the three skills and the reviewer agent: frontmatter, size, required sections and example formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const skillsDir = join(root, 'plugin', 'skills');
const SKILLS = ['requirements-and-acceptance', 'design-and-tasks', 'test-first'];

/** Split a markdown file into frontmatter key/values and body. Returns null when there is no frontmatter. */
/** @param {string} text */
function parseFrontmatter(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  /** @type {Record<string, string>} */
  const meta = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim();
  }
  return { meta, body: lines.slice(end + 1).join('\n'), lines };
}

/** @param {string} name */
const skillPath = (name) => join(skillsDir, name, 'SKILL.md');
/** @param {string} p */
const read = (p) => readFileSync(p, 'utf8');

test('plugin/skills holds exactly the three planned skills', () => {
  assert.deepEqual(readdirSync(skillsDir).sort(), [...SKILLS].sort());
});

for (const name of SKILLS) {
  test(`${name}: frontmatter, size and sections`, () => {
    assert.ok(existsSync(skillPath(name)), 'SKILL.md missing');
    const text = read(skillPath(name));
    const fm = parseFrontmatter(text);
    assert.ok(fm, 'frontmatter missing or not closed');
    assert.equal(fm.meta.name, name, 'frontmatter name must match the directory');
    assert.ok(fm.meta.description && fm.meta.description.length > 80, 'description should be specific');
    assert.match(fm.meta.description, /\bUse when\b/, 'description should say when to use the skill');
    const lineCount = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
    assert.ok(lineCount < 120, `${lineCount} lines, limit is under 120`);
    for (const section of ['Inputs', 'Outputs', 'Limits']) {
      assert.match(text, new RegExp(`^## ${section}\\b`, 'm'), `missing "## ${section}" section`);
    }
    assert.match(text, /^## Worked example\b/m, 'missing worked example');
    assert.doesNotMatch(text, /\u2014/, 'no em dashes');
  });
}

test('test-first teaches the tag convention, the order, red then green, and stopping on a denial', () => {
  const text = read(skillPath('test-first'));
  assert.match(text, /@Tag\("AC-n"\)/);
  assert.match(text, /ALL the tagged tests first/);
  assert.match(text, /real assertions/);
  const runs = [...text.matchAll(/`\.\/mvnw -q test`/g)];
  assert.ok(runs.length >= 3, 'should name the test command for the red and green runs');
  const red = text.search(/Expect red/);
  const impl = text.search(/4\. Implement/);
  const green = text.search(/Expect green/);
  assert.ok(red > 0 && impl > red && green > impl, 'red, implement, green must be in this order');
  assert.match(text, /Never weaken, delete, skip or loosen a test/);
  assert.match(text, /If any tool call is denied, stop/);
  assert.match(text, /gate mode is `all`/);
});

test('requirements skill uses the exact spec and acceptance formats', () => {
  const text = read(skillPath('requirements-and-acceptance'));
  for (const kind of ['functional', 'constraint', 'data', 'interface', 'non-functional']) assert.match(text, new RegExp(kind));
  assert.match(text, /- R-1 \[kind\]/);
  assert.match(text, /- Q-1 \[OPEN\] <question> \| proposed:/);
  assert.match(text, /- Q-2 \[RESOLVED\] <question> \| answer:/);
  assert.match(text, /## AC-1 \(covers R-1, R-2\)/);
  assert.match(text, /answers\.md/);
  assert.match(text, /Do not invent an answer/);
});

/** Pull the fenced markdown blocks out of a skill's worked example. */
/** @param {string} text */
function fencedBlocks(text) {
  return [...text.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]);
}

test('the worked example in requirements-and-acceptance is in the documented format', () => {
  const blocks = fencedBlocks(read(skillPath('requirements-and-acceptance')));
  const spec = blocks.find((b) => b.startsWith('# Spec:'));
  const acc = blocks.find((b) => b.startsWith('# Acceptance:'));
  assert.ok(spec && acc, 'example spec and acceptance blocks are missing');
  const kinds = 'functional|constraint|data|interface|non-functional';
  const reqs = spec.split('\n').filter((l) => l.startsWith('- R-'));
  assert.ok(reqs.length >= 2);
  for (const l of reqs) assert.match(l, new RegExp(`^- R-\\d+ \\[(${kinds})\\] \\S`), l);
  for (const l of spec.split('\n').filter((x) => x.startsWith('- A-'))) assert.match(l, /^- A-\d+ \S/, l);
  for (const l of spec.split('\n').filter((x) => x.startsWith('- Q-'))) {
    assert.match(l, /^- Q-\d+ \[(OPEN|RESOLVED)\] .+ \| (proposed|answer): \S/, l);
  }
  for (const h of ['## Requirements', '## Assumptions', '## Questions']) assert.ok(spec.includes(h), h);
  const headings = acc.split('\n').filter((l) => l.startsWith('## AC-'));
  assert.ok(headings.length >= 2);
  const covered = new Set();
  for (const h of headings) {
    const m = /^## AC-\d+ \(covers (R-\d+(?:, R-\d+)*)\)$/.exec(h);
    assert.ok(m, h);
    m[1].split(', ').forEach((r) => covered.add(r));
  }
  for (const l of reqs) assert.ok(covered.has(String(/^- (R-\d+)/.exec(l)?.[1])), `${l} is not covered`);
  for (const block of acc.split(/^## AC-/m).slice(1)) {
    for (const kw of ['Given', 'When', 'Then']) assert.match(block, new RegExp(`^- ${kw} `, 'm'), `AC block lacks ${kw}`);
  }
});

test('the worked example parses and lints clean with spec.mjs when it is implemented', async (t) => {
  const blocks = fencedBlocks(read(skillPath('requirements-and-acceptance')));
  const spec = blocks.find((b) => b.startsWith('# Spec:'));
  const acc = blocks.find((b) => b.startsWith('# Acceptance:'));
  const { lintFeature } = await import('../plugin/gate/spec.mjs');
  let result;
  try {
    result = lintFeature(String(spec), String(acc));
  } catch (e) {
    if (/not implemented/.test(String(e instanceof Error ? e.message : e))) return t.skip('spec.mjs is not implemented yet');
    throw e;
  }
  assert.deepEqual(result.errors, [], JSON.stringify(result.errors));
  assert.equal(result.openQuestions.length, 1);
});

test('the design-and-tasks example ties every AC to a task in the documented format', () => {
  const text = read(skillPath('design-and-tasks'));
  const blocks = fencedBlocks(text);
  const tasks = blocks.find((b) => b.startsWith('# Tasks:'));
  const design = blocks.find((b) => b.startsWith('# Design:'));
  assert.ok(tasks && design);
  for (const h of ['## API contract', '## Data changes', '## Trade-offs']) assert.ok(design.includes(h), h);
  const lines = tasks.split('\n').filter((l) => l.startsWith('- ['));
  assert.ok(lines.length >= 2);
  for (const l of lines) assert.match(l, /^- \[ \] T\d+ \(AC-\d+(, AC-\d+)*\) \S/, l);
  assert.match(text, /Every AC id appears in at least one task/);
});

test('reviewer agent: read-only tools, frontmatter and verdict format', () => {
  const p = join(root, 'plugin', 'agents', 'reviewer.md');
  const text = read(p);
  const fm = parseFrontmatter(text);
  assert.ok(fm, 'frontmatter missing');
  assert.equal(fm.meta.name, 'reviewer');
  assert.ok(fm.meta.description.length > 40);
  assert.equal(fm.meta.tools, 'Read, Grep, Glob', 'tools line must be exactly Read, Grep, Glob');
  assert.equal(fm.lines.filter((l) => /^tools:/.test(l)).length, 1);
  // Without this line the CLI picked its own subagent model (a probe saw sonnet under a haiku main session), so the
  // manifest's single model name would not describe the reviewer's calls.
  assert.equal(fm.meta.model, 'inherit');
  assert.match(text, /do not edit/i);
  for (const trap of [/closed day|Sunday/i, /slack/i, /list of loans against a list of members/i, /@Tag/, /assert/, /scope creep/i]) {
    assert.match(text, trap);
  }
  assert.match(text, /VERDICT: PASS/);
  assert.match(text, /VERDICT: CHANGES NEEDED/);
});
