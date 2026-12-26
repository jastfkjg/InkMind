import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

globalThis.window = {};
globalThis.localStorage = { getItem: () => null };
const result = await build({
  entryPoints: ['src/api/client.ts'], bundle: true, write: false,
  format: 'esm', platform: 'browser', define: { 'import.meta.env': '{}' },
});
const client = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const requests = [];
globalThis.fetch = async (url, options) => {
  requests.push({ url, body: JSON.parse(options.body) });
  const isSse = url.includes('generate-sse') || url.includes('/agent/chat');
  return new Response(isSse ? 'event: done\ndata: {}\n\n' : '{"chapters":[],"preview":{},"text":"内容"}\n');
};
client.api.defaults.adapter = async (config) => {
  requests.push({ url: config.url, body: JSON.parse(config.data) });
  return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
};

test('chapter length reaches all generation transports, while omitted values inherit the account preference', async () => {
  for (const count of [undefined, 3000, 5000]) {
    const expected = count;
    await client.generateChapter(1, '概要', { wordCount: count });
    assert.equal(requests.at(-1).body.word_count, expected);
    await client.generateChapterBatch(1, { chapter_count: 2, total_summary: '总概要', word_count: count });
    assert.equal(requests.at(-1).body.word_count, expected);
    await client.createSingleBackgroundTask({ novel_id: 1, summary: '概要', word_count: count });
    assert.equal(requests.at(-1).body.word_count, expected);
    await client.createBatchBackgroundTask({ novel_id: 1, chapter_count: 2, total_summary: '概要', word_count: count });
    assert.equal(requests.at(-1).body.word_count, expected);
    await client.generateChapterSse(1, '概要', {}, { wordCount: count });
    assert.equal(requests.at(-1).body.word_count, expected);
    const connection = await client.agentChat(1, 'session', '写一章', {}, { targetWordCount: count });
    assert.equal(requests.at(-1).body.target_word_count, expected);
    connection.close();
  }
});

test('automatic, empty and custom reference choices survive all chapter transports', async () => {
  for (const context_keys of [undefined, [], ['person:1:v3', 'memory:5:v2']]) {
    const first = requests.length;
    await client.generateChapter(1, '概要', { chapterId: 7, contextKeys: context_keys });
    await client.generateChapterSse(1, '概要', {}, { chapterId: 7, contextKeys: context_keys });
    await client.generateChapterBatch(1, { after_chapter_id: 7, chapter_count: 2, total_summary: '总概要', context_keys });
    await client.createSingleBackgroundTask({ novel_id: 1, chapter_id: 7, summary: '概要', context_keys });
    await client.createBatchBackgroundTask({ novel_id: 1, after_chapter_id: 7, chapter_count: 2, total_summary: '概要', context_keys });
    await client.novelAiChapterSummaryInspire(1, { chapter_id: 7, chapter_count: 1, context_keys });
    await client.previewChapterRevision(1, 7, '继续', null, 'append', {}, context_keys);
    await client.previewChapterRevision(1, 7, '精简', null, 'rewrite', {}, context_keys);
    await client.chapterSelectionAi(1, 7, { mode: 'expand', selected_text: '选文', chapter_content: '原文', context_keys });
    assert.equal(requests.length - first, 9);
    for (const { body, url } of requests.slice(first)) assert.deepEqual(body.context_keys, context_keys, url);
  }
});
