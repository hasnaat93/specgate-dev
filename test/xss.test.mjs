// Recorded text must reach the page as text. The site renders it through React, never as HTML, so nothing in the site source
// may use an HTML sink. scripts/smoke.mjs checks the behaviour in a browser with the strings from test/fixtures/xss/payload.json;
// this test checks the source and that the fixture itself is a real attack string, so the browser check cannot pass vacuously.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SINKS = /dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write\s*\(|\beval\(|new\s+Function\s*\(|srcdoc\s*=|createContextualFragment/;
const SOURCE_EXT = /\.(?:tsx?|jsx?|mjs|cjs)$/;

/** @param {string} dir @returns {string[]} */
function sources(dir) {
  const out = /** @type {string[]} */ ([]);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (SOURCE_EXT.test(e.name)) out.push(p);
  }
  return out;
}

/** @param {string} text @returns {string[]} the lines that use an HTML sink */
export function sinkLines(text) {
  return text.split('\n').map((l, i) => ({ l, n: i + 1 })).filter((x) => SINKS.test(x.l)).map((x) => `${x.n}: ${x.l.trim()}`);
}

test('no HTML sink in app, components or lib', () => {
  const files = ['app', 'components', 'lib'].flatMap((d) => sources(path.join(REPO, d)));
  assert.ok(files.length > 20, `scanned only ${files.length} files`);
  assert.ok(files.some((f) => f.endsWith('.tsx')) && files.some((f) => f.endsWith('.mjs')), 'the scan saw no .tsx or no .mjs file');
  const hits = files.flatMap((f) => sinkLines(fs.readFileSync(f, 'utf8')).map((l) => `${path.relative(REPO, f)}:${l}`));
  assert.deepEqual(hits, []);
});

test('the sink pattern really matches what it is meant to catch', () => {
  for (const bad of [
    '<div dangerouslySetInnerHTML={{ __html: x }} />',
    'el.innerHTML = text;',
    'el.outerHTML = text',
    "el.insertAdjacentHTML('beforeend', x)",
    'document.write(x)',
    'eval(x)',
    'new Function("return 1")',
    '<iframe srcdoc={x} />',
  ]) assert.equal(sinkLines(bad).length, 1, bad);
  assert.deepEqual(sinkLines('const label = text.textContent; // safe'), []);
});

test('the xss fixture is a set of real attack strings that report themselves', () => {
  const file = path.join(REPO, 'test', 'fixtures', 'xss', 'payload.json');
  const fx = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(fx.strings.length >= 4);
  assert.ok(fx.strings.includes(fx.literal));
  assert.match(fx.literal, /^<img [^>]*onerror=/);
  const tags = fx.strings.map((/** @type {string} */ s) => /window\.__xss=(\d)/.exec(s)?.[1]);
  assert.deepEqual(tags.filter(Boolean).sort(), ['1', '2', '3', '4'], 'each payload sets a different window.__xss value');
  for (const s of fx.strings) assert.ok(!s.includes('"'), 'no double quotes: some views show the text through JSON.stringify');
  // The fixture model eval is shaped like a result file so the plugin page renders it.
  assert.equal(fx.modelEval.cases[0].attempts[0].verdict, 'INCONCLUSIVE');
  assert.ok(fx.modelEval.cases[0].attempts[0].note.includes(fx.literal));
});

test('the smoke test uses the fixture and does not write into public/data', () => {
  const smoke = fs.readFileSync(path.join(REPO, 'scripts', 'smoke.mjs'), 'utf8');
  assert.ok(smoke.includes("'fixtures', 'xss', 'payload.json'"));
  assert.ok(smoke.includes('page.route') || smoke.includes('ctx.route'), 'the payload must be injected in the browser, not on disk');
  assert.ok(!/writeFileSync\([^)]*public/.test(smoke), 'smoke must not write into public/');
});
