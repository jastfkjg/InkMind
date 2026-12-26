import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Drawer, Input, Segmented } from "antd";
import { CheckOutlined, DeleteOutlined, DownOutlined, PlusOutlined, UpOutlined } from "@ant-design/icons";
import type { StudioAction, StudioChapter, StudioCharacter, StudioPayload } from "@/api/studio";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";
import { reviewedContent, reviewSegments, type ReviewSegment } from "@/utils/previewReview";
import { reviewRuns, needsSeparateComparison } from "@/utils/reviewPresentation";
import { reviewDraftStore } from "./reviewDraft";
import type { StudioState } from "./useStudio";

const noFields = ["archive_novel", "unarchive_novel", "delete_chapter"];
export function proposalTitle(action: StudioAction) {
  const { payload, before } = action;
  return payload.title || payload.name || before?.title;
}

function Comparison({ segments, active, keep, onChange, locked }: {
  segments: ReviewSegment[]; active: number | undefined; keep: Set<number>; locked: boolean;
  onChange: (value: string, keep: Set<number>) => void;
}) {
  const { t } = useI18n();
  function choose(index: number, accept: boolean) {
    const next = new Set(keep);
    if (accept) next.delete(index); else next.add(index);
    onChange(reviewedContent(segments, next), next);
  }
  return <div className="studio-comparison">
    {segments.map((part, i) => {
      if (!part.changed) return <span key={i}>{part.after}</span>;
      // The block supplies visual separation. Keep the line breaks in the
      // underlying segments, including any blank lines the author chose.
      const before = part.before.replace(/[\r\n]+$/, "");
      const after = part.after.replace(/[\r\n]+$/, "");
      const runs = reviewRuns({ ...part, before, after });
      return <div className={i === active ? "studio-change is-current" : "studio-change"} key={i}>
        {keep.has(i) ? before : runs && !needsSeparateComparison(runs) ?
          runs.map((run, n) => run.kind === "same" ? run.text : run.kind === "remove" ?
            <del key={n}>{run.text}</del> : <ins key={n}>{run.text}</ins>) :
          <><del>{before}</del><ins>{after}</ins></>}
        {before === after && <small>{t("review_whitespace")}</small>}
        <div>
          <Button size="small" disabled={locked} aria-pressed={keep.has(i)} onClick={() => choose(i, false)}>{t("inline_keep")}</Button>
          <Button size="small" disabled={locked} aria-pressed={!keep.has(i)} onClick={() => choose(i, true)}>{t("inline_take")}</Button>
        </div>
      </div>;
    })}
  </div>;
}

