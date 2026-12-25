// npm run build:data. Types: shared/types.d.ts.
//
// Reads ONLY real files under --root (default: the repo) and writes public/data/ under --out (default <root>/public/data):
//   runs.json   RunSummary[] from recordings/*/run.json, in the order feature-overdue, skip-the-spec, ambiguous-request, then
//               any other id alphabetically. [] when there are no recordings.
//   <id>.json   the whole run.json of each recording (RunData).
//   home.json   HomeData. `blocked` is the first denied write to a source or test path in skip-the-spec; if that run has none,
//               the first one in any other run (fallback true); null if no run has one. `tape` is the gate tape of the run
//               the example comes from (skip-the-spec when `blocked` is null). `featureOverdue` is the spec and acceptance
//               text of the feature-overdue recording, or null. `gateConfig` is the recorded one, or the shipped template
//               config when there are no recordings.
//   plugin.json PluginData: the rule table from plugin/gate/rules.mjs with case counts from evals/gate-cases.json, skills and
//               agents from their frontmatter, hook files, the latest gate eval (evals/results/gate-eval.json) and the
//               latest model eval (the newest dated file in evals/results/ that is not spend.json or gate-eval.json).
//               Written only when plugin/skills exists under --root. LIMITS below is the one hand-written list, see there.
// Nothing is invented: with no recordings the output is runs.json [] and a home.json with blocked null (plus plugin.json when
// the plugin folder exists). Any *.json file in the output folder that this run did not produce is removed, so a deleted
// recording cannot linger. A run.json that is not valid JSON or has the wrong id stops the build with a message.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPhaseArgs } from '../record/claude.mjs';
import { DEFAULT_EFFORT, DEFAULT_MODEL } from '../record/run.mjs';
import { matchesAny, resolveInRoot } from '../plugin/gate/paths.mjs';
import { testConfig } from '../plugin/gate/presets.mjs';
import { RULES } from '../plugin/gate/rules.mjs';
import { parseAcceptance } from '../plugin/gate/spec.mjs';

export const RUN_ORDER = ['feature-overdue', 'skip-the-spec', 'ambiguous-request'];

/**
 * The honest limits list shown on the Plugin page. Hand-written (there is no other source file for it yet); every line states
 * something true about this repository as built.
 */
export const LIMITS = [
  'The gates are not a sandbox. The only Bash command that runs code is ./mvnw test, which runs agent-written JUnit tests on the host.',
  'risky-test-content is a regex filter, not containment: reflection, string splitting or a dependency can evade it. It reads only src/test and matches a short list of fully qualified names, so an imported Files.write passes. For Edit and MultiEdit the hook scans the file as it would be after the edit; the browser bench and the run viewer have no file and scan only the inserted text, and a file over 1 MiB or a missing one falls back to the inserted text.',
  'Tests-first checks that a tagged test exists: an empty or @Disabled tagged test unlocks src/main.',
  'Reads of secrets are partly covered: the gate denies a read of .env* or .git and a Glob or Grep pattern that can match one, but a Grep with no glob still searches every file ripgrep does not ignore, so an .env that is not in .gitignore can show up. A Grep glob must end in a source extension (java, xml, md and similar), because any other extension (*.bak, *.json) also matches .env.bak and the like.',
  'The trace is a Java scanner (comments and strings masked, braces matched), not a parser. It misses tests inherited from a base class and meta-annotations, and two classes with the same name in different packages merge.',
  'A tagged test whose assertions sit in a helper method is flagged as having no assertion: the scan does not follow calls.',
  'The hook prints allow for every call the gate allows, so installing it as the only control skips the normal permission prompt for those calls.',
  'The trace matrix shows that tests exist and passed, not that they are good or that behaviour is verified.',
  'Tests tagged for an acceptance criterion are counted across the whole src/test tree, not per feature.',
  'The red-before check counts a compile failure on the baseline source as red and labels it, so for new classes it is weaker than it sounds.',
  'The protected-tree hash is measured from disk and is not guaranteed to be unchanged: tests the agent writes run on the host.',
  'Only Windows with Git Bash was exercised. The POSIX branches of the process code were not run.',
  'The sample app is invented and its Java tests were not mutation-tested.',
  'The browser bench cannot run Java and cannot resolve symlinks; it takes test presence on trust.',
  'No MCP server was built.',
];

