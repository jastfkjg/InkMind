import type { StudioAction, StudioPayload } from "@/api/studio";
import { reviewedContent, reviewSegments } from "../../utils/previewReview";

export type ReviewDraft = {
  draft: StudioPayload;
  proposal?: string;
  keep: Set<number>;
  position: number;
  section: string;
  view: string;
};

const prefix = (user: number, thread: number) => `inkmind:studio:${user}:review:${thread}:`;

export function clearReviewThread(user: number, thread: number) {
  try {
    const match = prefix(user, thread);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(match)) sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be blocked. */ }
}

function fields(value: unknown, allowed: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([key, v]) => allowed.includes(key) && typeof v === "string");
}

function validDraft(value: unknown, action: StudioAction): value is StudioPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { characters, chapters, ...text } = value as StudioPayload;
  if (characters !== undefined && (action.kind !== "create_novel" || !Array.isArray(characters) ||
    characters.length > 100 || !characters.every(c => fields(c, ["name", "profile", "notes"]) && typeof c.name === "string"))) return false;
  if (chapters !== undefined && (action.kind !== "create_novel" || !Array.isArray(chapters) ||
    chapters.length > 50 || !chapters.every(c => fields(c, ["title", "summary", "content"])))) return false;
  const allowed = {
    create_novel: ["title", "genre", "background", "writing_style", "outline"],
    create_character: ["name", "profile", "notes"],
    create_memo: ["title", "body"],
    create_chapter: ["title", "summary", "content"],
  } as Partial<Record<StudioAction["kind"], string[]>>;
  return fields(text, allowed[action.kind] ?? Object.keys(action.payload)) &&
    Object.keys(action.payload).every(k => Object.hasOwn(value, k));
}

/** A review belongs to one immutable proposal, including the original manuscript.
 * Store the exact base alongside the draft, so a changed source cannot inherit edits. */
export function reviewDraftStore(user: number | undefined, thread: number | undefined, action: StudioAction) {
  const key = user && thread ? prefix(user, thread) + action.id : null;
  const version = JSON.stringify([action.kind, action.novel_id, action.chapter_id, action.before, action.payload]);
  function read(): ReviewDraft | null {
    if (!key || action.status !== "pending") return null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      if (saved?.version !== version || !validDraft(saved.draft, action)) return null;
      const { draft, section, view } = saved;
      const position = saved.position ?? 0;
      if (!Number.isSafeInteger(position) || position < 0) return null;
      if (!["planning", "people", "opening"].includes(section) ||
          !["draft", "diff", "original"].includes(view)) return null;
      if (section !== "planning" && action.kind !== "create_novel") return null;
      if (view === "diff" && (action.kind !== "revise_chapter" || draft.content == null)) return null;
      if (view === "original" && action.kind !== "revise_chapter" && action.kind !== "append_chapter") return null;
      if (!Array.isArray(saved.keep) || !saved.keep.every(Number.isSafeInteger)) return null;
      const keep = new Set<number>(saved.keep);
      const proposal = keep.size ? saved.proposal : draft.content;
      if (keep.size) {
        if (action.kind !== "revise_chapter" || typeof proposal !== "string") return null;
        const segments = reviewSegments(action.before?.content ?? "", proposal);
        if ([...keep].some(index => !segments[index]?.changed) || reviewedContent(segments, keep) !== draft.content) return null;
      }
      return { draft, section, view, proposal, keep, position };
    } catch { return null; }
  }
  function write({ draft, keep, proposal, section, view, position }: ReviewDraft): boolean {
    if (!key || action.status !== "pending") return false;
    try {
      sessionStorage.setItem(key, JSON.stringify({
        version, draft, section, view, position, keep: [...keep], proposal: keep.size ? proposal : undefined,
      }));
      return true;
    } catch { return false; }
  }
  function clear() {
    try { if (key) sessionStorage.removeItem(key); } catch { /* Storage may be blocked. */ }
  }
  return { read, write, clear };
}
