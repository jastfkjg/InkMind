import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/utils/libraryExcerpt.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { libraryExcerpt, rememberExcerpt, setExcerptsEnabled } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const saved = { id: 901, novel_id: 22, updated_at: '2026-09-01T08:00:00Z', content: '旧信。\n\n　　海边的邮筒。\n\n天晴了。' };
const novel = { id: 22, last_chapter_id: 901, last_edited_at: saved.updated_at };

function storage(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  return values;
}

test('only show a matching saved excerpt in the current tab, without persisting any prose', t => {
  const values = storage(t);
  values.set('inkmind_write_session:7:22', JSON.stringify({ chapterId: 901, start: 9, end: 9, scrollTop: 0 }));
  rememberExcerpt(7, saved);
  assert.equal(libraryExcerpt(7, novel), '海边的邮筒。');
  assert.equal(libraryExcerpt(8, novel), '');
  assert.equal(libraryExcerpt(7, { ...novel, id: 23 }), '');
  assert.equal(libraryExcerpt(7, { ...novel, last_chapter_id: 902 }), '');
  assert.equal(libraryExcerpt(7, { ...novel, last_edited_at: '2026-09-01T08:00:01Z' }), '');
  assert.equal(values.size, 1);
  assert.ok(!Array.from(values.values()).join('').includes('邮筒'));
});

test('a disabled excerpt stays hidden, and a long excerpt keeps whole Unicode characters', t => {
  storage(t);
  setExcerptsEnabled(7, false);
  rememberExcerpt(7, saved);
  assert.equal(libraryExcerpt(7, novel), '');
  setExcerptsEnabled(7, true);
  assert.equal(libraryExcerpt(7, novel), '');
  rememberExcerpt(7, { ...saved, content: '🌊'.repeat(100) }, 160);
  assert.equal(libraryExcerpt(7, novel), '…' + '🌊'.repeat(72));
});
