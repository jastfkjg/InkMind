import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined, OrderedListOutlined, CommentOutlined } from "@ant-design/icons";
import { useI18n } from "@/i18n";
import type { ChapterEntry } from "@/types";

interface ChapterSidebarProps {
  chapters: ChapterEntry[];
  preferenceKey?: string;
  activeId: number | null;
  sidebarOpen: boolean;
  onSelectChapter: (id: number) => void;
  onSearch: () => void;
  onTrash: () => void;
  onOrganize: () => void;
  onNotes: () => void;
  onAddChapter: () => void;
  onDeleteChapter: (id: number) => void;
  disabled?: boolean;
  selectionDisabled?: boolean;
}

function directoryTitle(title: string, number: number) {
  // Imported headings often already include their original number. Keep it visible after a reorder.
  const match = /^(?:第\s*([0-9０-９]+)\s*[章回节]|chapter\s+(\d+))\s*[·:：、—-]?\s*(.+)$/i.exec(title);
  return match && Number((match[1] || match[2]).normalize("NFKC")) === number ? match[3] : title;
}

function ChapterSidebar({
  chapters,
  activeId, preferenceKey,
  sidebarOpen,
  onSelectChapter,
  onAddChapter, onSearch, onTrash, onOrganize, onNotes,
  onDeleteChapter,
  disabled = false,
  selectionDisabled = disabled,
}: ChapterSidebarProps) {
  const { t } = useI18n();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try { return new Set(preferenceKey ? JSON.parse(localStorage.getItem(preferenceKey) || "[]") : []); }
    catch { return new Set(); }
  });
  const listRef = useRef<HTMLDivElement>(null);
  const lastVisibleId = useRef<number | null>(null);
  useEffect(() => {
    if (preferenceKey) { try { localStorage.setItem(preferenceKey, JSON.stringify([...collapsed])); } catch { /* optional preference */ } }
  }, [collapsed, preferenceKey]);
  useLayoutEffect(() => {
    if (!sidebarOpen || activeId === null || activeId === lastVisibleId.current) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !row) return;
    lastVisibleId.current = activeId;
    const bounds = list.getBoundingClientRect(), item = row.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [activeId, sidebarOpen, chapters, collapsed]);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const grouped = chapters.some(ch => ch.volume);
  const filtered = chapters.map((chapter, index) => ({ chapter, index })).filter(({ chapter, index }) =>
    (!onlyFlagged || chapter.needs_revision) && `${index + 1} ${chapter.title}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  );

  return (
    <aside className={`write-left-sidebar${sidebarOpen ? " is-open" : ""}`} aria-label={t("write_chapters")}>
      <div className="write-left-inner card">
        <div className="write-left-head">
          <div className="write-chapter-heading"><strong>{t("desk_directory")}</strong></div>
          <button type="button" aria-expanded={searchOpen} aria-label={t("write_search_chapters")} title={t("write_search_chapters")}
            onClick={() => { setSearchOpen(v => !v); setQuery(""); }}><SearchOutlined /></button>
          <button className="btn btn-ghost chapter-organize" disabled={disabled || !chapters.length} onClick={onOrganize} aria-label={t("ms_organize")} title={t("ms_organize")}><OrderedListOutlined aria-hidden="true" /></button>
          <button type="button" disabled={disabled} className="btn btn-ghost write-chapter-add-btn" title={t("write_new_chapter")} aria-label={t("write_new_chapter")} onClick={(e) => { e.stopPropagation(); void onAddChapter(); }}>
            <PlusOutlined aria-hidden="true" />
          </button>
        </div>
        {searchOpen && <div className="write-chapter-search-field">
          <SearchOutlined aria-hidden="true" />
          <input autoFocus className="input write-chapter-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("write_search_chapters")} aria-label={t("write_search_chapters")} />
        </div>}
        {(onlyFlagged || chapters.some(c => c.needs_revision)) && <label className="chapter-flag-filter"><input type="checkbox" checked={onlyFlagged} onChange={e => setOnlyFlagged(e.target.checked)} /> {t("ms_only_flag")}</label>}
        {onlyFlagged && <button className="chapter-search-book" onClick={onNotes}>{t("rev_list")}</button>}
        <div ref={listRef} className="chapter-list stack-sm">
          {chapters.length === 0 ? (
            <p className="muted write-chapter-empty-hint">
              {t("write_no_chapters")}
            </p>
          ) : (
            filtered.map(({ chapter: c, index: idx }, i) => (
              <div key={c.id}>
                {grouped && (i === 0 || filtered[i - 1].chapter.volume !== c.volume) && <button className="chapter-volume" aria-expanded={!!query || !collapsed.has(c.volume)} onClick={() => setCollapsed(current => {
                  const next = new Set(current); if (next.has(c.volume)) next.delete(c.volume); else next.add(c.volume); return next;
                })}><span aria-hidden="true">{!query && collapsed.has(c.volume) ? "▸" : "▾"}</span> {c.volume || t("ms_no_volume")}</button>}
                {(!grouped || query || !collapsed.has(c.volume)) && <div className="chapter-row">
                <button
                  type="button"
                  disabled={selectionDisabled}
                  aria-label={`${t("write_chapter_number").replace("{number}", String(idx + 1))} ${directoryTitle(c.title?.trim() || t("write_untitled_chapter"), idx + 1)}${c.needs_revision ? " · " + t("ms_review_flag") : ""}`}
                  aria-current={c.id === activeId ? "page" : undefined}
                  title={c.title?.trim() || t("write_untitled_chapter")}
                  className={`chapter-item${c.id === activeId ? " active" : ""}`}
                  onClick={(e) => { e.stopPropagation(); void onSelectChapter(c.id); }}
                >
                  <span className="chapter-item__number">{String(idx + 1).padStart(2, "0")}</span>
                  <span className="chapter-item__title">{directoryTitle(c.title?.trim() || t("write_untitled_chapter"), idx + 1)}</span>
                  {c.needs_revision ? <small className="chapter-flag" title={t("ms_review_flag")}>{t("ms_review_flag")}</small>
                    : c.id === activeId && <EditOutlined aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  className="chapter-del"
                  title={t("write_delete_chapter")}
                  aria-label={t("write_delete_chapter")}
                  onClick={(e) => { e.stopPropagation(); void onDeleteChapter(c.id); }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                </button></div>}
              </div>
            ))
          )}
          {chapters.length > 0 && filtered.length === 0 && <p className="muted write-chapter-empty-hint">{t(onlyFlagged && !query ? "ms_no_flag" : "write_search_empty")}</p>}
        </div>
        <button type="button" className="chapter-search-book" disabled={selectionDisabled} onClick={onSearch}><SearchOutlined aria-hidden="true" /> {t("book_search")}</button>
        <button type="button" className="chapter-search-book chapter-notes" onClick={onNotes} disabled={selectionDisabled}><CommentOutlined aria-hidden="true" /> {t("ms_notes")}</button>
        <button type="button" className="chapter-trash-button" onClick={onTrash} disabled={disabled}><DeleteOutlined aria-hidden="true" /> {t("chapter_trash")}</button>
      </div>
    </aside>
  );
}

export default memo(ChapterSidebar);
