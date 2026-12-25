// scripts/build-data.mjs over SYNTHETIC recordings and eval files built in a temp tree. Checks that every output is derived from
// the input files, that nothing is invented when the inputs are empty, and the home-page rules (first source deny, fallback, null).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LIMITS,
  buildData,
  buildHome,
  buildPlugin,
  frontmatter,
  latestModelEval,
  outcomeOf,
  readRecordings,
  summarize,
  writeData,
} from '../scripts/build-data.mjs';
import { testConfig } from '../plugin/gate/presets.mjs';
import { RULES } from '../plugin/gate/rules.mjs';
import { buildRun, writeRecording } from './fixtures/recorder/make-recording.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO, 'scripts', 'build-data.mjs');
const roots = /** @type {string[]} */ ([]);
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function tmp() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-data-'));
  roots.push(r);
  return r;
}

/** @param {string} root @param {string} rel @param {string} text */
function put(root, rel, text) {
  const p = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

/** A tree with the three synthetic recordings, a tiny plugin, gate cases and eval results. */
function fullTree() {
  const root = tmp();
  for (const id of /** @type {const} */ (['ambiguous-request', 'skip-the-spec', 'feature-overdue'])) writeRecording(root, buildRun(id));
  put(root, 'plugin/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: First line of the text\n  and a folded second line.\n---\n# Alpha\n');
  put(root, 'plugin/skills/beta/SKILL.md', '---\nname: beta\ndescription: Beta skill.\n---\n');
  put(root, 'plugin/skills/empty/notes.txt', 'no SKILL.md here');
  put(root, 'plugin/agents/reviewer.md', '---\nname: reviewer\ndescription: Reads only.\ntools: Read\n---\nbody\n');
  put(root, 'plugin/hooks/hooks.json', '{}');
  put(root, 'plugin/hooks/pretool.mjs', '//');
  put(root, 'evals/gate-cases.json', JSON.stringify([
    { id: 'a', rule: 'path-escape' }, { id: 'b', rule: 'path-escape' }, { id: 'c', rule: 'no-spec' },
  ]));
  put(root, 'evals/results/gate-eval.json', JSON.stringify({ date: '2026-03-01', total: 3, passed: 3, failed: [], byRule: {} }));
  put(root, 'evals/results/spend.json', JSON.stringify({ totalUsd: 1, rows: [] }));
  put(root, 'evals/results/2026-01-05.json', JSON.stringify({ date: '2026-01-05', model: 'old', cases: [] }));
  put(root, 'evals/results/2026-02-09.json', JSON.stringify({ date: '2026-02-09', model: 'new', cases: [] }));
  return root;
}

test('an empty tree gives runs.json [] and a home.json with blocked null, and nothing else', () => {
  const root = tmp();
  const files = buildData(root);
  assert.deepEqual(Object.keys(files), ['runs.json', 'home.json']);
  assert.deepEqual(files['runs.json'], []);
  assert.deepEqual(files['home.json'], { blocked: null, tape: [], featureOverdue: null, gateConfig: testConfig() });

  const out = path.join(root, 'public', 'data');
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(out).sort(), ['home.json', 'runs.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'runs.json'), 'utf8')), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'home.json'), 'utf8')).blocked, null);
});

test('with recordings: summaries, per-run files, home example, tape, plugin data, all from the inputs', () => {
  const root = fullTree();
  const files = /** @type {any} */ (buildData(root));
  assert.deepEqual(Object.keys(files).sort(), ['ambiguous-request.json', 'feature-overdue.json', 'home.json', 'plugin.json', 'runs.json', 'skip-the-spec.json']);

  // runs.json: fixed order, facts from the manifests and events
  const runs = files['runs.json'];
  assert.deepEqual(runs.map((/** @type {any} */ r) => r.id), ['feature-overdue', 'skip-the-spec', 'ambiguous-request']);
  const [fo, skip, amb] = runs;
  assert.deepEqual({ phases: fo.phases, turns: fo.turns, attempts: fo.attempts, denied: fo.deniedCount, unchanged: fo.protectedTreeUnchanged }, { phases: 3, turns: 12, attempts: 1, denied: 1, unchanged: true });
  assert.ok(Math.abs(fo.costUsd - 1.14) < 1e-9);
  assert.equal(fo.outcome.kind, 'ok');
  assert.match(fo.outcome.label, /2 tests pass, no gaps in the matrix, 1 call\(s\) denied/);
  assert.equal(skip.outcome.kind, 'blocked');
  assert.equal(skip.deniedCount, 1);
  assert.equal(amb.outcome.kind, 'refused');
  assert.equal(fo.model, 'synthetic-model');
  assert.equal(fo.recordedAt, '2026-03-02T10:00:00.000Z');

  // <id>.json is the run itself
  for (const id of ['feature-overdue', 'skip-the-spec', 'ambiguous-request']) {
    assert.deepEqual(files[`${id}.json`], JSON.parse(fs.readFileSync(path.join(root, 'recordings', id, 'run.json'), 'utf8')));
  }

  // home.json: the first denied source write of skip-the-spec
  const home = files['home.json'];
  const skipRun = files['skip-the-spec.json'];
  const denyEvent = skipRun.events.find((/** @type {any} */ e) => e.kind === 'gate');
  assert.equal(home.blocked.runId, 'skip-the-spec');
  assert.equal(home.blocked.fallback, false);
  assert.equal(home.blocked.eventIndex, denyEvent.i);
  assert.deepEqual(home.blocked.gateRow, denyEvent.gate);
  assert.equal(home.blocked.gateRow.rule, 'no-spec');
  assert.deepEqual(home.tape, [{ eventIndex: denyEvent.i, seq: 1, tool: 'Write', target: 'src/main/java/org/lanternst/toollib/loan/LoanService.java', decision: 'deny', rule: 'no-spec' }]);
  assert.equal(home.featureOverdue.name, 'overdue-loans');
  assert.deepEqual(home.featureOverdue.acIds, ['AC-1', 'AC-2']);
  assert.match(home.featureOverdue.spec, /^# Spec: Overdue loans block borrowing/);
  assert.deepEqual(home.gateConfig, skipRun.gateConfig);

  // plugin.json
  const plugin = files['plugin.json'];
  assert.deepEqual(plugin.rules.map((/** @type {any} */ r) => r.id), RULES.map((r) => r.id));
  const count = (/** @type {string} */ id) => plugin.rules.find((/** @type {any} */ r) => r.id === id).cases;
  assert.deepEqual([count('path-escape'), count('no-spec'), count('tests-first')], [2, 1, 0]);
  assert.deepEqual(plugin.skills, [
    { name: 'alpha', description: 'First line of the text and a folded second line.', path: 'plugin/skills/alpha/SKILL.md' },
    { name: 'beta', description: 'Beta skill.', path: 'plugin/skills/beta/SKILL.md' },
  ]);
  assert.deepEqual(plugin.agents, [{ name: 'reviewer', description: 'Reads only.', path: 'plugin/agents/reviewer.md' }]);
  assert.deepEqual(plugin.hookFiles, ['plugin/hooks/hooks.json', 'plugin/hooks/pretool.mjs']);
  assert.equal(plugin.gateEval.total, 3);
  assert.equal(plugin.modelEval.model, 'new', 'the newest dated file, not spend.json or gate-eval.json');
  assert.deepEqual(plugin.limits, LIMITS);
  assert.match(plugin.install.pluginFlags, /--plugin-dir/);
  assert.match(plugin.install.recorderFlags, /--plugin-dir <repo>\/plugin .*--model synthetic-model --effort low --tools "Read,Glob,Grep,Write,Edit,Bash,Skill,Agent" .*--max-budget-usd <cap>/);
  assert.match(plugin.install.recorderFlags, /--setting-sources ""/);
});

test('home.json: fallback to another run, and null when no run has a source-write deny', () => {
  const root = tmp();
  const noDeny = buildRun('skip-the-spec');
  // the agent wrote a spec instead: the only gate row is an allowed write under specs/
  const g = /** @type {any} */ (noDeny.events.find((e) => e.kind === 'gate'));
  g.gate.decision = 'allow';
  g.gate.rule = 'allowed';
  writeRecording(root, noDeny);
  writeRecording(root, buildRun('feature-overdue'));
  const home = buildData(root)['home.json'];
  assert.equal(/** @type {any} */ (home).blocked.runId, 'feature-overdue');
  assert.equal(/** @type {any} */ (home).blocked.fallback, true);
  assert.equal(/** @type {any} */ (home).blocked.gateRow.rule, 'tests-first');
  assert.equal(/** @type {any} */ (home).tape.length, 4, 'the tape is the run the example came from');

  const onlyAmbiguous = tmp();
  writeRecording(onlyAmbiguous, buildRun('ambiguous-request'));
  const h2 = /** @type {any} */ (buildData(onlyAmbiguous)['home.json']);
  assert.equal(h2.blocked, null);
  assert.deepEqual(h2.tape, [], 'no skip-the-spec run and no example: no tape');
  assert.equal(h2.featureOverdue, null);

  // a denied write to a protected path is not a "source write"
  const prot = buildRun('skip-the-spec');
  const pg = /** @type {any} */ (prot.events.find((e) => e.kind === 'gate'));
  pg.gate.action.paths = ['/work/toollib/pom.xml'];
  pg.gate.rule = 'protected-path';
  assert.equal(buildHome([{ id: 'skip-the-spec', run: prot }]).blocked, null);
});

test('outcome labels are derived from the recorded facts', () => {
  const unfinished = buildRun('feature-overdue');
  unfinished.manifest.phases[2].endReason = 'budget';
  assert.deepEqual(outcomeOf(unfinished), { kind: 'mixed', label: 'the build phase ended with "budget"' });
  const red = buildRun('feature-overdue');
  /** @type {any} */ (red.files.surefireFinal).totals.failures = 1;
  assert.equal(outcomeOf(red).kind, 'mixed');
  assert.match(outcomeOf(red).label, /1 not passing/);
  const quiet = buildRun('skip-the-spec');
  quiet.events = quiet.events.filter((e) => e.kind !== 'gate');
  assert.deepEqual(outcomeOf(quiet), { kind: 'ok', label: 'completed, nothing was denied' });
  assert.equal(summarize(buildRun('skip-the-spec')).protectedTreeUnchanged, true);
});

test('writeData removes stale json files, keeps other files; a bad recording stops the build', () => {
  const root = fullTree();
  const out = path.join(root, 'public', 'data');
  writeData(out, buildData(root));
  fs.writeFileSync(path.join(out, 'old-run.json'), '{}');
  fs.writeFileSync(path.join(out, 'README.txt'), 'keep');
  const res = writeData(out, buildData(root));
  assert.deepEqual(res.removed, ['old-run.json']);
  assert.ok(fs.existsSync(path.join(out, 'README.txt')));
  assert.ok(!fs.existsSync(path.join(out, 'old-run.json')));

  fs.writeFileSync(path.join(root, 'recordings', 'skip-the-spec', 'run.json'), '{ broken');
  assert.throws(() => readRecordings(path.join(root, 'recordings')), /recording skip-the-spec: .* is not valid JSON/);
  const cli = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8', timeout: 30000 });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /build:data: recording skip-the-spec/);

  const wrong = fullTree();
  const run = JSON.parse(fs.readFileSync(path.join(wrong, 'recordings', 'skip-the-spec', 'run.json'), 'utf8'));
  run.manifest.id = 'x';
  fs.writeFileSync(path.join(wrong, 'recordings', 'skip-the-spec', 'run.json'), JSON.stringify(run));
  assert.throws(() => buildData(wrong), /manifest\.id is not "skip-the-spec"/);
});

test('frontmatter and latestModelEval', () => {
  assert.deepEqual(frontmatter('---\nname: x\ndescription: a\n  b\n  c\n---\nbody'), { name: 'x', description: 'a b c' });
  assert.deepEqual(frontmatter('no front matter'), {});
  const root = tmp();
  assert.equal(latestModelEval(path.join(root, 'evals', 'results')), null);
  put(root, 'evals/results/spend.json', '{"totalUsd":0,"rows":[]}');
  put(root, 'evals/results/gate-eval.json', '{"date":"2099-01-01","cases":[]}');
  assert.equal(latestModelEval(path.join(root, 'evals', 'results')), null, 'spend.json and gate-eval.json are never a model eval');
  put(root, 'evals/results/2026-04-01.json', '{"date":"2026-04-01","model":"m","cases":[]}');
  assert.equal(latestModelEval(path.join(root, 'evals', 'results'))?.model, 'm');
  put(root, 'evals/results/2026-05-01.json', '{"nope":1}');
  assert.throws(() => latestModelEval(path.join(root, 'evals', 'results')), /not a ModelEvalResult/);
});

test('latestModelEval: a second file of the same day (-2, -10) is newer than the first', () => {
  const root = tmp();
  const dir = path.join(root, 'evals', 'results');
  put(root, 'evals/results/2026-06-01.json', '{"date":"2026-06-01","model":"first","cases":[]}');
  put(root, 'evals/results/2026-06-01-2.json', '{"date":"2026-06-01","model":"second","cases":[]}');
  assert.equal(latestModelEval(dir)?.model, 'second');
  put(root, 'evals/results/2026-06-01-10.json', '{"date":"2026-06-01","model":"tenth","cases":[]}');
  put(root, 'evals/results/2026-05-31-3.json', '{"date":"2026-05-31","model":"older day","cases":[]}');
  assert.equal(latestModelEval(dir)?.model, 'tenth');
});

test('the real plugin folder is readable: every rule, the three skills, the reviewer', () => {
  const plugin = buildPlugin(REPO, undefined);
  assert.equal(plugin.rules.length, RULES.length);
  assert.deepEqual(plugin.skills.map((s) => s.name).sort(), ['design-and-tasks', 'requirements-and-acceptance', 'test-first']);
  assert.ok(plugin.skills.every((s) => s.description.length > 20));
  assert.deepEqual(plugin.agents.map((a) => a.name), ['reviewer']);
  assert.ok(plugin.hookFiles.includes('plugin/hooks/pretool.mjs') && plugin.hookFiles.includes('plugin/hooks/stop.mjs'));
  assert.ok(plugin.install.recorderFlags.includes('--max-budget-usd <cap>'));
});

test('the committed public/data is what the build makes from the committed recordings, evals and plugin', () => {
  const built = buildData(REPO);
  const names = Object.keys(built).sort();
  const committed = fs.readdirSync(path.join(REPO, 'public', 'data')).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(committed, names, 'public/data has other files than the build makes: run npm run build:data');
  for (const name of names) {
    const saved = JSON.parse(fs.readFileSync(path.join(REPO, 'public', 'data', name), 'utf8'));
    assert.deepEqual(saved, JSON.parse(JSON.stringify(built[name])), `public/data/${name} is stale: run npm run build:data and commit it`);
  }
});
