import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
async function load(path) {
  const output = await build({ entryPoints: [path], bundle: true, write: false, format: 'esm', platform: 'node' });
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`);
}
const { captureAnchor, locateAnchor } = await load('src/utils/annotationAnchor.ts');
const { buildExportPlainText, buildExportMarkdown } = await load('src/utils/exportNovel.ts');
test('a partial export keeps the original number of an untitled chapter', () => {
  const chapter = { id: 21, title: ' ', content: 'The letter.' };
  const options = { language: 'en', chapterNumbers: new Map([[21, 9]]) };
  for (const render of [buildExportPlainText, buildExportMarkdown]) {
    assert.match(render({ title: 'The city' }, [chapter], options), /Chapter 9/);
  }
});
test('anchors survive shifted text and distinguish repeated dialogue or report ambiguity', () => {
  const text = '夜里。🪶别走。\n\n天亮。🪶别走。';
  const start = text.lastIndexOf('🪶别走');
  const note = captureAnchor(text, start, start + '🪶别走'.length);
  assert.equal(locateAnchor('昨天。' + text, note), start + 3);
  assert.equal(locateAnchor('已经删去原句。', note), null);
  assert.equal(locateAnchor('🪶别走……🪶别走', { ...note, prefix: '', suffix: '' }), null);
});
test('reader and author exports contain exactly the requested material', () => {
  const work = { title: 'The letter', background: 'Private ending' };
  const rows = [{ title: 'Arrival', content: 'Manuscript text', summary: 'Secret outline' }];
  for (const render of [buildExportPlainText, buildExportMarkdown]) {
    for (const includeBackground of [true, false]) {
      const out = render(work, rows, { includeBackground, language: 'en' });
      assert.equal(out.includes('Private ending'), includeBackground);
      assert.ok(out.includes('Arrival') && out.includes('Manuscript text'));
      assert.ok(!out.includes('Secret outline'));
    }
    assert.ok(!render(work, rows).includes('Private ending'));
  }
});
