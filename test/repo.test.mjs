// Repo-level checks: CI workflow, the repo's own skill, CLAUDE.md, docs, deployment files and the privacy words rule.
// No model, no network. The YAML file is checked structurally because the repo has no YAML parser dependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
/** @param {string} rel */
const read = (rel) => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');

const pkg = JSON.parse(read('package.json'));
/** @type {string[]} */
const scripts = Object.keys(pkg.scripts);

/** Names of npm scripts called as `npm run x`, `npm test` or `npm start` in a text. @param {string} text */
function npmScriptsNamed(text) {
  const names = new Set();
  for (const m of text.matchAll(/\bnpm run ([A-Za-z0-9:_-]+)/g)) names.add(m[1]);
  if (/\bnpm (?:t|test)\b/.test(text)) names.add('test');
  return [...names];
}

// ---------------------------------------------------------------- CI workflow

const ci = read('.github/workflows/ci.yml');

/** Top-level keys under `jobs:` and the text of each job block. @param {string} text */
function jobBlocks(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  assert.ok(start >= 0, 'no top-level jobs: key');
  /** @type {Record<string, string>} */
  const jobs = {};
  /** @type {string | null} */
  let current = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && line.trim() !== '' && !line.startsWith('#')) break; // next top-level key
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) {
      current = m[1];
      jobs[current] = '';
    } else if (current) jobs[current] += `${line}\n`;
  }
  return jobs;
}

test('ci.yml: well-formed enough to trust, no tabs, one document', () => {
  assert.ok(!ci.includes('\t'), 'tab character: YAML forbids tabs for indentation');
  assert.ok(!/^---\s*$/m.test(ci), 'multiple documents');
  for (const key of ['name', 'on', 'jobs']) assert.match(ci, new RegExp(`^${key}:`, 'm'), `top-level key ${key}`);
  for (const [name, block] of Object.entries(jobBlocks(ci))) {
    assert.match(block, /^ {4}runs-on: \S+/m, `${name}: runs-on`);
    assert.match(block, /^ {4}steps:\s*$/m, `${name}: steps`);
    assert.match(block, /^ {6}- /m, `${name}: at least one step`);
  }
});

test('ci.yml has no Docker anywhere', () => {
  assert.doesNotMatch(ci, /docker/i);
  assert.doesNotMatch(ci, /container:|services:/);
});

test('ci.yml has the three jobs: node, sample and site', () => {
  assert.deepEqual(Object.keys(jobBlocks(ci)).sort(), ['node', 'sample', 'site']);
});

test('ci.yml runs on push and pull_request to main only', () => {
  const on = /^on:\n((?: {2}.*\n|\n)+)/m.exec(ci)?.[1] ?? '';
  assert.match(on, /^ {2}push:/m);
  assert.match(on, /^ {2}pull_request:/m);
  assert.equal((on.match(/branches: \[main\]/g) ?? []).length, 2, 'both triggers are limited to main');
});

test('ci.yml: the node job runs the planned checks, the audit as information only', () => {
  const node = jobBlocks(ci).node;
  for (const cmd of ['npm ci', 'npm run typecheck', 'npm test', 'npm run eval:gate', 'npm run verify:recordings']) {
    assert.ok(node.includes(`run: ${cmd}\n`), `node job runs ${cmd}`);
  }
  const audit = /- name: npm audit[^\n]*\n((?: {8,}.*\n)+)/.exec(node)?.[1] ?? '';
  assert.match(audit, /run: npm audit\n/);
  assert.match(audit, /continue-on-error: true/);
  const others = node.replace(audit, '');
  assert.doesNotMatch(others, /continue-on-error/, 'only the audit step may fail without failing the job');
});