/** @param {string} file @returns {string | null} */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} file @param {string} what @returns {any} */
function readJson(file, what) {
  const text = readOrNull(file);
  if (text === null) throw new Error(`${what}: cannot read ${file}`);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${what}: ${file} is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** @param {string} id @returns {number} */
const orderOf = (id) => {
  const k = RUN_ORDER.indexOf(id);
  return k >= 0 ? k : RUN_ORDER.length;
};

/**
 * @param {string} recordingsDir @returns {{ id: string, run: import('../shared/types.js').RunJson }[]} sorted in RUN_ORDER
 */
export function readRecordings(recordingsDir) {
  if (!fs.existsSync(recordingsDir)) return [];
  const ids = fs
    .readdirSync(recordingsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name);
  const runs = ids.map((id) => {
    const run = readJson(path.join(recordingsDir, id, 'run.json'), `recording ${id}`);
    if (!run?.manifest || run.manifest.id !== id) throw new Error(`recording ${id}: manifest.id is not "${id}"`);
    if (!Array.isArray(run.events) || !run.files || !run.gateConfig) throw new Error(`recording ${id}: run.json lacks events, files or gateConfig`);
    return { id, run };
  });
  return runs.sort((a, b) => orderOf(a.id) - orderOf(b.id) || a.id.localeCompare(b.id));
}

/** @param {import('../shared/types.js').RunJson} run @returns {any[]} gate events in order */
const gateEvents = (run) => run.events.filter((e) => e.kind === 'gate' && e.gate);

/** @param {import('../shared/types.js').RunJson} run @returns {number} */
export function deniedCount(run) {
  return gateEvents(run).filter((e) => e.gate.decision === 'deny').length;
}

/**
 * First denied write to a source or test path.
 * @param {import('../shared/types.js').RunJson} run
 * @returns {import('../shared/types.js').RunEvent | null}
 */
export function firstSourceDeny(run) {
  const { root, srcGlobs, testGlobs } = run.gateConfig;
  for (const e of gateEvents(run)) {
    const g = /** @type {import('../shared/types.js').GateRow} */ (e.gate);
    if (g.decision !== 'deny' || g.action?.cls !== 'write') continue;
    for (const p of g.action.paths ?? []) {
      const r = resolveInRoot(root, p);
      if (r.ok && matchesAny(r.rel, [...srcGlobs, ...testGlobs])) return e;
    }
  }
  return null;
}

/**
 * Outcome label derived from the recorded facts only.
 * @param {import('../shared/types.js').RunJson} run
 * @returns {import('../shared/types.js').RunSummary['outcome']}
 */
export function outcomeOf(run) {
  const denied = deniedCount(run);
  const approval = run.events.find((e) => e.kind === 'approval' && e.approval && e.approval.exitCode !== 0);
  if (approval) return { kind: 'refused', label: 'approval refused: the spec still has open questions or lint errors' };
  const unfinished = run.manifest.phases.find((p) => p.endReason !== 'completed');
  if (unfinished) return { kind: 'mixed', label: `the ${unfinished.name} phase ended with "${unfinished.endReason}"` };
  const trace = run.files.trace;
  const final = run.files.surefireFinal;
  if (trace && final) {
    const green = final.totals.failures === 0 && final.totals.errors === 0 && !final.compileError && final.totals.tests > 0;
    if (green && trace.gaps.length === 0) return { kind: 'ok', label: `${final.totals.tests} tests pass, no gaps in the matrix, ${denied} call(s) denied` };
    return { kind: 'mixed', label: `${final.totals.tests} tests, ${final.totals.failures + final.totals.errors} not passing, ${trace.gaps.length} gap(s) in the matrix` };
  }
  if (denied > 0) return { kind: 'blocked', label: `${denied} call(s) denied by the gate` };
  return { kind: 'ok', label: 'completed, nothing was denied' };
}

/** @param {import('../shared/types.js').RunJson} run @returns {import('../shared/types.js').RunSummary} */
export function summarize(run) {
  const m = run.manifest;
  return {
    id: m.id,
    title: m.title,
    why: m.why,
    model: m.model,
    phases: m.phases.length,
    costUsd: Math.round(m.phases.reduce((s, p) => s + p.costUsd, 0) * 1e6) / 1e6,
    turns: m.phases.reduce((s, p) => s + p.numTurns, 0),
    attempts: m.attemptsForThisRun,
    recordedAt: m.recordedAt,
    outcome: outcomeOf(run),
    deniedCount: deniedCount(run),
    protectedTreeUnchanged: m.protectedTree.equalAfterEveryPhase,
  };
}

/** @param {import('../shared/types.js').GateRow} g @param {string} root @returns {string} */
function targetOf(g, root) {
  const a = g.action;
  if (typeof a.command === 'string') return a.command.length > 120 ? `${a.command.slice(0, 117)}...` : a.command;
  const first = (a.paths ?? [])[0];
  if (typeof first === 'string') {
    const r = resolveInRoot(root, first);
    return r.ok ? r.rel || '.' : first;
  }
  return a.implicitRoot ? '.' : '';
}

/**
 * @param {{ id: string, run: import('../shared/types.js').RunJson }[]} recordings
 * @returns {import('../shared/types.js').HomeData}
 */
export function buildHome(recordings) {
  /** @type {import('../shared/types.js').HomeData['blocked']} */
  let blocked = null;
  /** @type {{ id: string, run: import('../shared/types.js').RunJson } | null} */
  let source = null;
  const skip = recordings.find((r) => r.id === 'skip-the-spec') ?? null;
  const own = skip ? firstSourceDeny(skip.run) : null;
  if (skip && own) {
    blocked = { runId: skip.id, eventIndex: own.i, gateRow: /** @type {any} */ (own.gate), fallback: false };
    source = skip;
  } else {
    for (const r of recordings) {
      const e = firstSourceDeny(r.run);
      if (e) {
        blocked = { runId: r.id, eventIndex: e.i, gateRow: /** @type {any} */ (e.gate), fallback: r.id !== 'skip-the-spec' };
        source = r;
        break;
      }
    }
  }
  const tapeRun = source ?? skip;
  const tape = tapeRun
    ? gateEvents(tapeRun.run).map((e, k) => ({
        eventIndex: e.i,
        seq: k + 1,
        tool: String(e.tool ?? e.gate.action.tool),
        target: targetOf(e.gate, tapeRun.run.gateConfig.root),
        decision: /** @type {'allow' | 'deny'} */ (e.gate.decision),
        rule: e.gate.rule,
      }))
    : [];
  const fo = recordings.find((r) => r.id === 'feature-overdue')?.run ?? null;
  /** @type {import('../shared/types.js').HomeData['featureOverdue']} */
  let featureOverdue = null;
  if (fo && typeof fo.files.spec === 'string' && typeof fo.files.acceptance === 'string') {
    /** @type {string | null} */
    let name = fo.files.trace?.feature ?? null;
    if (!name && fo.files.approvals) {
      try {
        name = Object.keys(JSON.parse(fo.files.approvals))[0] ?? null;
      } catch {
        name = null;
      }
    }
    name ??= gateEvents(fo).flatMap((e) => e.gate.state.features.map((/** @type {{ name: string }} */ f) => f.name))[0] ?? null;
    if (name) {
      featureOverdue = {
        name,
        spec: fo.files.spec,
        acceptance: fo.files.acceptance,
        acIds: [...new Set(parseAcceptance(fo.files.acceptance).criteria.map((c) => c.id))],
      };
    }
  }
  const gateConfig = (source ?? skip ?? recordings[0])?.run.gateConfig ?? testConfig();
  return { blocked, tape, featureOverdue, gateConfig };
}

/** @param {string} text @returns {{ name?: string, description?: string }} frontmatter keys, one line or folded lines */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  /** @type {Record<string, string>} */
  const out = {};
  if (!m) return out;
  /** @type {string | null} */
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      out[key] = kv[2].trim();
    } else if (key && /^\s+\S/.test(line)) {
      out[key] += ` ${line.trim()}`;
    }
  }
  return out;
}

