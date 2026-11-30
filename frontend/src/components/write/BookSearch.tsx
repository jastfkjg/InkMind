import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "antd";
import { apiErrorMessage, fetchCharacters, fetchMemos, fetchChapters } from "@/api/client";
import { useI18n } from "@/i18n";
import type { Chapter, Character, Memo } from "@/types";
import { normalizeBodyParagraphIndent } from "@/utils/bodyParagraphIndent";

type Source = { id: number; kind: "chapter" | "person" | "memo"; title: string; body: string };
type Match = { source: Source; start: number; end: number };

function findMatches(sources: Source[], query: string, limit: number): Match[] {
  if (!query.trim()) return [];
  const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal, "giu");
  const hits: Match[] = [];
  for (const source of sources) {
    let inBody = false;
    for (const match of source.body.matchAll(pattern)) {
      hits.push({ source, start: match.index!, end: match.index! + match[0].length });
      inBody = true;
      if (hits.length > limit) return hits;
    }
    if (!inBody && source.title.search(pattern) >= 0) hits.push({ source, start: 0, end: 0 });
    if (hits.length > limit) break;
  }
  return hits;
}

export default function BookSearch({ novelId, activeChapter, onClose, onJump }: {
  novelId: number; activeChapter: { id: number | null; title: string; content: string }; onClose: () => void;
  onJump: (chapterId: number, start: number, end: number) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [people, setPeople] = useState<Character[]>([]);
  const [notes, setNotes] = useState<Memo[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [limit, setLimit] = useState(40);
  const [kind, setKind] = useState<Source["kind"] | "all">("all");
  const selectedText = useRef<HTMLElement>(null);
  const [detail, setDetail] = useState<Match | null>(null);
  useLayoutEffect(() => {
    const mark = selectedText.current;
    if (mark && detail) mark.scrollIntoView({ block: "nearest" });
  }, [detail]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    setLoading(true); setError("");
    Promise.all([fetchCharacters(novelId), fetchMemos(novelId), fetchChapters(novelId)]).then(([p, n, c]) => {
      if (live) { setPeople(p); setNotes(n); setChapters(c); }
    }).catch(e => { if (live) setError(apiErrorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [novelId, retry]);
  const sources = useMemo<Source[]>(() => [
    ...chapters.map((c, i) => {
      const active = c.id === activeChapter.id;
      const name = (active ? activeChapter.title : c.title) || t("write_untitled_chapter");
      return { kind: "chapter" as const, id: c.id, title: t("write_chapter_number").replace("{number}", String(i + 1)) + " · " + name,
        body: active ? activeChapter.content : normalizeBodyParagraphIndent(c.content) };
    }),
    ...people.map(p => ({ kind: "person" as const, id: p.id, title: p.name, body: [p.profile, p.notes].filter(Boolean).join("\n\n") })),
    ...notes.map(n => ({ kind: "memo" as const, id: n.id, title: n.title || t("novel_tab_memos"), body: n.body })),
  ], [chapters, activeChapter.id, activeChapter.title, activeChapter.content, people, notes, t]);
  const hits = useMemo(() => findMatches(kind === "all" ? sources : sources.filter(source => source.kind === kind), deferred, limit), [sources, deferred, limit, kind]);
  return <Modal open title={t("book_search")} onCancel={onClose} footer={null} afterOpenChange={open => { if (open) input.current?.focus(); }}>
    <div className="book-search">
      <input ref={input} type="search" className="input" value={query} aria-label={t("book_search_hint")} placeholder={t("book_search_hint")}
        onChange={e => { setQuery(e.target.value); setLimit(40); setDetail(null); }} />
      {query.trim() && !detail && <div className="book-search__filters" role="group" aria-label={t("reference_category")}>
        {(["all", "chapter", "person", "memo"] as const).map((value, i) => <button className="btn btn-ghost" key={value} aria-pressed={kind === value}
          onClick={() => { setKind(value); setLimit(40); }}>{t(["tasks_status_all", "write_chapters", "novel_tab_people", "novel_tab_memos"][i])}</button>)}
      </div>}
      {error && <p role="alert">{error} <button className="btn btn-ghost" onClick={() => setRetry(v => v + 1)}>{t("management_retry")}</button></p>}
      {detail ? <section><button className="btn btn-ghost" onClick={() => setDetail(null)}>{t("book_results")}</button><h3>{detail.source.title}</h3>
        <p className="book-search__body">{detail.source.body.slice(0, detail.start)}<mark ref={selectedText}>{detail.source.body.slice(detail.start, detail.end)}</mark>{detail.source.body.slice(detail.end)}</p></section> :
        <div className="book-search__results">
          {query.trim() && !hits.length && <p role="status">{t(loading ? "common_loading" : "write_search_empty")}</p>}
          {hits.slice(0, limit).map(({ source, start, end }) => <button key={source.kind + source.id + ":" + start} type="button" className="book-hit"
            onClick={() => source.kind === "chapter" ? onJump(source.id, start, end) : setDetail({ source, start, end })}>
            <strong>{source.kind !== "chapter" && <small>{t(source.kind === "person" ? "novel_tab_people" : "novel_tab_memos")} · </small>}{source.title}</strong>
            <span>{start > 30 && "…"}{source.body.slice(Math.max(0, start - 30), start)}<mark>{source.body.slice(start, end)}</mark>{source.body.slice(end, end + 55)}{end + 55 < source.body.length && "…"}</span>
          </button>)}
          {hits.length > limit && <button className="btn btn-ghost" onClick={() => setLimit(v => v + 40)}>{t("book_more_results")}</button>}
        </div>}
    </div>
  </Modal>;
}
