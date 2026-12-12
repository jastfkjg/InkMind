import type { Chapter, NovelListItem } from "@/types";
import { readPosition, sessionKey } from "./writeSession";

// Only keep the latest saved excerpt in this tab. Never copy a draft into the library.
let recent: { userId: number; novelId: number; chapterId: number; updatedAt: string; text: string } | undefined;

export function excerptsEnabled(userId: number): boolean {
  try { return localStorage.getItem(`inkmind_library_excerpt:${userId}`) !== "hidden"; }
  catch { return false; }
}

export function setExcerptsEnabled(userId: number, enabled: boolean) {
  try { localStorage.setItem(`inkmind_library_excerpt:${userId}`, enabled ? "visible" : "hidden"); }
  catch { /* The in-page toggle works even without persistent storage. */ }
}

export function rememberExcerpt(
  userId: number,
  chapter: Pick<Chapter, "id" | "novel_id" | "updated_at" | "content">,
  cursor?: number,
) {
  if (!excerptsEnabled(userId)) { recent = undefined; return; }
  const position = cursor == null ? readPosition(localStorage, sessionKey(userId, chapter.novel_id)) : null;
  const offset = cursor ?? (position?.chapterId === chapter.id ? position.start : chapter.content.length);
  const end = Math.min(chapter.content.length, Math.max(0, offset));
  const start = chapter.content.lastIndexOf("\n", end - 1) + 1;
  const next = chapter.content.indexOf("\n", end);
  const line = chapter.content.slice(start, next < 0 ? undefined : next);
  const excerpt = line.trim() || chapter.content.trimEnd().split("\n").at(-1)?.trim() || "";
  const chars = Array.from(excerpt);
  const index = Array.from(line.slice(0, end - start).trimStart()).length;
  const first = Math.max(0, Math.min(index - 32, chars.length - 72));
  const text = (first ? "…" : "") + chars.slice(first, first + 72).join("") + (first + 72 < chars.length ? "…" : "");
  recent = { userId, novelId: chapter.novel_id, chapterId: chapter.id, updatedAt: chapter.updated_at, text };
}

export function libraryExcerpt(userId: number, novel: NovelListItem): string {
  return recent?.userId === userId && recent.novelId === novel.id && recent.chapterId === novel.last_chapter_id &&
    Date.parse(recent.updatedAt) === Date.parse(novel.last_edited_at) && excerptsEnabled(userId) ? recent.text : "";
}
