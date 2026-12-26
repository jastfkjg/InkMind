import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/components/write/studioSelection.ts'], bundle: true, write: false, format: 'esm',
});
const { studioSelection } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('opening a conversation preserves the chosen occurrence, including emoji and indents', () => {
  const raw = '  🌊海\r\n海\r\n海';
  const displayed = '🌊海\n　　海\n　　海';
  const position = displayed.lastIndexOf('海');
  assert.deepEqual(studioSelection(displayed, { start: position, end: position + 1 }, raw), {
    selection: '海', selectionStart: raw.lastIndexOf('海'),
  });
  assert.deepEqual(studioSelection(displayed, { start: 0, end: displayed.length }, raw), {
    selection: '🌊海\r\n海\r\n海', selectionStart: 2,
  });
});

test('edits flushed before sending use the edited text and skip blank selections', () => {
  const body = '新增\n　　同一个人。';
  assert.deepEqual(studioSelection(body, { start: 5, end: 7 }, '旧段落'), {
    selection: '同一', selectionStart: 5,
  });
  assert.deepEqual(studioSelection(body, { start: 3, end: 5 }, ''), { selection: '' });
  assert.deepEqual(studioSelection(body, null, body), { selection: '' });
});