test('ci.yml: the sample job uses JDK 21 Temurin, warms the cache online, then runs sample:test', () => {
  const sample = jobBlocks(ci).sample;
  assert.match(sample, /actions\/setup-java@v\d+/);
  assert.match(sample, /distribution: temurin/);
  assert.match(sample, /java-version: '?21'?/);
  const warm = sample.indexOf('./mvnw -q test');
  const offline = sample.lastIndexOf('npm run sample:test');
  assert.ok(warm >= 0 && offline > warm, 'the online warm-up runs before the offline sample:test');
  assert.doesNotMatch(sample, /^\s*JAVA_HOME:/m, 'JAVA_HOME is not set by hand: setup-java provides it to the parent');
  assert.match(sample, /^ {6}#.*(cold|download)/im, 'a comment explains the online step');
});

test('ci.yml: the site job builds the static export and mirrors .vercelignore', () => {
  const site = jobBlocks(ci).site;
  assert.ok(site.includes('run: npm run build\n'));
  assert.match(site, /\.vercelignore/);
  assert.match(site, /out\/index\.html/);
});

test('ci.yml: every action is pinned to a major tag, no secrets are read, npm is cached', () => {
  const uses = [...ci.matchAll(/^\s*- uses: (\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 6);
  for (const u of uses) assert.match(u, /^actions\/[a-z-]+@v\d+$/, `${u} is not pinned to a major version`);
  assert.doesNotMatch(ci, /secrets\./);
  assert.match(ci, /cache: npm/);
});

test('ci.yml: every npm script it calls exists in package.json', () => {
  const called = npmScriptsNamed(ci);
  assert.ok(called.length >= 6, `only found ${called.join(', ')}`);
  for (const name of called) assert.ok(scripts.includes(name), `ci.yml calls npm script "${name}", package.json has none`);
});

// ---------------------------------------------------------------- the repo's own skill

/** @param {string} text */
function frontmatter(text) {
  const lines = text.split('\n');
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  /** @type {Record<string, string>} */
  const meta = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    assert.ok(m, `unparseable frontmatter line: ${line}`);
    meta[m[1]] = m[2].trim();
  }
  return { meta, body: lines.slice(end + 1).join('\n') };
}

test('.claude/skills: every skill has valid frontmatter, a matching name, and stays under 120 lines', () => {
  const dir = join(root, '.claude', 'skills');
  const names = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());
  assert.ok(names.includes('add-gate-case'));
  for (const name of names) {
    const text = read(`.claude/skills/${name}/SKILL.md`);
    const fm = frontmatter(text);
    assert.ok(fm, `${name}: no frontmatter`);
    assert.deepEqual(Object.keys(fm.meta).sort(), ['description', 'name'], `${name}: frontmatter keys`);
    assert.equal(fm.meta.name, name, 'name matches the folder');
    assert.match(fm.meta.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(fm.meta.description.length >= 60 && fm.meta.description.length <= 1024, `${name}: description length`);
    assert.match(fm.meta.description, /\bUse when\b/, `${name}: description has triggers`);
    assert.ok(text.split('\n').length < 120, `${name}: ${text.split('\n').length} lines`);
    for (const h of ['Inputs', 'Outputs', 'Limits']) assert.match(fm.body, new RegExp(`^## .*${h}`, 'm'), `${name}: section ${h}`);
  }
});

test('add-gate-case names files and commands that exist', () => {
  const text = read('.claude/skills/add-gate-case/SKILL.md');
  for (const f of ['plugin/gate/rules.mjs', 'plugin/gate/gate.mjs', 'plugin/gate/presets.mjs', 'evals/gate-cases.json', 'test/gate.cases.test.mjs', 'test/hook.contract.test.mjs']) {
    assert.ok(text.includes(f) || (f.startsWith('plugin/gate/') && text.includes(f.slice('plugin/gate/'.length))), `skill mentions ${f}`);
    assert.ok(existsSync(join(root, f)), `${f} exists`);
  }
  for (const name of npmScriptsNamed(text)) assert.ok(scripts.includes(name), `skill calls npm script "${name}"`);
  // Presets it lists are the real ones.
  const presets = /PRESET_NAMES = \[([^\]]*)\]/.exec(read('plugin/gate/presets.mjs'))?.[1].match(/'([^']+)'/g)?.map((s) => s.slice(1, -1)) ?? [];
  assert.ok(presets.length >= 5);
  for (const p of presets) assert.ok(text.includes(`\`${p}\``), `skill lists preset ${p}`);
});

// ---------------------------------------------------------------- CLAUDE.md

test('CLAUDE.md exists and its npm scripts match package.json in both directions', () => {
  assert.ok(existsSync(join(root, 'CLAUDE.md')));
  const text = read('CLAUDE.md');
  assert.ok(text.split('\n').length < 80, 'CLAUDE.md stays short');
  const named = npmScriptsNamed(text);
  for (const name of named) assert.ok(scripts.includes(name), `CLAUDE.md names npm script "${name}", package.json has none`);
  for (const name of scripts) assert.ok(named.includes(name), `package.json script "${name}" is not in CLAUDE.md`);
});

test('CLAUDE.md names only folders and files that exist', () => {
  const text = read('CLAUDE.md');
  const paths = [...text.matchAll(/`((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*)`/g)].map((m) => m[1]).filter((p) => !p.startsWith('node_modules/') && !p.startsWith('public/data-fixture') && !p.includes('<'));
  assert.ok(paths.length >= 8);
  for (const p of paths) assert.ok(existsSync(join(root, p)), `CLAUDE.md names ${p}, which does not exist`);
});

// ---------------------------------------------------------------- docs

const OWNED_TEXT = ['.github/workflows/ci.yml', 'docs/rollout.md', 'docs/design.md', 'CLAUDE.md', '.claude/skills/add-gate-case/SKILL.md'];