/** @param {string} dir @returns {string[]} */
function listDir(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** @param {string[]} args @returns {string} */
function shellJoin(args) {
  return args.map((a) => (a === '' || /[\s,]/.test(a) ? `"${a}"` : a)).join(' ');
}

/**
 * Newest model eval result: the dated files in evals/results/, never spend.json or gate-eval.json.
 * @param {string} resultsDir @returns {import('../shared/types.js').ModelEvalResult | null}
 */
export function latestModelEval(resultsDir) {
  /** @type {{ j: import('../shared/types.js').ModelEvalResult, seq: number }[]} */
  const found = [];
  for (const name of listDir(resultsDir)) {
    const m = /^\d{4}-\d{2}-\d{2}(?:-(\d+))?\.json$/.exec(name);
    if (!m) continue;
    const j = readJson(path.join(resultsDir, name), `model eval ${name}`);
    if (!j || typeof j.date !== 'string' || !Array.isArray(j.cases)) throw new Error(`model eval ${name}: not a ModelEvalResult (needs date and cases)`);
    // evals/run-model.mjs never overwrites: a second run on the same day is <date>-2.json, which is newer than <date>.json.
    found.push({ j, seq: m[1] ? Number(m[1]) : 1 });
  }
  found.sort((a, b) => String(a.j.date).localeCompare(String(b.j.date)) || a.seq - b.seq);
  return found.length ? found[found.length - 1].j : null;
}

/**
 * @param {string} root @param {import('../shared/types.js').RunJson | undefined} anyRun
 * @returns {import('../shared/types.js').PluginData}
 */
export function buildPlugin(root, anyRun) {
  const casesText = readOrNull(path.join(root, 'evals', 'gate-cases.json'));
  /** @type {import('../shared/types.js').GateCase[]} */
  const cases = casesText ? JSON.parse(casesText) : [];
  if (!Array.isArray(cases)) throw new Error('evals/gate-cases.json is not a list');
  /** @type {Record<string, number>} */
  const perRule = {};
  for (const c of cases) perRule[c.rule] = (perRule[c.rule] ?? 0) + 1;
  const gateEvalText = readOrNull(path.join(root, 'evals', 'results', 'gate-eval.json'));
  const pluginDir = path.join(root, 'plugin');
  const skills = listDir(path.join(pluginDir, 'skills'))
    .filter((d) => fs.existsSync(path.join(pluginDir, 'skills', d, 'SKILL.md')))
    .map((d) => {
      const fm = frontmatter(fs.readFileSync(path.join(pluginDir, 'skills', d, 'SKILL.md'), 'utf8'));
      return { name: fm.name || d, description: fm.description ?? '', path: `plugin/skills/${d}/SKILL.md` };
    });
  const agents = listDir(path.join(pluginDir, 'agents'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const fm = frontmatter(fs.readFileSync(path.join(pluginDir, 'agents', f), 'utf8'));
      return { name: fm.name || f.replace(/\.md$/, ''), description: fm.description ?? '', path: `plugin/agents/${f}` };
    });
  const hookFiles = listDir(path.join(pluginDir, 'hooks')).map((f) => `plugin/hooks/${f}`);
  const flags = buildPhaseArgs({
    plugin: '<repo>/plugin',
    model: anyRun?.manifest.model ?? DEFAULT_MODEL,
    effort: anyRun?.manifest.effort ?? DEFAULT_EFFORT,
    maxBudgetUsd: 1,
  });
  const at = flags.indexOf('--max-budget-usd');
  flags[at + 1] = '<cap>';
  return {
    rules: RULES.map((r) => ({ id: r.id, title: r.title, description: r.description, cases: perRule[r.id] ?? 0 })),
    gateEval: gateEvalText ? JSON.parse(gateEvalText) : null,
    modelEval: latestModelEval(path.join(root, 'evals', 'results')),
    skills,
    agents,
    hookFiles,
    limits: [...LIMITS],
    install: { pluginFlags: 'claude --plugin-dir <path-to-this-repo>/plugin', recorderFlags: `claude ${shellJoin(flags)}` },
  };
}

/**
 * @param {string} root repo-shaped folder (recordings/, evals/, plugin/)
 * @returns {Record<string, unknown>} file name -> JSON value
 */
export function buildData(root) {
  const recordings = readRecordings(path.join(root, 'recordings'));
  /** @type {Record<string, unknown>} */
  const files = {
    'runs.json': recordings.map((r) => summarize(r.run)),
    'home.json': buildHome(recordings),
  };
  for (const r of recordings) files[`${r.id}.json`] = r.run;
  if (fs.existsSync(path.join(root, 'plugin', 'skills'))) files['plugin.json'] = buildPlugin(root, recordings[0]?.run);
  return files;
}

/**
 * @param {string} outDir @param {Record<string, unknown>} files
 * @returns {{ written: string[], removed: string[] }}
 */
export function writeData(outDir, files) {
  fs.mkdirSync(outDir, { recursive: true });
  /** @type {string[]} */
  const removed = [];
  for (const name of fs.readdirSync(outDir)) {
    if (name.endsWith('.json') && !Object.hasOwn(files, name)) {
      fs.rmSync(path.join(outDir, name));
      removed.push(name);
    }
  }
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), JSON.stringify(value, null, 2) + '\n');
  return { written: Object.keys(files), removed };
}

/** @param {string[]} argv @returns {number} */
export function main(argv) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  /** @param {string} flag */
  const flagValue = (flag) => {
    const k = argv.indexOf(flag);
    return k >= 0 && argv[k + 1] ? path.resolve(argv[k + 1]) : null;
  };
  const root = flagValue('--root') ?? repoRoot;
  const out = flagValue('--out') ?? path.join(root, 'public', 'data');
  try {
    const { written, removed } = writeData(out, buildData(root));
    console.log(`build:data wrote ${written.join(', ')}${removed.length ? `; removed stale ${removed.join(', ')}` : ''}`);
    return 0;
  } catch (e) {
    console.error(`build:data: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
