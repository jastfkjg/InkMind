import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({ entryPoints: ['src/utils/reviewPresentation.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { reviewLabel, reviewRuns, needsSeparateComparison, revisionExcerpt } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));

test('conversation cards show a late edit with compact context and intact emoji', () => {
  const beginning = '章首' + '雪'.repeat(16000) + '🌊'.repeat(24);
  const excerpt = revisionExcerpt(beginning + '🌧窗前', beginning + '🌨窗前');
  assert.deepEqual(excerpt, [
    { kind: 'same', text: '…' + '🌊'.repeat(22) }, { kind: 'remove', text: '🌧' },
    { kind: 'add', text: '🌨' }, { kind: 'same', text: '窗前' },
  ]);
  assert.deepEqual(revisionExcerpt(beginning, beginning), []);
});

test('insertions and deletions near a chapter end remain visible on the card', () => {
  const context = '第一段。\n'.repeat(500);
  assert.ok(revisionExcerpt(context, context + '盐。').some(r => r.kind === 'add' && r.text === '盐。'));
  for (const tail of ['秋'.repeat(500), '秋'.repeat(20000)]) {
    const excerpt = revisionExcerpt(context + '雪'.repeat(48) + tail, context + tail);
    assert.ok(excerpt.some(r => r.kind === 'remove' && r.text === '雪'.repeat(48)));
    assert.ok(excerpt.map(r => r.text).join('').length < 120);
  }
});

test('repeated surrounding lines must not be struck through for an insertion', () => {
  const original = ('山脚下传来清脆的铃声。\n'.repeat(40) + '是盐。\n').repeat(5);
  const excerpt = revisionExcerpt(original, original.replaceAll('是盐。', '是盐。指尖沾着细碎的白色晶粒。'));
  assert.deepEqual(excerpt.filter(r => r.kind !== 'same'), [{ kind: 'add', text: '指尖沾着细碎的白色晶粒。' }]);
});

test('inline comparisons can reconstruct either draft including repeated text and line breaks', () => {
  for (const [before, after] of [
    ['　　雨停的时候\n\n', '　　风停的时候\n\n'],
    ['是盐。', '是海盐。'], ['abc def.', 'abc test def!'],
    ['一二三四五', '一三五'], ['一三五', '一二三四五'],
    ['111\r\n', '1 11\n'], ['', '🌊'], ['🌊', ''], ['🌊a\n', '🌊🪶\n\n'],
  ]) {
    const runs = reviewRuns({ before, after });
    assert.equal(runs.filter(r => r.kind !== 'add').map(r => r.text).join(''), before);
    assert.equal(runs.filter(r => r.kind !== 'remove').map(r => r.text).join(''), after);
  }
});

test('use short descriptions for the index and separate texts for extensive rewrites', () => {
  const label = (before, after) => reviewLabel({ before, after }, key => key);
  assert.equal(label('是盐。', '是海盐。'), '盐 → 海盐');
  assert.equal(label('　　雨停的时候\n', '　　风停的时候\n'), '雨 → 风');
  assert.equal(label('雨\n', '雨\n\n'), 'review_whitespace');
  assert.equal(label('🌊', '🪶'), '🌊 → 🪶');
  assert.equal(label('rain', ''), 'review_delete');
  assert.equal(label('', 'rain'), 'review_new_paragraph');
  assert.ok(needsSeparateComparison(reviewRuns({ before: 'a'.repeat(150), after: 'b'.repeat(150) })));
  assert.ok(needsSeparateComparison(reviewRuns({ before: 'a'.repeat(2500), after: 'b' })));
});
