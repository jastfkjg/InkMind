import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { App, Button, Drawer, Dropdown, Input, Spin } from "antd";
import { CommentOutlined, ArrowDownOutlined, ArrowRightOutlined, ArrowUpOutlined, BookOutlined, CheckOutlined, CloseOutlined, DownOutlined,
  EditOutlined, FileTextOutlined, FormOutlined, FullscreenOutlined, HistoryOutlined,
  LoadingOutlined, MenuFoldOutlined, MenuUnfoldOutlined, PlusOutlined, ReadOutlined,
  StopOutlined, UndoOutlined, UserOutlined } from "@ant-design/icons";
import Markdown from "react-markdown";
import { Link } from "react-router-dom";
import { useI18n } from "@/i18n";
import { apiErrorMessage, createNovel } from "@/api/client";
import type { StudioAction, StudioLink } from "@/api/studio";
import { revisionExcerpt } from "@/utils/reviewPresentation";
import { ContextPicker, Preferences, StudioNavigation } from "./StudioNavigation";
import { proposalTitle, StudioReview } from "./StudioReview";
import { useStudio, type DockProps, type StudioState } from "./useStudio";
import "@/styles/studio.css";

// A book nib echoes the line weight of the application wordmark.
function Nib() {
  return <svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round">
    <path d="M4 27l4-15 12-5 5 5-5 12-16 3zM4 27l9-9M18 8l6 6m-3-6 4-4 3 3-4 4" />
    <circle cx="14.5" cy="16.5" r="2" />
  </svg>;
}

function SourceLink({ link, state }: { link: StudioLink; state: StudioState }) {
  const { t } = useI18n();
  const { dock, activeBook, scope } = state;
  const selected = activeBook?.id === link.novel_id && (!link.chapter_id || link.chapter_id === scope.chapter_id);
  const full = scope.novel_ids.length >= 20 && !scope.novel_ids.includes(link.novel_id);
  return <div className="studio-link-row">
    <button title={link.title} onClick={() => state.openBook(link.novel_id, link.chapter_id)}>
      {link.chapter_id ? <FileTextOutlined /> : <BookOutlined />}<span>{link.title}</span><ArrowRightOutlined />
    </button>
    {!dock && <button aria-pressed={selected} disabled={state.locked || selected || full} title={full ? t("studio_scope_limit") : undefined} onClick={() => state.updateScope({
      novel_ids: [link.novel_id, ...scope.novel_ids.filter(id => id !== link.novel_id)].slice(0, 20),
      chapter_id: link.chapter_id ?? null,
    })}>{selected ? <CheckOutlined /> : <PlusOutlined />}{t(selected ? "studio_primary" : "studio_choose")}</button>}
  </div>;
}

