import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/components/studio/reviewDraft.ts"], bundle: true, write: false, format: "esm",
});
const { clearReviewThread, reviewDraftStore } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const values = new Map();
const storage = {
  setItem: (k, value) => values.set(k, value),
  removeItem: k => values.delete(k),
  getItem: k => values.get(k) ?? null,
  key: i => [...values.keys()][i],
  get length() { return values.size; },
};
test.beforeEach(() => { globalThis.sessionStorage = storage; values.clear(); });

const action = {
  id: 17, kind: "revise_chapter", status: "pending", novel_id: 3, chapter_id: 4,
  payload: { content: "未改。\n新甲。\n新乙。" }, before: { content: "未改。\n旧甲。\n旧乙。" },
};
const edits = {
  draft: { content: "未改。\n旧甲。\n手写乙。" }, proposal: "未改。\n新甲。\n手写乙。",
  keep: new Set([1]), section: "planning", view: "diff", position: 1,
};

test("studio recovers edited wording and per-paragraph choices only on the original proposal", () => {
  const original = reviewDraftStore(1, 2, action);
  assert.equal(original.read(), null);
  assert.equal(original.write(edits), true);
  assert.deepEqual(reviewDraftStore(1, 2, action).read(), edits);
  assert.equal(reviewDraftStore(2, 2, action).read(), null);
  assert.equal(reviewDraftStore(1, 3, action).read(), null);
  for (const changed of [
    { id: 18 }, { novel_id: 9 }, { chapter_id: 5 }, { kind: "create_chapter" },
    { payload: { content: "新版" } }, { before: { content: "已改原稿" } },
    { status: "applied" }, { status: "undone" }, { status: "dismissed" },
  ]) {
    assert.equal(reviewDraftStore(1, 2, { ...action, ...changed }).read(), null);
  }
  original.clear();
  assert.equal(original.read(), null);
});

test("studio retains nested book edits and clears only the removed conversation", () => {
  const book = { id: 7, kind: "create_novel", status: "pending", payload: { title: "夜班" } };
  const local = {
    draft: { title: "夜班", characters: [{ name: "许冬", profile: "站员" }],
      chapters: [{ title: "车票", content: "手改开篇。", summary: "失物" }] },
    section: "opening", view: "draft", keep: new Set(), position: 0,
  };
  const manuscript = reviewDraftStore(1, 2, book);
  const unrelated = reviewDraftStore(1, 20, action);
  assert.equal(manuscript.write(local), true);
  assert.deepEqual(manuscript.read()?.draft, local.draft);
  assert.equal(manuscript.read()?.section, "opening");
  reviewDraftStore(1, 2, action).write(edits);
  unrelated.write(edits);
  clearReviewThread(1, 2);
  assert.equal(manuscript.read(), null);
  assert.equal(values.size, 1);
  assert.deepEqual(unrelated.read(), edits);
});

test("reopening at the fifth revision preserves the accepted and original paragraph breaks", () => {
  const source = "甲\n\n乙\n\n丙\n\n丁\n\n戊\n\n";
  const proposal = "一\n\n二\n\n三\n\n四\n\n五\n";
  const chapter = { ...action, before: { content: source }, payload: { content: proposal } };
  const draft = { content: "一\n\n二\n\n三\n\n四\n\n戊\n\n" };
  const fifth = { ...edits, proposal, draft, position: 4, keep: new Set([4]) };
  assert.equal(reviewDraftStore(1, 22, chapter).write(fifth), true);
  assert.deepEqual(reviewDraftStore(1, 22, chapter).read(), fifth);
});

test("corrupted drafts, disabled storage and quota errors cannot break review", () => {
  const store = reviewDraftStore(1, 2, action);
  store.write(edits);
  const [[key, value]] = values;
  const saved = JSON.parse(value);
  for (const invalid of [
    "bad", { keep: [55] }, { keep: [0] }, { keep: ["1"] }, { position: -1 }, { draft: { content: [2] } },
    { draft: { content: "不一致" } }, { draft: { ...edits.draft, characters: [{}] } },
  ]) {
    values.set(key, typeof invalid === "string" ? invalid : JSON.stringify({ ...saved, ...invalid }));
    assert.equal(store.read(), null);
  }
  globalThis.sessionStorage = { ...storage, setItem() { throw Error("Quota exceeded"); } };
  assert.equal(store.write(edits), false);
  delete globalThis.sessionStorage;
  assert.equal(store.read(), null);
  assert.equal(store.write(edits), false);
  assert.doesNotThrow(store.clear);
});