export function StudioReview({ action, state, close, refine }: {
  action: StudioAction; state: StudioState; close: () => void; refine: () => void;
}) {
  const { modal } = App.useApp();
  const { t } = useI18n();
  const { user } = useAuth();
  const { kind, before, status } = action;
  const store = useMemo(() => reviewDraftStore(user?.id, state.thread?.id, action), [user?.id, state.thread?.id, action]);
  const [restored] = useState(store.read);
  const [draft, set] = useState<StudioPayload>(restored?.draft ?? action.payload);
  const [section, setSection] = useState(restored?.section ?? "planning");
  const [view, setView] = useState(restored?.view ??
    (kind === "revise_chapter" && draft.content != null && status === "pending" ? "diff" : "draft"));
  const [proposal, setProposal] = useState(restored?.proposal ?? action.payload.content);
  const [keep, setKeep] = useState(() => restored?.keep ?? new Set<number>());
  const [storageFailed, setStorageFailed] = useState(false);
  const [position, setPosition] = useState(restored?.position ?? 0);
  const navigation = useRef<HTMLDivElement>(null);
  const [invalid, setInvalid] = useState(false);
  const book = state.books.find(b => b.id === action.novel_id);
  const locked = status !== "pending" || state.busy;
  const chapters = draft.chapters || [];
  const cast = draft.characters || [];
  const creating = kind === "create_novel";
  const modifying = kind === "update_novel";
  const revise = kind === "revise_chapter";
  const append = kind === "append_chapter";
  const confirm = creating ? "studio_save_book" : noFields.includes(kind) ? "studio_" + kind : "studio_apply";
  const heading = proposalTitle(action);
  const dirty = useMemo(() => status === "pending" && draft !== action.payload &&
    JSON.stringify(draft) !== JSON.stringify(action.payload), [status, draft, action.payload]);
  useLayoutEffect(() => {
    if (dirty) setStorageFailed(!store.write({ draft, proposal, keep, section, view, position }));
    else {
      store.clear();
      setStorageFailed(false);
    }
  }, [dirty, draft, proposal, keep, section, view, position, store]);
  useEffect(() => {
    if (!storageFailed) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [storageFailed]);

  const segments = useMemo(() => view === "diff" && proposal != null ?
    reviewSegments(before?.content ?? "", proposal) : [], [before?.content, proposal, view]);
  const changes = useMemo(() => {
    // Include changes above the prose so an automatic jump cannot conceal a rename.
    const entries: Array<"title" | "summary" | number> = [];
    if (view !== "diff") return entries;
    for (const field of ["title", "summary"] as const) {
      if (action.payload[field] != null && action.payload[field] !== before?.[field]) entries.push(field);
    }
    segments.forEach((part, index) => { if (part.changed) entries.push(index); });
    return entries;
  }, [view, action.payload, before, segments]);
  const current = Math.min(position, Math.max(0, changes.length - 1));
  const active = changes[current];
  const locate = useCallback(() => {
    const nav = navigation.current;
    const body = nav?.closest<HTMLElement>(".ant-drawer-body");
    if (!nav || !body) return;
    const target = body.querySelector<HTMLElement>(".studio-change.is-current");
    body.scrollTop = target ?
      target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - nav.offsetHeight - 24 : 0;
  }, []);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(locate);
    return () => cancelAnimationFrame(frame);
  }, [locate, view, section, current]);

  function leave(next: () => void | Promise<void>, dismiss = false) {
    if (state.busy) return;
    if (dirty) {
      modal.confirm({ title: t("studio_discard_confirm"), onOk: () => {
        // A failed dismissal should keep the local edits available for retry.
        if (!dismiss) store.clear();
        return next();
      }, okText: t("write_discard_and_continue"), okType: "danger", cancelText: t("common_cancel") });
    } else next();
  }
  function field(label: string, value: string | undefined, update: (text: string) => void, rows = 1, max = 200000) {
    const highlighted = (active === "title" && label === "write_chapter_title") || (active === "summary" && label === "studio_summary");
    return <label className={"studio-field" + (highlighted ? " studio-change is-current" : "")}>
      <span>{t(label)}</span>
      {rows === 1 ? <Input value={value ?? ""} onChange={e => update(e.target.value)} maxLength={max} readOnly={locked} /> :
        <Input.TextArea autoSize={{ minRows: rows }} value={value ?? ""} className={rows >= 7 ? "studio-prose" : ""}
          onChange={e => update(e.target.value)} maxLength={max} readOnly={locked} />}
    </label>;
  }
  function chapterMeta(row: Partial<StudioChapter>, update: (fields: Partial<StudioChapter>) => void) {
    return <>
      {(!append && !revise || row.title != null) && field("write_chapter_title", row.title, title => update({ title }), 1, 512)}
      {revise && row.title != null && before?.title && row.title !== before.title &&
        <p className="studio-previous">{t("studio_saved_before")} · {before.title}</p>}
      {(!append && !revise || row.summary != null) && field("studio_summary", row.summary, summary => update({ summary }), 2)}
      {revise && row.summary != null && before?.summary && row.summary !== before.summary &&
        <p className="studio-previous">{t("studio_saved_before")} · {before.summary}</p>}
    </>;
  }
  function chapter(row: Partial<StudioChapter>, update: (fields: Partial<StudioChapter>) => void) {
    return <>
      {chapterMeta(row, update)}
      {append && before?.content && <div className="studio-preceding">…{before.content.slice(-300)}</div>}
      {(!revise || row.content != null) && field(append ? "studio_append_here" : "studio_manuscript", row.content,
        content => {
          if (revise) { setProposal(content); setKeep(new Set()); setPosition(0); }
          update({ content });
        }, 8, revise ? Math.max(200000, (before?.content?.length || 0) + 12000) : 200000)}
    </>;
  }
  function character(row: Partial<StudioCharacter>, update: (fields: Partial<StudioCharacter>) => void) {
    return <>
      {field("studio_name", row.name, name => update({ name }), 1, 256)}
      {field("studio_profile", row.profile, profile => update({ profile }), 4)}
      {field("studio_notes", row.notes, notes => update({ notes }), 2)}
    </>;
  }
  async function apply() {
    if ((creating && (!draft.title?.trim() || cast.some(c => !c.name.trim()))) ||
        (modifying && draft.title != null && !draft.title.trim()) ||
        (kind === "create_character" && !draft.name?.trim()) ||
        (kind === "create_memo" && !draft.body?.trim()) ||
        ((append || (revise && draft.content != null)) && !draft.content?.trim())) {
      if (creating) setSection(draft.title?.trim() ? "people" : "planning");
      if (revise || append) setView("draft");
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (await state.perform(action, "apply", draft)) { store.clear(); close(); }
  }
  const controls = <div className="studio-review-actions">
    {status === "pending" ? <>
      {!noFields.includes(kind) && <Button type="text" onClick={() => leave(refine)} disabled={state.busy}>{t("studio_refine")}</Button>}
      <Button disabled={state.locked} onClick={() => leave(async () => {
        if (await state.perform(action, "dismiss")) { store.clear(); close(); }
      }, true)}>{t("studio_dismiss")}</Button>
      <Button type="primary" danger={kind === "delete_chapter"} disabled={state.locked} loading={state.busy}
        icon={<CheckOutlined aria-hidden />} onClick={apply}>{t(confirm)}</Button>
    </> : <Button onClick={close}>{t("common_close")}</Button>}
  </div>;
  return <Drawer open onClose={() => leave(close)} size="min(720px, 100vw)" className="studio-review paper-ui"
    afterOpenChange={open => { if (open) locate(); }}
    title={<div className="studio-review-title">{t("studio_" + kind)}
      <small>{[book?.title, before?.title && before.title !== book?.title ? before.title : undefined].filter(Boolean).join(" · ")}</small>
      {restored && dirty && <small role="status" className="studio-recovered">{t("studio_recovered")}</small>}
    </div>} footer={<>
      {storageFailed && <div className="studio-recovery-failed" role="alert">{t("studio_recovery_failed")}</div>}
      {(state.error || invalid) && <Alert type="error" role="alert" title={invalid ? t("studio_required") : state.error} />}
      {controls}
    </>}>
    {noFields.includes(kind) ? <>
      <h2>{heading || book?.title}</h2>
      <p>{t(kind === "archive_novel" ? "studio_archive_hint" : kind === "delete_chapter" ? "studio_delete_hint" : "studio_undo_hint")}</p>
      {before?.content && <div className="studio-preceding">{before.content}</div>}
    </> : creating || modifying ? <>
      {creating && <div className="studio-review-nav is-book" ref={navigation}><Segmented block value={section} onChange={value => setSection(String(value))}
        options={["planning", "people", "opening"].map((value, i) => ({
          label: t("studio_" + value) + (i ? " " + (i === 1 ? cast.length : chapters.length) : ""), value,
        }))} /></div>}
      {section === "planning" && <>
        {(["title", "genre", "background", "writing_style", "outline"] as const).map((key, i) =>
          (creating || draft[key] != null) && <div key={key}>
            {field(["novel_title", "novel_genre", "studio_background", "studio_style", "studio_outline"][i], draft[key],
              value => set({ ...draft, [key]: value }), [1,1,3,2,7][i], [512,128][i])}
            {modifying && key !== "outline" && before?.[key] && <p className="studio-previous">{t("studio_saved_before")} · {before[key]}</p>}
          </div>)}
      </>}
      {section === "people" && <>
        {cast.map((row, index) => <section key={index}>
          {character(row, patch => set({ ...draft, characters: cast.map((p, i) => i === index ? {...p, ...patch} : p) }))}
          {!locked && <Button type="text" icon={<DeleteOutlined />} onClick={() => set({ ...draft, characters: cast.filter((_, i) => i !== index) })}>{t("studio_remove")}</Button>}
        </section>)}
        {!locked && cast.length < 100 && <Button icon={<PlusOutlined />} onClick={() => set({ ...draft, characters: [...cast, { name: "", profile: "" }] })}>{t("studio_create_character")}</Button>}
      </>}
      {section === "opening" && <>
        {chapters.map((row, index) => <section key={index}>
          {chapter(row, patch => set({ ...draft, chapters: chapters.map((ch, i) => i === index ? {...ch, ...patch} : ch) }))}
          {!locked && <Button type="text" icon={<DeleteOutlined />} onClick={() => set({ ...draft, chapters: chapters.filter((_, i) => i !== index) })}>{t("studio_remove")}</Button>}
        </section>)}
        {!locked && chapters.length < 50 && <Button icon={<PlusOutlined />} onClick={() => set({ ...draft, chapters: [...chapters, { title: "", content: "", summary: "" }] })}>{t("studio_create_chapter")}</Button>}
      </>}
    </> : kind === "create_character" ? character(draft, patch => set({ ...draft, ...patch })) :
      kind === "create_memo" ? <>
        {field("studio_title", draft.title, title => set({ ...draft, title }), 1, 512)}
        {field("studio_body", draft.body, body => set({ ...draft, body }), 8)}
      </> : <>
        {(revise || append) && <div className="studio-review-nav" ref={navigation}>
          <Segmented value={view} onChange={key => setView(String(key))} options={
            ["original", ...(revise && draft.content != null && status === "pending" ? ["diff"] : []), "draft"].map(value => ({value, label: t("studio_" + value)}))
          } />
          {view === "diff" && <div className="studio-change-nav">
            {changes.length === 0 ? <span>{t("studio_no_changes")}</span> : <>
              <Button type="text" size="small" disabled={current <= 0} onClick={() => setPosition(current - 1)}
                title={t("studio_previous_change")} aria-label={t("studio_previous_change")} icon={<UpOutlined aria-hidden />} />
              <Button type="text" size="small" className="studio-change-count" title={t("studio_locate_change")} onClick={locate}>
                {t("studio_change_count").replace("{current}", String(current + 1)).replace("{total}", String(changes.length))}
              </Button>
              <Button type="text" size="small" disabled={current >= changes.length - 1} onClick={() => setPosition(current + 1)}
                title={t("studio_next_change")} aria-label={t("studio_next_change")} icon={<DownOutlined aria-hidden />} />
            </>}
          </div>}
        </div>}
        {view === "original" && <div className="studio-preceding">{before?.title}<p>{before?.summary}</p>{before?.content}</div>}
        {view === "draft" && chapter(draft, patch => set({ ...draft, ...patch }))}
        {view === "diff" && proposal != null && <>
          {chapterMeta(draft, patch => set({ ...draft, ...patch }))}
          <Comparison segments={segments} active={typeof active === "number" ? active : undefined} keep={keep} locked={locked}
            onChange={(content, kept) => { setKeep(kept); set({ ...draft, content }); }} />
        </>}
      </>}
  </Drawer>;
}