function Proposal({ action, state, inspect }: { action: StudioAction; state: StudioState; inspect: () => void }) {
  const { modal } = App.useApp();
  const { t } = useI18n();
  const { kind, payload, status, novel_id, chapter_id } = action;
  const book = state.books.find(b => b.id === novel_id);
  const original = action.before?.content;
  const excerpt = useMemo(() => kind === "revise_chapter" && original != null && payload.content != null
    ? revisionExcerpt(original, payload.content) : null, [kind, original, payload.content]);
  const detail = (!excerpt && payload.content) || payload.outline || payload.profile || payload.body || payload.summary ||
    payload.background || payload.writing_style || payload.chapters?.[0]?.content;
  const open = novel_id && !["archive_novel","delete_chapter"].includes(kind) && status === "applied";
  const changes = ["archive_novel", "unarchive_novel", "delete_chapter"].includes(kind);
  const material = kind === "create_character" ? "people" : kind === "create_memo" ? "memos" : null;
  function undo() {
    modal.confirm({title: t("studio_undo_confirm"),
      content: kind === "create_novel" ? t("studio_undo_book") : proposalTitle(action),
      okText: t("studio_undo"), cancelText: t("common_cancel"), onOk: () => state.perform(action, "undo")});
  }
  return <div className={"studio-proposal is-" + status}>
    <small>{t("studio_" + kind)}{book && kind !== "create_novel" && " · " + book.title}
      {!!payload.characters?.length && ` · ${t("studio_people")} ${payload.characters.length}`}
      {!!payload.chapters?.length && ` · ${t("studio_opening")} ${payload.chapters.length}`}
      {" · " + t("studio_" + status)}</small>
    <button onClick={inspect} className="studio-preview">
      {proposalTitle(action) && <strong>{proposalTitle(action)}</strong>}
      {excerpt?.length ? <span className="studio-excerpt">{excerpt.map((run, i) =>
        run.kind === "same" ? run.text.replace(/\s+/g, " ") : run.kind === "remove" ?
          <del key={i}>{run.text}</del> : <ins key={i}>{run.text}</ins>)}</span>
        : detail && <span>{detail.slice(0, 190)}</span>}
    </button>
    <div className="studio-actions">
      {status === "pending" ?
        <Button type="primary" disabled={state.locked} onClick={inspect}>{t(changes ? "studio_review_change" : "studio_review")}<ArrowRightOutlined aria-hidden="true" /></Button>
        : <Button type="text" onClick={inspect}>{t("studio_same")}</Button>}
      {status === "applied" && <>
        {open && (material && !state.dock ?
          <Link to={`/novels/${novel_id}/${material}`} state={{ studioThread: state.thread?.id }}>{t("nav_" + material)}</Link> :
          <Button onClick={() => state.openBook(novel_id!, chapter_id, !state.dock)}>{t("studio_writing")}</Button>)}
        <Button disabled={state.locked} type="text" onClick={undo} icon={<UndoOutlined />}>{t("studio_undo")}</Button>
      </>}
    </div>
  </div>;
}

const Reply = memo(function Reply({ content }: { content: string }) {
  return <div className="studio-markdown">
    <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>{content}</Markdown>
  </div>;
});

function Waiting({ pending, partial }: {pending: string; partial: string}) {
  const { t } = useI18n();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, []);
  return <>
    <div className="studio-ask">{pending}</div>
    {partial && <div className="studio-answer studio-live" aria-busy>
      <div className="studio-signature"><Nib />InkMind</div>
      <Reply content={partial} />
    </div>}
    <div className="studio-wait" role="status"><LoadingOutlined />{t(slow ? "studio_wait" : "studio_sending")}</div>
  </>;
}

