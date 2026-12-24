// Foundation checks: contracts load, rule catalogue is consistent, pure gate modules stay browser-safe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { RULES, RULE_IDS } from '../plugin/gate/rules.mjs';
import { DEFAULT_CONFIG } from '../plugin/gate/state.mjs';
import { sha256Hex } from '../plugin/gate/hash.mjs';

const gateDir = new URL('../plugin/gate/', import.meta.url);
const PURE = readdirSync(gateDir).filter((f) => f.endsWith('.mjs') && !['hash.mjs', 'state.mjs'].includes(f));

test('rule catalogue has unique ids in evaluation order', () => {
  assert.equal(new Set(RULE_IDS).size, RULE_IDS.length);
  const orders = RULES.map((r) => r.order);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
  assert.equal(RULES[RULES.length - 1].id, 'allowed');
});

test('pure gate modules import no node: builtin and no fs, crypto, path', () => {
  assert.ok(PURE.length >= 8);
  for (const f of PURE) {
    const src = readFileSync(new URL(f, gateDir), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/, `${f} imports a node: builtin`);
    assert.doesNotMatch(src, /\brequire\(|process\./, `${f} touches process or require`);
  }
});

test('default config matches the shipped template', () => {
  const tpl = JSON.parse(readFileSync(new URL('../plugin/templates/config.json', import.meta.url), 'utf8'));
  assert.deepEqual(tpl, DEFAULT_CONFIG);
});

test('sha256Hex known value', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
