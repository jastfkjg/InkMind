import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
async function load(path) {
  const output = await build({ entryPoints: [path], bundle: true, write: false, format: 'esm', platform: 'node' });
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`);
}
const { captureAnchor, locateAnchor } = await load('src/utils/annotationAnchor.ts');
const { buildExportPlainText, buildExportMarkdown } = await load('src/utils/exportNovel.ts');
const { parseManuscript, mergePrevious, splitChapter, decodeManuscript } = await load('src/utils/importManuscript.ts');
const { parseChapterRange } = await load('src/utils/exportNovel.ts');
test('Markdown import preserves book, volumes, prefaces, code fences and nested prose', () => {
  const source = '# 《来信》\r\n\r\n序里的信。\r\n## 第一卷 岛\n### 第一章 雾\n第一段。\n#### 注记\n正文\n```md\n## 第二卷 伪标题\n```\n## 第二卷 山\n### 第二章 雪\n一枚🪶。';
  const book = parseManuscript(source, 'draft.md');
  assert.equal(book.title, '来信'); assert.equal(book.chapters.length, 3);
  assert.equal(book.chapters[0].content, '序里的信。');
  assert.equal(book.chapters[1].volume, '第一卷 岛');
  assert.match(book.chapters[1].content, /#### 注记[\s\S]+## 第二卷 伪标题/);
  assert.equal(book.chapters[2].content, '一枚🪶。');
});
test('TXT with and without headings, and correction of misplaced boundaries', () => {
  const plain = parseManuscript('第一行。\n\n　　第二行。','无题.txt');
  assert.equal(plain.chapters.length, 1); assert.equal(plain.chapters[0].content, '第一行。\n\n　　第二行。');
  const book = parseManuscript('第一卷 山\n第一章 信\n正文一。\n第2章 误分\n正文二。','来信.txt');
  assert.equal(book.chapters.length, 2);
  const merged = mergePrevious(book.chapters, 1);
  assert.equal(merged[0].content, '正文一。\n\n第2章 误分\n\n正文二。');
  const restored = splitChapter(merged, 0, merged[0].content.indexOf('正文二'));
  assert.equal(restored[1].volume, '第一卷 山'); assert.equal(restored[1].content, '正文二。');
  assert.equal(splitChapter(merged, 0, 0), merged);
  assert.equal(decodeManuscript(Uint8Array.from([0xff,0xfe,0x4e,0x00]).buffer), 'N');
});
test('range selection accepts Chinese punctuation and rejects invalid or reversed ranges', () => {
  assert.deepEqual(parseChapterRange('１–３，3、5', 5), [1,2,3,5]);
  for (const input of ['0','3-2','1-6','','1,,2']) assert.equal(parseChapterRange(input,5), null);
});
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
