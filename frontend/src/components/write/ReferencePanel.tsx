import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookOutlined, CloseOutlined, DownOutlined, EditOutlined, PushpinOutlined, SearchOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import { apiErrorMessage, chapterPins, previousMention, saveChapterPin, type PassageHit, type ReferencePin, createMemo, fetchCharacters, fetchMemos } from "@/api/client";
import { useI18n } from "@/i18n";
import type { ChapterEntry, Character, Memo, Novel } from "@/types";

export type ReferenceTab = "settings" | "people" | "memos" | "memory";
type Props = { memory: ReactNode; tab: ReferenceTab; setTab: (tab: ReferenceTab) => void; novel: Novel; userId: number; chapter: number | null; entries: ChapterEntry[]; onMention: (hit: PassageHit) => Promise<void>; open: boolean; onClose: () => void };

function Profile({ text }: { text: string }) {
  // Only present explicitly labelled profiles as fields. Free prose remains intact.
  const rows = text.trim().split(/\r?\n/).map(line => line.match(/^(\p{L}[\p{L}\p{M} -]{0,11})[:：](?!\/\/)\s*(.+)$/u));
  if (rows.length < 2 || rows.some(row => !row)) return <p>{text}</p>;
  return <dl className="reference-profile">
    {rows.map((row, i) => row && <div key={i}><dt>{row[1]}</dt><dd>{row[2]}</dd></div>)}
  </dl>;
}

