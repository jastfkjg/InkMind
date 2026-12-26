import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/utils/contextChoices.ts'], bundle: true, write: false, format: 'esm',
});
const { contextKey, readContextRules, updateContextRule, contextSelection, emptyRules } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const items = [
  { rule_key: 'character:1', key: 'character:1:v2', selected: true, pinned: true },
  { rule_key: 'memo:5', key: 'memo:5:v1', selected: false },
  { rule_key: 'memory:8', key: 'memory:8:v3', selected: true },
];

test('pin and exclude are mutually exclusive and cannot add unavailable references', () => {
  const excluded = updateContextRule(emptyRules, 'character:1', 'exclude');
  const pinned = updateContextRule(excluded, 'memo:5', 'pin');
  const rules = updateContextRule(pinned, 'hidden:7', 'pin');
  assert.deepEqual(contextSelection(items, rules, null), items.slice(1));
  assert.deepEqual(contextSelection(items, rules, ['character:1', 'hidden:7']), [items[1]]);
  assert.deepEqual(contextSelection(items.slice(2), rules, null), [items[2]]);
  const repin = updateContextRule(rules, 'character:1', 'pin');
  assert.deepEqual(repin.excluded, []);
  assert.deepEqual(contextSelection(items, updateContextRule(repin, 'memo:5', 'exclude'), []), [items[0]]);
  assert.deepEqual(contextSelection(items, emptyRules, []), []);
  assert.deepEqual(contextSelection(items, emptyRules, null), [items[0], items[2]]);
});

test('chapter preferences are isolated and invalid storage fails closed', () => {
  const rules = { pinned: ['memo:5'], excluded: ['character:1'] };
  const storage = { getItem: key => key === contextKey(1, 2, 3) ? JSON.stringify(rules) : null };
  assert.deepEqual(readContextRules(storage, contextKey(1, 2, 3)), rules);
  for (const args of [[2, 2, 3], [1, 3, 3], [1, 2, 4]]) {
    assert.deepEqual(readContextRules(storage, contextKey(...args)), emptyRules);
  }
  for (const raw of ['{', '{}', '{"pinned":[],"excluded":[false]}']) {
    assert.throws(() => readContextRules({ getItem: () => raw }, 'key'));
  }
});
