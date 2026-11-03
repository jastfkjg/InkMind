import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const result = await build({ entryPoints: ['src/utils/chapterSaveTime.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { chapterSaveTime } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

test('SQLite timestamps without an offset retain their UTC meaning', () => {
  assert.equal(chapterSaveTime('2026-11-03T08:32:08.123456'), Date.parse('2026-11-03T08:32:08.123Z'));
});

test('explicit timezone offsets are preserved', () => {
  assert.equal(chapterSaveTime('2026-11-03T16:32:08+08:00'), chapterSaveTime('2026-11-03T08:32:08Z'));
});

test('missing or invalid server timestamps do not become a recent save', () => {
  for (const value of [undefined, null, '', ' ', 'invalid']) assert.equal(chapterSaveTime(value), null);
});
