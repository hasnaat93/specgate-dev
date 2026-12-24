// Seam between the data builder and the site: what scripts/build-data.mjs writes from recordings must be readable by the
// viewer modules (lib/viewer) and by the home page logic (lib/bench) without a fixture in between. The recordings here are the
// synthetic ones of test/fixtures/recorder; the real ones are checked by test/recordings.test.mjs when they exist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildData } from '../scripts/build-data.mjs';
import { buildRun, writeRecording } from './fixtures/recorder/make-recording.mjs';
import { recheckRun } from '../lib/viewer/recheck.mjs';
import { buildStages, STAGE_IDS, flattenAttempts, runTotals } from '../lib/viewer/model.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-site-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const IDS = /** @type {const} */ (['feature-overdue', 'skip-the-spec', 'ambiguous-request']);
for (const id of IDS) writeRecording(root, buildRun(id));
const files = /** @type {Record<string, any>} */ (buildData(root));

test('every run file the builder writes is re-checked by the viewer with 0 differences and has all stages', () => {
  for (const id of IDS) {
    const run = files[`${id}.json`];
    const re = recheckRun(run);
    assert.equal(re.differs, 0, `${id}: ${JSON.stringify(re.rows.filter((r) => r.differs))}`);
    assert.ok(re.total > 0 || id === 'ambiguous-request', `${id}: gate rows`);
    const stages = buildStages(run);
    assert.deepEqual(stages.map((s) => s.id), STAGE_IDS);
    assert.ok(runTotals(run), id);
  }
});

test('home.json: the tape points at real gate events ', () => {
  const home = files['home.json'];
  assert.ok(home.blocked, 'the synthetic skip-the-spec run has a source-write deny');
  const run = files[`${home.blocked.runId}.json`];
  const byIndex = new Map(run.events.map((/** @type {any} */ e) => [e.i, e]));
  for (const t of home.tape) {
    const e = /** @type {any} */ (byIndex.get(t.eventIndex));
    assert.equal(e?.kind, 'gate', `tape entry ${t.seq} points at a gate event`);
    assert.equal(e.gate.rule, t.rule);
  }
  assert.ok(home.tape.some((/** @type {any} */ t) => t.eventIndex === home.blocked.eventIndex), 'the denied line is on the tape');
  assert.doesNotMatch(home.tape[0].target, /^[A-Za-z]:|\\|^\/work/, 'targets are relative display strings');
});

test('plugin.json: the model eval table reads the shape the viewer model expects, or is null', () => {
  const plugin = files['plugin.json'];
  if (!plugin) return;
  if (plugin.modelEval) assert.ok(Array.isArray(flattenAttempts(plugin.modelEval)));
  assert.ok(Array.isArray(plugin.rules) && plugin.rules.length > 0);
});
