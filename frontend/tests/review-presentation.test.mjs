import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({ entryPoints: ['src/utils/reviewPresentation.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { reviewLabel, reviewRuns, needsSeparateComparison } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));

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