const prompts = {
  idea: <FormOutlined />, list: <BookOutlined />, build: <UserOutlined />, catalog: <ReadOutlined />,
  extend: <EditOutlined />, after: <FormOutlined />, next: <PlusOutlined />, rewrite: <EditOutlined />, compare: <ReadOutlined />,
};
type Prompt = keyof typeof prompts;
export default function Conversation({ dock }: { dock?: DockProps }) {
  const state = useStudio(dock);
  const { t } = useI18n();
  const { message, modal } = App.useApp();
  const { thread, scope, activeBook, activeChapter, locked, pending } = state;
  const [menu, setMenu] = useState<"context" | "prefs" | "history" | null>(null);
  const [hideRail, setHideRail] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const input = useRef<import("react").ComponentRef<typeof Input.TextArea>>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const streaming = useRef<number>();
  const [showLatest, setShowLatest] = useState(false);
  const selection = (dock?.selection || state.quote?.selection) || undefined;
  const tooLong = (selection?.length || 0) > 12000;
  const empty = !thread?.messages.length && !pending;
  const review = reviewId && thread?.messages.flatMap(m => m.actions).find(a => a.id === reviewId);
  const active = scope.novel_ids[0];
  const extra = scope.novel_ids.length - 1;
  const shortName = activeBook?.title || t(active ? "studio_missing" : "studio_scope");
  const target = shortName + (extra > 0 ? " +" + extra : "");
  const promptKeys: Prompt[] = selection ? ["rewrite", "after"] : extra > 0 ? ["compare", "catalog", "next"]
    : active ? [...(activeChapter ? ["extend" as const] : []), "next", "catalog"] : ["idea", "build", "list"];

  useEffect(() => { setReviewId(null); setShowLatest(false); }, [state.routeId]);
  useLayoutEffect(() => {
    const box = log.current;
    const finished = !pending && thread && streaming.current === thread.id;
    streaming.current = pending ? thread?.id : undefined;
    if (!box) return;
    // If the author scrolled back during generation, leave them there.
    if (finished && !follow.current) {
      setShowLatest(box.scrollHeight - box.clientHeight - box.scrollTop > 54);
      return;
    }
    if (!pending && thread?.messages.length) {
      const last = box.querySelector<HTMLElement>(".studio-turn:last-child");
      box.scrollTop = last ? last.offsetTop - 12 : box.scrollHeight;
      // Avoid leaving the last line of a review button behind the composer.
      if (box.scrollHeight - box.clientHeight - box.scrollTop < 56) box.scrollTop = box.scrollHeight;
    } else {
      box.scrollTop = box.scrollHeight;
      follow.current = true;
    }
    setShowLatest(box.scrollHeight - box.clientHeight - box.scrollTop > 160);
  }, [thread?.id, thread?.messages.length, pending]);
  useLayoutEffect(() => {
    const box = log.current;
    if (box && state.partial && follow.current) box.scrollTop = box.scrollHeight;
  }, [state.partial]);

  const close = () => setMenu(null);
  function prefill(text: string) {
    state.editText(text);
    requestAnimationFrame(() => input.current?.focus({cursor: "end"}));
  }
  function send(value: string) {
    if (tooLong || locked || !value.trim()) return;
    void state.send(value, selection, selection ? (dock?.selectionStart ?? state.quote?.selectionStart) : undefined);
  }
  function start() {
    state.clearError();
    if (!state.routeId && !active && state.text.trim()) {
      modal.confirm({ title: t("studio_clear_prompt"), okText: t("studio_new"), cancelText: t("common_cancel"),
        onOk: () => { state.editText(""); input.current?.focus(); } });
      return;
    }
    state.go(null);
    requestAnimationFrame(() => input.current?.focus());
  }
  async function write() {
    if (activeBook) {
      state.openBook(activeBook.id, scope.chapter_id || activeBook.last_chapter_id);
      return;
    }
    if (starting || active) return;
    setStarting(true);
    try {
      const book = await createNovel({ title: t("dashboard_untitled"), create_first_chapter: true });
      state.openBook(book.id);
    } catch (e) { message.error(apiErrorMessage(e)); }
    finally { setStarting(false); }
  }
  const navProps = { state, close, start, preferences: () => setMenu("prefs") };
  const chips = <div className="studio-starters">
    {promptKeys.map(key => <button key={key} disabled={locked} onClick={() => {
      const prompt = t("studio_" + key + "_prompt");
      if (state.text.trim()) prefill(state.text + "\n" + prompt);
      else if (key === "list" || key === "catalog") send(prompt);
      else prefill(prompt);
    }}>{prompts[key]}{t("studio_" + key)}</button>)}
  </div>;
  const composer = <div className="studio-input-area">
    {dock?.refreshFailed && <div role="alert" className="studio-error">
      <div>{t("studio_refresh_failed")}</div>
      <Button size="small" loading={reloading} onClick={async () => {
        setReloading(true);
        try { await dock.onRetryRefresh?.(); } finally { setReloading(false); }
      }}>{t("studio_reload")}</Button>
    </div>}
    {state.error && <div className="studio-error" role="alert">
      <div>{state.error}
        {state.failedTurn && <details><summary>{t("studio_unsent")}</summary>{state.failedTurn.message}</details>}
      </div>
      {state.needsModel && <Link to="/settings">{t("studio_no_model")}</Link>}
      {!locked && (state.failedTurn ? state.retryFailed && <button onClick={state.retryFailed}>{t("studio_again")}</button> :
        state.text.trim() && <button onClick={() => send(state.text)}>{t("studio_again")}</button>)}
      <button aria-label={t("common_close")} onClick={state.clearError}><CloseOutlined /></button>
    </div>}
    {!!state.routeId && !thread && !state.loading ? <Button onClick={start}>{t("studio_new")}</Button> :
    <div className="studio-composer">
      {selection && <div className="studio-quote">
        <span title={selection}>{t("studio_selection")} · {selection.slice(0, 90)}</span>
        <button disabled={!!pending} onClick={state.clearQuote} aria-label={t("studio_remove")}><CloseOutlined /></button>
      </div>}
      {selection && !empty && !pending && !state.text && chips}
      {tooLong && <div role="alert" className="studio-error">{t("studio_retry_selection")}</div>}
      <Input.TextArea ref={input} variant="borderless" readOnly={state.preparing} value={state.preparing ? "" : state.text} maxLength={30000} autoSize={{ minRows: empty && !dock ? 3 : 2, maxRows: dock ? 5 : 9 }}
        aria-label={t("studio_chat")} placeholder={t(active ? "studio_in_book" : empty ? "studio_placeholder" : "studio_follow")}
        onChange={e => state.editText(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault(); send(state.text);
          }
        }} />
      <div className="studio-input-actions">
        {dock ? <span className="studio-target" title={activeChapter?.title || shortName}>
          <BookOutlined /><span>{activeChapter?.title || shortName}</span>
        </span> : <>
          <button className="studio-target" disabled={locked} onClick={() => { state.clearError(); setMenu("context"); }}
            aria-label={t("studio_scope")} title={target}><BookOutlined /><span>{target}</span><DownOutlined /></button>
          {active && state.directory.length > 0 && <Dropdown trigger={["click"]} disabled={locked} menu={{
            selectedKeys: [String(scope.chapter_id || 0)], onClick: ({ key }) => state.updateScope({...scope, chapter_id: Number(key) || null}),
            items: [{key:"0",label:t("studio_no_chapter")}, ...state.directory.map((ch,i) => ({
              key: String(ch.id), label: t("studio_chapter_num").replace("{n}",String(i+1)) + "  " + ch.title,
            }))], style: {maxHeight:"45dvh",overflowY:"auto",maxWidth:"min(380px,80vw)"},
          }}>
            <button className="studio-target" aria-label={t("studio_chapter")}><FileTextOutlined /><span>{activeChapter?.title || t("studio_chapter")}</span><DownOutlined /></button>
          </Dropdown>}
        </>}
        {pending ? <button className="studio-send" aria-label={t("studio_stop")} title={t("studio_stop")} disabled={!state.canCancel}
          onClick={state.cancel}><StopOutlined /></button> :
          <button className="studio-send" aria-label={t("studio_act")} title={t("studio_act")}
            disabled={locked || !state.text.trim() || tooLong} onClick={() => send(state.text)}><ArrowUpOutlined /></button>}
      </div>
    </div>}
    {state.directoryError && <div className="studio-error" role="alert">{t("studio_directory_error")}
      <button onClick={state.reload}>{t("studio_again")}</button></div>}
    {empty && !dock && chips}
    {!empty && !dock && <div className="studio-footnote">{t("studio_disclose")}</div>}
  </div>;

  return <div className={dock ? "studio-space is-docked" : "studio-space" + (hideRail ? " is-collapsed" : "")}>
    {!dock && !hideRail && <aside className="studio-side"><StudioNavigation {...navProps} /></aside>}
    <div className="studio-conversation">
      <div className="studio-top">
        {!dock && <>
          <button className="studio-collapse" aria-label={t("studio_history_menu")} aria-expanded={!hideRail}
            onClick={() => setHideRail(v => !v)}>{hideRail ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}</button>
          <button className="studio-mobile" aria-label={t("studio_history_menu")} onClick={() => setMenu("history")}><HistoryOutlined /></button>
        </>}
        <strong title={thread?.title}>{dock ? t("studio_chat") : thread?.title || (active && activeBook?.title)}</strong>
        {dock ? <>
          <button aria-label={t("studio_history_menu")} title={t("studio_history_menu")} onClick={() => setMenu("history")}><HistoryOutlined /></button>
          <button aria-label={t("studio_expand")} title={t("studio_expand")} disabled={state.busy} onClick={() => dock.onExpand(thread?.id || null)}><FullscreenOutlined /></button>
          <button aria-label={t("common_close")} disabled={state.busy} onClick={dock.onClose}><CloseOutlined /></button>
        </> : <>
          <button className={hideRail ? "" : "studio-mobile"} disabled={state.busy} onClick={start} aria-label={t("studio_new")}><FormOutlined /></button>
          {activeBook && thread && <button className="studio-coedit" disabled={state.busy} onClick={() => state.openBook(activeBook.id, scope.chapter_id || activeBook.last_chapter_id, true)}><CommentOutlined aria-hidden />{t("studio_coedit")}</button>}
          <button className="studio-write" onClick={write} disabled={state.busy || starting || (!!active && !activeBook)}>
            {starting ? <LoadingOutlined aria-hidden /> : <EditOutlined aria-hidden />}{t(active ? "studio_manual" : "studio_blank_book")}
          </button>
        </>}
      </div>
      {state.loading ? <div className="studio-loading"><Spin /></div> : empty ? <div className="studio-empty">
        {dock ? <div className="studio-dock-start"><Nib /><h2>{activeChapter?.title || shortName}</h2>{chips}</div> :
          <h1><Nib />{activeBook ? <span>{t("studio_continue")}《{activeBook.title}》</span> : t("studio_hello")}</h1>}
        {composer}
      </div> : <>
        <div className="studio-log" ref={log} role="log" aria-label={t("studio_chat")} aria-live="polite"
          onScroll={({ currentTarget: box }) => {
            const remaining = box.scrollHeight - box.clientHeight - box.scrollTop;
            follow.current = remaining < 54;
            setShowLatest(remaining > 160);
          }}>
          <div>
            {thread?.messages.map(m => <div key={m.id} className="studio-turn">
              {m.role === "user" ? <div className="studio-ask">{m.content}</div> :
                <div className="studio-answer">
                  <div className="studio-signature"><Nib />InkMind</div>
                  <Reply content={m.content} />
                  {!!m.links?.length && <div className="studio-links">{m.links.map((link,i) =>
                    <SourceLink key={i} link={link} state={state} />)}
                    {!dock && !m.actions.length && m.links.every(link => !link.chapter_id) &&
                      <button onClick={() => setMenu("context")} disabled={locked}><BookOutlined />{t("studio_show_library")}</button>}
                  </div>}
                  {m.actions.map(action => <Proposal key={action.id} action={action} state={state}
                    inspect={() => { state.clearError(); setReviewId(action.id); }} />)}
                  {!!m.sources?.length && <details className="studio-sources"><summary>{t("studio_context")} · {m.sources.length}</summary>
                    {m.sources.map((item,i) => <div key={i}>{item}</div>)}</details>}
                </div>}
            </div>)}
            {pending && <Waiting pending={pending} partial={state.partial} />}
          </div>
        </div>
        {showLatest && <div className="studio-jump">
          <button type="button" title={t("studio_latest")} aria-label={t("studio_latest")}
            onClick={() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }}><ArrowDownOutlined /></button>
        </div>}
        {composer}
      </>}
    </div>
    {menu === "context" && <ContextPicker state={state} close={close} />}
    {menu === "prefs" && <Preferences close={close} />}
    {menu === "history" && <Drawer open placement="left" size={288} onClose={close}
      title={t("studio_history_menu")} className="paper-ui studio-history">
      <StudioNavigation {...navProps} />
    </Drawer>}
    {review && <StudioReview key={review.id} action={review} state={state} close={() => setReviewId(null)}
      refine={() => {
        setReviewId(null);
        prefill(t("studio_new_draft").replace("{name}", proposalTitle(review) || t("studio_" + review.kind)) + state.text);
      }} />}
  </div>;
}
