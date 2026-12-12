import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "antd";
import {
  apiErrorMessage,
  fetchChapter,
  fetchCharacters,
  fetchMemos,
  searchPassages,
  type PassageHit,
} from "@/api/client";
import { useI18n } from "@/i18n";
import type { ChapterEntry } from "@/types";
import { normalizeBodyParagraphIndent } from "@/utils/bodyParagraphIndent";

type Kind = "all" | "chapter" | "person" | "memo";
type Source = { id: number; kind: "person" | "memo"; title: string; body: string };
function literal(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}
export function passagePosition(body: string, term: string, index: number) {
  let occurrence = 0;
  for (const match of body.matchAll(literal(term))) {
    if (occurrence++ === index) return { start: match.index!, end: match.index! + match[0].length };
  }
  return null;
}
function localHits(id: number, body: string, query: string, limit: number) {
  const hits: PassageHit[] = [];
  for (const match of body.matchAll(literal(query))) {
    const at = match.index!;
    hits.push({
      chapter_id: id,
      occurrence: hits.length,
      before: body.slice(Math.max(0, at - 32), at),
      match: match[0],
      after: body.slice(at + match[0].length, at + match[0].length + 55),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}
export default function BookSearch({
  novelId,
  entries,
  activeChapter,
  onClose,
  onJump,
}: {
  novelId: number;
  entries: ChapterEntry[];
  activeChapter: { id: number | null; title: string; content: string };
  onClose: () => void;
  onJump: (chapterId: number, start: number, end: number) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const term = query.trim();
  const [kind, setKind] = useState<Kind>("all");
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(40);
  const [result, setResult] = useState({ key: "", hits: [] as PassageHit[], more: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [sources, setSources] = useState<Source[]>([]);
  const [pendingRefs, setPendingRefs] = useState(false);
  const [refErrors, setRefErrors] = useState<string[]>([]);
  const [detail, setDetail] = useState<{ source: Source; start: number; end: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const marked = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    marked.current?.scrollIntoView({ block: "nearest" });
  }, [detail]);
  const needChapters = Boolean(term) && (kind === "all" || kind === "chapter");
  const needRefs = Boolean(term) && kind !== "chapter";
  useEffect(() => {
    if (!needRefs) return;
    let live = true;
    setRefErrors([]);
    setSources([]);
    setPendingRefs(true);
    let pending = 2;
    function done() {
      if (--pending === 0 && live) setPendingRefs(false);
    }
    function receive(rows: Source[]) {
      if (live) setSources((current) => [...current, ...rows]);
    }
    function failed(e: unknown) {
      if (live) setRefErrors((list) => [...list, apiErrorMessage(e)]);
    }
    fetchCharacters(novelId)
      .then((rows) =>
        receive(
          rows.map((p) => ({
            id: p.id,
            kind: "person",
            title: p.name,
            body: [p.profile, p.notes].filter(Boolean).join("\n\n"),
          })),
        ),
      )
      .catch(failed)
      .finally(done);
    fetchMemos(novelId)
      .then((rows) => receive(rows.map((m) => ({ id: m.id, kind: "memo", title: m.title, body: m.body }))))
      .catch(failed)
      .finally(done);
    return () => {
      live = false;
    };
  }, [novelId, needRefs, retry]);
  useEffect(() => {
    if (!needChapters) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        const data = await searchPassages(novelId, term, activeChapter.id, page * 40, controller.signal);
        if (!controller.signal.aborted)
          setResult((prev) => ({
            key: term,
            hits: page && prev.key === term ? [...prev.hits.slice(0, page * 40), ...data.hits] : data.hits,
            more: data.more,
          }));
      } catch (e) {
        if (!controller.signal.aborted) setError(apiErrorMessage(e));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [novelId, term, activeChapter.id, page, needChapters, retry]);
  const grouped = useMemo(() => {
    const byId = new Map<number, PassageHit[]>();
    if (!term || !needChapters) return byId;
    if (activeChapter.id)
      byId.set(activeChapter.id, localHits(activeChapter.id, activeChapter.content, term, limit + 1));
    if (result.key === term)
      for (const hit of result.hits) {
        const list = byId.get(hit.chapter_id) || [];
        list.push(hit);
        byId.set(hit.chapter_id, list);
      }
    return byId;
  }, [activeChapter, result, term, limit, needChapters]);
  const refs =
    term && needRefs
      ? sources.filter(
          (s) =>
            (kind === "all" || kind === s.kind) &&
            (literal(term).test(s.title) || literal(term).test(s.body)),
        )
      : [];
  const chapters = entries
    .map((c, index) => ({
      ...c,
      number: index + 1,
      title: c.id === activeChapter.id ? activeChapter.title : c.title,
    }))
    .filter(
      (c) =>
        needChapters &&
        (grouped.get(c.id)?.length || literal(term).test(c.title) || String(c.number) === term),
    );
  async function jump(hit: PassageHit) {
    try {
      const body =
        hit.chapter_id === activeChapter.id
          ? activeChapter.content
          : normalizeBodyParagraphIndent((await fetchChapter(novelId, hit.chapter_id)).content);
      const position = passagePosition(body, term, hit.occurrence);
      if (position) onJump(hit.chapter_id, position.start, position.end);
      else setError(t("ms_gone"));
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }
  const showMore =
    (result.key === term && result.more) ||
    (activeChapter.id !== null && (grouped.get(activeChapter.id)?.length || 0) > limit) ||
    refs.length > limit ||
    chapters.length > limit;
  return (
    <Modal
      open
      title={t("book_search")}
      onCancel={onClose}
      footer={null}
      afterOpenChange={(open) => {
        if (open) input.current?.focus();
      }}
    >
      <div className="book-search">
        <input
          ref={input}
          type="search"
          maxLength={256}
          className="input"
          value={query}
          aria-label={t("book_search_hint")}
          placeholder={t("book_search_hint")}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
            setLimit(40);
            setDetail(null);
            setError("");
          }}
        />
        {term && !detail && (
          <div className="book-search__filters" role="group" aria-label={t("reference_category")}>
            {(["all", "chapter", "person", "memo"] as const).map((value, i) => (
              <button
                className="btn btn-ghost"
                key={value}
                aria-pressed={kind === value}
                onClick={() => setKind(value)}
              >
                {t(["tasks_status_all", "write_chapters", "novel_tab_people", "novel_tab_memos"][i])}
              </button>
            ))}
          </div>
        )}
        {(error || (needRefs && refErrors.length > 0)) && (
          <p role="alert">
            {error || t("search_reference_error")}{" "}
            <button className="btn btn-ghost" onClick={() => setRetry((n) => n + 1)}>
              {t("management_retry")}
            </button>
          </p>
        )}
        {detail ? (
          <section>
            <button className="btn btn-ghost" onClick={() => setDetail(null)}>
              {t("book_results")}
            </button>
            <h3>{detail.source.title}</h3>
            <p className="book-search__body">
              {detail.source.body.slice(0, detail.start)}
              <mark ref={marked}>{detail.source.body.slice(detail.start, detail.end)}</mark>
              {detail.source.body.slice(detail.end)}
            </p>
          </section>
        ) : (
          <div className="book-search__results">
            {chapters.slice(0, limit).map((c, i) => (
              <div className="passage-group" key={c.id}>
                {c.volume && chapters[i - 1]?.volume !== c.volume && (
                  <small className="passage-volume">{c.volume}</small>
                )}
                <button
                  className="book-hit passage-heading"
                  onClick={() => {
                    const first = grouped.get(c.id)?.[0];
                    if (first) void jump(first);
                    else onJump(c.id, 0, 0);
                  }}
                >
                  <strong>
                    {t("write_chapter_number").replace("{number}", String(c.number))} ·{" "}
                    {c.title || t("write_untitled_chapter")}
                  </strong>
                </button>
                {(grouped.get(c.id) || []).slice(0, limit).map((hit) => (
                  <button
                    className="book-hit passage-excerpt"
                    aria-label={c.title + " · " + hit.before + hit.match + hit.after}
                    key={hit.occurrence}
                    onClick={() => void jump(hit)}
                  >
                    {hit.before}
                    <mark>{hit.match}</mark>
                    {hit.after}
                  </button>
                ))}
              </div>
            ))}
            {refs.slice(0, limit).map((s) => {
              const found = literal(term).exec(s.body),
                start = found?.index ?? 0,
                end = start + (found?.[0].length || 0);
              return (
                <button
                  key={s.kind + s.id}
                  className="book-hit"
                  onClick={() => setDetail({ source: s, start, end })}
                >
                  <strong>
                    {t(s.kind === "person" ? "novel_tab_people" : "novel_tab_memos")} · {s.title}
                  </strong>
                  <span>
                    {s.body.slice(Math.max(0, start - 32), start)}
                    <mark>{s.body.slice(start, end)}</mark>
                    {s.body.slice(end, end + 55)}
                  </span>
                </button>
              );
            })}
            {loading && <p role="status">{t("common_loading")}</p>}
            {term && !loading && !(needRefs && pendingRefs) && !error && !chapters.length && !refs.length && (
              <p role="status">{t("write_search_empty")}</p>
            )}
            {showMore && (
              <button
                className="btn btn-ghost"
                disabled={loading}
                onClick={() => {
                  setLimit((n) => n + 40);
                  if (result.key === term && result.more) setPage((n) => n + 1);
                }}
              >
                {t("book_more_results")}
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
