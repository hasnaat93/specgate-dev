// A spec file is written by the agent and read on every hook call, and Claude Code lets a call through when a hook times
// out. So nothing the agent writes into specs/ may make loadState slow: long runs of blanks must cost linear time, a long
// line is reported as malformed, and a file past the size cap counts as missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lintFeature } from '../plugin/gate/spec.mjs';
import { normaliseForHash } from '../plugin/gate/approval.mjs';
import { loadConfig, loadState } from '../plugin/gate/state.mjs';

const N = 262_000;
const SP = ' '.repeat(N);
const TB = '\t'.repeat(N);
// Every line shape the parsers test with a regex, each with a long run of blanks in the middle or at the end.
const LINES = {
  'blanks between words': `x${SP}x`,
  'tabs between words': `x${TB}x`,
  'open question': `- Q-1 [OPEN] a${SP}b`,
  'question suffix': `- Q-1 [OPEN] a${SP}x | proposed${SP}x`,
  'requirement': `- R-1 [functional]${SP}x`,
  'criterion heading': `## AC-1${SP}(covers${SP}x`,
  'given line': `- Given${SP}x`,
  'bullets and blanks': `-${SP}-${SP}x`,
  'many bars': `- Q-1 [OPEN] a ${'| '.repeat(N / 2)}x`,
};

test('lint and hashing of one very long line take milliseconds, not minutes', () => {
  for (const [name, line] of Object.entries(LINES)) {
    const spec = `# Spec\n## Requirements\n${line}\n- R-1 [functional] ok\n`;
    const acceptance = `# Acceptance\n## AC-1 (covers R-1)\n- Given a\n${line}\n- Then c\n`;
    const start = performance.now();
    const lint = lintFeature(spec, acceptance);
    normaliseForHash(spec);
    normaliseForHash(acceptance);
    const ms = performance.now() - start;
    assert.ok(ms < 1500, `${name}: ${Math.round(ms)} ms`);
    assert.ok(lint.errors.some((e) => /longer than 2000/.test(e.message)), `${name}: a long line is reported as malformed`);
  }
});

test('loadState on several features with long lines stays fast and fails closed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sg-speed-'));
  try {
    mkdirSync(path.join(root, '.specgate'));
    writeFileSync(path.join(root, '.specgate', 'config.json'), '{}');
    for (const name of ['a', 'b', 'c']) {
      mkdirSync(path.join(root, 'specs', name), { recursive: true });
      writeFileSync(path.join(root, 'specs', name, 'spec.md'), `# Spec\n## Requirements\n- R-1 [functional] ok\nx${SP}x\n`);
      writeFileSync(path.join(root, 'specs', name, 'acceptance.md'), `# Acceptance\n## AC-1 (covers R-1)\n- Given a\n- When b\n- Then c\n- Q-1 [OPEN]${SP}x\n`);
    }
    const start = performance.now();
    const state = loadState(root, loadConfig(root));
    const ms = performance.now() - start;
    assert.ok(ms < 3000, `${Math.round(ms)} ms`);
    assert.equal(state.features.length, 3);
    for (const f of state.features) assert.ok(f.lint.errors > 0, 'a long line is a lint error, so approval is refused');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a spec file past the size cap counts as missing', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sg-cap-'));
  try {
    mkdirSync(path.join(root, '.specgate'));
    writeFileSync(path.join(root, '.specgate', 'config.json'), '{}');
    mkdirSync(path.join(root, 'specs', 'big'), { recursive: true });
    const filler = '- R-1 [functional] ok\n'.repeat(30_000); // about 650 KB
    writeFileSync(path.join(root, 'specs', 'big', 'spec.md'), `# Spec\n## Requirements\n${filler}`);
    writeFileSync(path.join(root, 'specs', 'big', 'acceptance.md'), '# Acceptance\n## AC-1 (covers R-1)\n- Given a\n- When b\n- Then c\n');
    const [feature] = loadState(root, loadConfig(root)).features;
    assert.equal(feature.specHash, '');
    assert.ok(feature.lint.errors > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an indented code fence is a fence: an unclosed one is reported, a closed one hides what it holds', () => {
  const unclosed = lintFeature('# Spec\n## Requirements\n- R-1 [functional] ok\n  ```\n- Q-1 [OPEN] hidden?\n', '# A\n## AC-1 (covers R-1)\n- Given a\n- When b\n- Then c\n');
  assert.ok(unclosed.errors.some((e) => /never closed/.test(e.message)), JSON.stringify(unclosed));
  const closed = lintFeature('# Spec\n## Requirements\n- R-1 [functional] ok\n  ```\n  - Q-1 [OPEN] in a code sample\n  ```\n', '# A\n## AC-1 (covers R-1)\n- Given a\n- When b\n- Then c\n');
  assert.deepEqual(closed.openQuestions, []);
  assert.deepEqual(closed.errors, []);
});
