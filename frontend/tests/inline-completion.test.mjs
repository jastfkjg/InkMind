import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const output = await build({
  entryPoints: ['src/utils/inlineCompletion.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
});
const { inlineWindow, inlineText, inlineKey } = await import(
  `data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`
);

test('only expose a bounded caret window and never cut emoji at its edges', () => {
  const prefix = '海'.repeat(999), suffix = '山'.repeat(199);
  const before = '开篇🪶' + prefix, after = suffix + '🪶结尾';
  assert.deepEqual(inlineWindow(before + after, before.length), { prefix, suffix });
  assert.deepEqual(inlineWindow('新稿。', 2), { prefix: '新稿', suffix: '。' });
  assert.deepEqual(inlineWindow('起笔', 0), { prefix: '', suffix: '起笔' });
});

test('clean the first phrase and preserve spacing in both writing languages', () => {
  assert.equal(inlineText('\n雨停了。\n不该带入', '天亮了。', '门开了。'), '雨停了。');
  assert.equal(inlineText('rain fell.', 'At dawn', 'She'), ' rain fell. ');
  assert.equal(inlineText(' rain fell.', 'At dawn ', ' She'), 'rain fell.');
  assert.equal(inlineText(', loudly', 'Rain fell', '.'), ', loudly');
  assert.equal(inlineText('天亮了。', '天亮了。', ''), '');
  assert.equal(inlineText('门开了。', '天亮了。', '门开了。'), '');
  assert.equal(inlineText('太'.repeat(161), '', ''), '');
});

test('keyboard handling is scoped to visible or pending suggestions and respects IME', () => {
  assert.equal(inlineKey({ key: 'Tab' }, true, false), 'accept');
  assert.equal(inlineKey({ key: 'Tab' }, false, true), null);
  assert.equal(inlineKey({ key: 'Tab', shiftKey: true }, true, false), null);
  assert.equal(inlineKey({ key: 'Tab', keyCode: 229 }, true, false), null);
  assert.equal(inlineKey({ key: 'Enter', ctrlKey: true, isComposing: true }, false, false), null);
  assert.equal(inlineKey({ key: 'Enter', metaKey: true }, false, false), 'request');
  assert.equal(inlineKey({ key: 'ArrowRight', altKey: true }, true, false), 'alternate');
  assert.equal(inlineKey({ key: 'ArrowRight', altKey: true }, false, false), null);
  assert.equal(inlineKey({ key: 'Escape' }, false, false), null);
  assert.equal(inlineKey({ key: 'Escape' }, false, true), 'dismiss');
  assert.equal(inlineKey({ key: 'Escape' }, true, false), 'dismiss');
});
