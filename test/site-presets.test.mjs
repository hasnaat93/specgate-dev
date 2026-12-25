// Which preset button is marked as the loaded one. Three presets write the same source file, so the action alone
// matches all three; the marker must follow the preset that was applied and go away when anything changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, applyPreset, benchReducer, composerMatches, emptyBench, loadedPresetId, webSha256 } from '../lib/bench/logic.mjs';

/** Apply a preset the way the page does and remember it. @param {string} id @param {import('../lib/bench/logic.mjs').BenchState} [from] */
async function load(id, from = emptyBench()) {
  const bench = await applyPreset(id, from, webSha256);
  return { bench, loaded: { id, key: JSON.stringify(bench) } };
}

test('the action alone is ambiguous: three presets match one composer', async () => {
  const { bench } = await load('edit-before-approval');
  const matching = PRESETS.filter((p) => composerMatches(bench, p)).map((p) => p.id).sort();
  assert.deepEqual(matching, ['ac-without-test', 'edit-after-approval', 'edit-before-approval']);
});

test('exactly the applied preset is current, for every preset', async () => {
  for (const p of PRESETS) {
    const { bench, loaded } = await load(p.id);
    assert.equal(loadedPresetId(bench, loaded), p.id, p.id);
  }
});

test('the marker goes away when the composer or the state changes, and when nothing was loaded', async () => {
  const { bench, loaded } = await load('edit-after-approval');
  assert.equal(loadedPresetId(benchReducer(bench, { type: 'field', name: 'path', value: 'x.txt' }), loaded), null);
  assert.equal(loadedPresetId(benchReducer(bench, { type: 'field', name: 'spec', value: `${bench.spec}\nmore` }), loaded), null);
  assert.equal(loadedPresetId(bench, null), null);
});

test('a second preset replaces the first as the current one', async () => {
  const first = await load('edit-before-approval');
  const second = await load('edit-after-approval', first.bench);
  assert.equal(loadedPresetId(second.bench, second.loaded), 'edit-after-approval');
  assert.equal(loadedPresetId(second.bench, first.loaded), null);
});
