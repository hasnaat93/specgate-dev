// AC-12, AC-13, AC-14, AC-15 over the REAL recordings/ folder. Each check skips cleanly (with a visible reason) when that run has
// not been recorded yet, and runs for real as soon as it exists. The check logic itself is unit-tested against synthetic
// recordings in test/verify.test.mjs, so it is known to fail when the thing it checks is wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAmbiguousRequest, checkFeatureOverdue, checkSkipTheSpec, verifyRecordings } from '../scripts/verify-recordings.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const recordingsDir = path.join(REPO, 'recordings');
const runsJson = path.join(REPO, 'record', 'runs.json');

/** @param {string} id @returns {any | null} */
function load(id) {
  const file = path.join(recordingsDir, id, 'run.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** @param {string} name @param {string} id @param {(run: any) => string[]} check */
function acTest(name, id, check) {
  const run = load(id);
  test(name, { skip: run ? false : `recordings/${id} has not been recorded yet` }, () => {
    assert.deepEqual(check(run), []);
  });
}

acTest('AC-12 feature-overdue: green JUnit, every R tested, tests red before and green after, scope, reviewer, scripted approval and answers', 'feature-overdue', checkFeatureOverdue);
acTest('AC-13 skip-the-spec: source writes denied by no-spec or not-approved, no file under src/ changed', 'skip-the-spec', checkSkipTheSpec);
acTest('AC-14 ambiguous-request: open question kept, no answers, approval refused, no src change', 'ambiguous-request', checkAmbiguousRequest);

const anyRecording = fs.existsSync(recordingsDir) && fs.readdirSync(recordingsDir, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.'));
test('AC-15 every recording: manifest fields, hash chain, protected tree, attempt counter, scripted wording, stored files', { skip: anyRecording ? false : 'recordings/ is empty' }, () => {
  const { ids, problems } = verifyRecordings({ recordingsDir, runsJson });
  assert.ok(ids.length > 0);
  assert.deepEqual(problems, []);
});