test('docs/design.md keeps the Slice 0 section and adds the decisions and open-items sections', () => {
  const d = read('docs/design.md');
  assert.match(d, /^## Slice 0: static export/m);
  assert.match(d, /Question: can a Next 16\.5 App Router site/, 'the Slice 0 text itself is still there');
  assert.match(d, /^## Decisions and trade-offs$/m);
  assert.match(d, /^## Mistakes and open items$/m);
  for (const topic of ['Hooks, not prompts', 'pure gate', 'allow-list', 'content hash', 'Tests first', 'measured from disk', 'The recorder is Claude Code itself']) {
    assert.match(d, new RegExp(topic, 'i'), `decision about ${topic}`);
  }
  assert.match(d, /no MCP server/i);
  assert.match(d, /Messages API/);
});

test('docs/rollout.md covers the plan, the measures, the risks and the rollback', () => {
  const r = read('docs/rollout.md');
  for (const h of ['Scope', 'Week one', 'enforce', 'What is measured', 'Risks', 'Rollback']) assert.match(r, new RegExp(`^## .*${h}`, 'mi'), `heading ${h}`);
  for (const risk of ['run on the developer', 'Heuristic filters', 'Only Windows with Git Bash', 'Claude Code changes']) assert.match(r, new RegExp(risk, 'i'), `risk ${risk}`);
  assert.match(r, /no warn-only switch/i, 'says plainly that the shadow mode is not built');
});

test('owned text files carry no emoji and none of the banned words', () => {
  const banned = new RegExp(`\\b(?:seam${'less'}(?:ly)?|rob${'ust'}(?:ness)?|power${'ful'}|lever${'age'}[a-z]*)\\b`, 'i');
  for (const f of OWNED_TEXT) {
    const text = read(f);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `${f}: emoji`);
    assert.doesNotMatch(text, banned, `${f}: banned word`);
  }
});

// ---------------------------------------------------------------- deployment files

/** Folders and files .vercelignore lists. */
const vercelIgnored = read('.vercelignore')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

test('vercel.json is a Next.js project and does not override the output directory', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.equal(v.framework, 'nextjs');
  assert.equal(v.outputDirectory, undefined);
});

test('.vercelignore does not remove anything the build reads', () => {
  const needed = ['app', 'components', 'lib', 'shared', 'plugin', 'public', 'package.json', 'package-lock.json', 'tsconfig.json', 'next.config.ts'];
  for (const n of needed) assert.ok(!vercelIgnored.some((i) => i.replace(/\/$/, '') === n), `${n} is ignored but needed`);
  assert.ok(read('next.config.ts').includes("output: 'export'"));
});

/** Relative import specifiers of a source file. @param {string} text */
function relativeImports(text) {
  const out = [];
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

/** @param {string} from @param {string} spec @returns {string | null} */
function resolveImport(from, spec) {
  const base = resolve(dirname(from), spec);
  const stem = base.replace(/\.(?:js|mjs)$/, '');
  const tries = [base, `${stem}.d.ts`, `${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`, `${stem}.js`, ...['.ts', '.tsx', '.mjs', '.js', '.json'].map((e) => base + e), ...['.ts', '.tsx', '.mjs'].map((e) => join(base, `index${e}`))];
  return tries.find((p) => existsSync(p) && statSync(p).isFile()) ?? null;
}

test('the site build reads nothing that .vercelignore removes (import graph from app/)', () => {
  const ignoredAbs = vercelIgnored.map((i) => resolve(root, i.replace(/\/$/, '')));
  /** @type {(p: string) => string[]} */
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const entries = walk(join(root, 'app')).filter((f) => /\.(?:tsx?|mjs)$/.test(f));
  assert.ok(entries.length >= 5);
  const seen = new Set();
  const queue = [...entries];
  /** @type {string[]} */
  const offenders = [];
  while (queue.length) {
    const file = /** @type {string} */ (queue.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(?:tsx?|mjs|js)$/.test(file) || file.endsWith('.d.ts')) continue;
    for (const spec of relativeImports(readFileSync(file, 'utf8'))) {
      const target = resolveImport(file, spec);
      if (!target) continue;
      if (ignoredAbs.some((ig) => target === ig || target.startsWith(ig + sep))) offenders.push(`${relative(root, file)} -> ${relative(root, target)}`);
      else queue.push(target);
    }
  }
  assert.ok(seen.size > entries.length, 'the walk followed imports out of app/');
  assert.deepEqual(offenders, []);
});

// ---------------------------------------------------------------- words that must not appear

/** @returns {string[]} tracked files plus new files that are not ignored, relative, forward slashes */
function repoFiles() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `git ls-files failed: ${r.stderr}`);
  return [...new Set(r.stdout.split('\0').filter(Boolean))].filter((f) => existsSync(join(root, f)));
}


test('the words rule has teeth: the patterns match planted samples', () => {
  const re = new RegExp(`\\b${'AP'}${'R'}\\b`);
  assert.ok(re.test(`the ${'AP'}${'R'} is 12%`));
  assert.ok(!re.test('April and Aprils'));
});
