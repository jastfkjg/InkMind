import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

globalThis.window = {};
globalThis.localStorage = { getItem: () => null };
const result = await build({
  entryPoints: ["src/api/studio.ts"], bundle: true, write: false,
  format: "esm", platform: "browser", define: { "import.meta.env": "{}" },
});
const { studioApi, StudioResponseError } = await import("data:text/javascript;base64," +
  Buffer.from(result.outputFiles[0].text).toString("base64"));
const turn = { message: "续写", request_id: "b88d037d-b2a1-43ba-a908-51a382d255be",
  expected_scope: { novel_ids: [1, 2], chapter_id: 7 } };
const thread = { id: 3, ...turn.expected_scope, messages: [{ role: "assistant", content: "灯亮了。" }] };
const send = (onToken = () => {}) => studioApi.send(3, turn, onToken, new AbortController().signal);

test("studio receives visible reply chunks before the final validated thread", async () => {
  const pieces = [];
  let writer;
  globalThis.fetch = async (url, options) => {
    assert.ok(url.endsWith("/studio/threads/3/messages"));
    assert.match(options.headers.Accept, /application\/x-ndjson/);
    assert.deepEqual(JSON.parse(options.body), turn);
    return new Response(new ReadableStream({
      start(controller) {
        writer = controller;
        const bytes = new TextEncoder().encode('{"t":"灯亮"}\n');
        controller.enqueue(bytes.slice(0, 7));
        controller.enqueue(bytes.slice(7));
      }
    }));
  };
  const reply = send(chunk => pieces.push(chunk));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(pieces, ["灯亮"]);
  writer.enqueue(new TextEncoder().encode('{"t":"了。"}\n' + JSON.stringify({ thread }) + "\n"));
  writer.close();
  assert.deepEqual(await reply, thread);
  assert.deepEqual(pieces, ["灯亮", "了。"]);
});

test("an error, incomplete stream or wrong thread never acts as a final response", async () => {
  globalThis.fetch = async () => new Response('{"error":"已切换章节","status":409}\n');
  await assert.rejects(send(), error => error instanceof StudioResponseError && error.status === 409 && error.message === "已切换章节");
  for (const body of ['{"t":"仅临时预览"}\n', '{"thread":{"id":7,"messages":[]}}\n']) {
    globalThis.fetch = async () => new Response(body);
    await assert.rejects(send(), StudioResponseError);
  }
});

test("a non-streaming server can still return a single thread", async () => {
  globalThis.fetch = async () => Response.json(thread);
  assert.deepEqual(await send(), thread);
});