export default function ReferencePanel({ memory, tab, setTab, novel, userId, open, onClose, chapter, entries, onMention }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<{ people?: number; memos?: number }>({});
  const [people, setPeople] = useState<Character[]>([]);
  const [memos, setMemos] = useState<Memo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const [pins, setPins] = useState<ReferencePin[]>([]);
  const [pinBusy, setPinBusy] = useState(false);
  const [mention, setMention] = useState<{ key: string; hit: PassageHit | null } | null>(null);
  const currentChapter = useRef(chapter);
  currentChapter.current = chapter;
  useEffect(() => {
    let live = true;
    setMention(null); setPins([]);
    if (open && tab !== "memory" && chapter) chapterPins(novel.id,chapter).then(rows => { if (live) setPins(rows); }).catch(e => { if (live) setError(apiErrorMessage(e)); });
    return () => { live = false; };
  }, [chapter, novel.id, open, reload, tab === "memory"]);
  const isPinned = (kind: ReferencePin["kind"], id: number) => pins.some(p => p.kind === kind && p.source_id === id);
  async function togglePin(kind: ReferencePin["kind"], source_id: number) {
    if (!chapter || pinBusy) return;
    setPinBusy(true);
    try {
      const add = !isPinned(kind,source_id);
      await saveChapterPin(novel.id, chapter, {kind, source_id}, add);
      if (currentChapter.current === chapter) setPins(rows => add ? [...rows, {kind,source_id}] : rows.filter(p => p.kind !== kind || p.source_id !== source_id));
    } catch (e) { setError(apiErrorMessage(e)); } finally { setPinBusy(false); }
  }
  function pinAction(kind: ReferencePin["kind"], id: number) {
    return chapter && <button type="button" className="btn btn-ghost ref-pin" disabled={pinBusy} aria-pressed={isPinned(kind,id)} onClick={() => void togglePin(kind,id)}><PushpinOutlined aria-hidden />{t(isPinned(kind,id) ? "ref_unpin" : "ref_pin")}</button>;
  }
  const draftKey = `inkmind_reference_draft:${userId}:${novel.id}`;
  const [draft, setDraft] = useState(() => {
    try { const value = JSON.parse(localStorage.getItem(draftKey) || "null"); if (typeof value?.title === "string" && typeof value?.body === "string") return { title: value.title, body: value.body }; } catch { /* optional recovery */ }
    return { title: "", body: "" };
  });
  const panelRef = useRef<HTMLElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    try { if (draft.title || draft.body) localStorage.setItem(draftKey, JSON.stringify(draft)); else localStorage.removeItem(draftKey); } catch { /* writing remains available */ }
  }, [draft, draftKey]);
  useEffect(() => {
    if (!open || tab === "memory") return;
    let cancelled = false;
    setLoading(true); setError("");
    Promise.all([fetchCharacters(novel.id), fetchMemos(novel.id)])
      .then(([characters, notes]) => { if (!cancelled) { setPeople(characters); setMemos(notes); } })
      .catch((e) => { if (!cancelled) setError(apiErrorMessage(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, novel.id, reload, tab === "memory"]);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLButtonElement>(".write-ai-close")?.focus({ preventScroll: true });
    return () => { if (opener?.isConnected && panelRef.current?.contains(document.activeElement)) opener.focus({ preventScroll: true }); };
  }, [open]);
  async function saveMemo() {
    if (!draft.body.trim() || saving) return;
    setSaving(true); setError(""); setSaved(false);
    try {
      const memo = await createMemo(novel.id, { title: draft.title.trim(), body: draft.body });
      try { localStorage.removeItem(draftKey); } catch { /* optional storage */ }
      if (mounted.current) { setMemos((items) => [memo, ...items]); setDraft({ title: "", body: "" }); setSaved(true); }
    } catch (e) { if (mounted.current) setError(apiErrorMessage(e)); }
    finally { if (mounted.current) setSaving(false); }
  }
  const search = query.trim().toLocaleLowerCase();
  const filteredPeople = people.filter((p) => `${p.name} ${p.profile} ${p.notes}`.toLocaleLowerCase().includes(search));
  const filteredMemos = memos.filter((m) => `${m.title} ${m.body}`.toLocaleLowerCase().includes(search));
  const selected = tab === "people" ? filteredPeople.find(p => p.id === expanded.people)
    : tab === "memos" ? filteredMemos.find(m => m.id === expanded.memos) : undefined;
  function entry(key: "people" | "memos", id: number, title: string, details: ReactNode) {
    const active = expanded[key] === id;
    return <section className="reference-entry" key={key + id}>
      <header>
        <button type="button" className="reference-disclosure" aria-expanded={active}
          onClick={() => setExpanded(values => ({ ...values, [key]: active ? undefined : id }))}>
          <span>{title}</span><DownOutlined aria-hidden />
        </button>
        {active && <Link to={`/novels/${novel.id}/${key}/${id}/edit`} aria-label={t(key === "people" ? "people_edit_character" : "common_edit")}>
          <EditOutlined aria-hidden />{t("common_edit")}
        </Link>}
      </header>
      {active && details}
    </section>;
  }
  return (
    <aside ref={panelRef} className="write-reference-panel" hidden={!open} aria-label={t("reference_title")} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && panelRef.current?.contains(e.target as Node)) { e.stopPropagation(); onClose(); } }}>
      <div className="write-ai-drawer-head"><strong><BookOutlined aria-hidden />{t("reference_title")}</strong><button className="btn btn-ghost write-ai-close" aria-label={t("write_close")} onClick={onClose}><CloseOutlined aria-hidden /></button></div>
      <div className="reference-tabs" role="group" aria-label={t("reference_category")}>
        {(["settings", "people", "memos", "memory"] as const).map((key) => <button key={key} aria-pressed={tab === key} onClick={() => { setTab(key); setQuery(""); }}>{t(`novel_tab_${key}`)}</button>)}
      </div>
      {memory}
      {tab !== "memory" && <>
      <div className="reference-body">
        {pins.length > 0 && <section className="pinned-references"><h4>{t("ref_pinned")}</h4>{pins.map(p => {
          const person = p.kind === "person" ? people.find(c => c.id === p.source_id) : null;
          const memo = p.kind === "memo" ? memos.find(c => c.id === p.source_id) : null;
          if (!person && !memo) return null;
          const name = person?.name || memo?.title || t("novel_tab_memos"), key = p.kind + p.source_id;
          return <details key={key}><summary>{name}</summary><p>{person ? [person.profile,person.notes].filter(Boolean).join("\n\n") : memo?.body}</p>
            {pinAction(p.kind,p.source_id)}{chapter && <button className="btn btn-ghost" disabled={pinBusy} onClick={async () => {
              setPinBusy(true); try { const hit = await previousMention(novel.id,chapter,name); if (chapter === currentChapter.current) setMention({key,hit}); }
              catch(e) { setError(apiErrorMessage(e)); } finally { setPinBusy(false); }
            }}>{t("ref_previous")}</button>}
            {mention?.key === key && (mention.hit ? <button className="book-hit" onClick={() => void onMention(mention.hit!).catch(e => setError(apiErrorMessage(e)))}>
              <strong>{entries.find(c => c.id === mention.hit!.chapter_id)?.title || t("write_untitled_chapter")}</strong><span>{mention.hit.before}<mark>{mention.hit.match}</mark>{mention.hit.after}</span></button> : <p role="status">{t("ref_no_previous")}</p>)}</details>;
        })}</section>}
        {error && <p className="form-error" role="alert">{error} <button className="btn btn-ghost" onClick={() => setReload((v) => v + 1)}>{t("write_retry_save")}</button></p>}
        {tab !== "settings" && <div className="reference-search">
          <SearchOutlined aria-hidden />
          <input type="search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("reference_search")} placeholder={t("reference_search")} />
        </div>}
        {loading && <p role="status" className="muted">{t("common_loading")}</p>}
        {tab === "settings" && <>
          <section className="reference-entry"><h4>{t("writing_style")}</h4><p>{novel.writing_style || t("reference_not_set")}</p></section>
          <section className="reference-entry"><h4>{t("background_setting")}</h4><p>{novel.background || t("reference_not_set")}</p></section>
        </>}
        {tab === "people" && filteredPeople.map((person) => entry("people", person.id, person.name, <>
          <Profile text={person.profile} />
          {person.notes && <><h4>{t("reference_person_notes")}</h4><p>{person.notes}</p></>}
        </>))}
        {tab === "memos" && <>
          <details className="reference-quick-memo" open={Boolean(draft.title || draft.body) || undefined}>
            <summary>{t("reference_quick_memo")}</summary>
            <form onSubmit={(e) => { e.preventDefault(); void saveMemo(); }}>
              <label htmlFor="reference-memo-title">{t("reference_memo_title")}</label>
              <input id="reference-memo-title" className="input" value={draft.title} disabled={saving} maxLength={512} onChange={(e) => { setSaved(false); setDraft({ ...draft, title: e.target.value }); }} />
              <label htmlFor="reference-memo-body">{t("reference_memo_body")}</label>
              <textarea id="reference-memo-body" className="textarea" rows={5} value={draft.body} disabled={saving} onChange={(e) => { setSaved(false); setDraft({ ...draft, body: e.target.value }); }} />
              <small className="muted">{t("reference_draft_hint")}</small>
              <button className="btn btn-primary" disabled={saving || !draft.body.trim()}>{saving ? t("write_saving") : t("reference_save_memo")}</button>
            </form>
          </details>
          {saved && <p role="status">{t("reference_memo_saved")}</p>}
          {filteredMemos.map((memo) => entry("memos", memo.id, memo.title || memo.body.slice(0, 30), <p>{memo.body}</p>))}
        </>}
        {!loading && ((tab === "people" && !filteredPeople.length) || (tab === "memos" && !filteredMemos.length)) && <p className="muted">{search ? t("write_search_empty") : t("reference_empty")}</p>}
      </div>
      <div className="reference-footer">
        {selected && pinAction(tab === "people" ? "person" : "memo", selected.id)}
        <Link to={`/novels/${novel.id}/${tab}`}>{t("reference_manage")}</Link>
      </div>
      </>}
    </aside>
  );
}
