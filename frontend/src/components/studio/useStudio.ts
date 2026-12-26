import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import axios from "axios";
import { useI18n } from "@/i18n";
import { apiErrorMessage, fetchDirectory, fetchNovels } from "@/api/client";
import { studioApi, StudioResponseError, type Scope, type StudioAction, type StudioOperation, type StudioPayload, type Thread, type ThreadSummary, type Turn } from "@/api/studio";
import { useAuth } from "@/context/AuthContext";
import { clearReviewThread } from "./reviewDraft";
import type { ChapterEntry, NovelListItem } from "@/types";

interface StudioQuote {
  userId: number;
  threadId: number | null;
  novelId: number;
  chapterId: number;
  selection: string;
  selectionStart: number;
  revision: string;
}

export interface DockProps {
  novelId: number;
  chapterId: number | null;
  threadId: string | null;
  selection: string;
  selectionStart?: number;
  onClearSelection: () => void;
  refreshFailed?: boolean;
  onRetryRefresh?: () => Promise<void>;
  beforeSend: () => Promise<string | undefined>;
  beforeApply: () => Promise<() => void>;
  onThread: (threadId: number | null) => void;
  onExpand: (threadId: number | null) => void;
  onChanged: (target: {novel_id: number; chapter_id?: number | null; kind: string}) => Promise<void>;
  onClose: () => void;
}

function idOf(raw: string | null) {
  return raw && /^\d+$/.test(raw) && Number.isSafeInteger(+raw) && +raw > 0 ? +raw : null;
}
function scopeOf(novel: number | null, chapter: number | null, others: number[] = []): Scope {
  return { novel_ids: novel ? [novel, ...others.filter(id => id !== novel)].slice(0, 20) : [], chapter_id: novel ? chapter : null };
}
function sameScope(a: Scope, b: Scope) {
  return a.chapter_id === b.chapter_id && a.novel_ids.join() === b.novel_ids.join();
}
function scopeSnapshot({ novel_ids, chapter_id }: Scope): Scope {
  return { novel_ids, chapter_id };
}
function getDraft(key: string): string {
  try { return sessionStorage.getItem(key) || ""; } catch { return ""; }
}
function setDraft(key: string, text: string) {
  try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch { /* tab storage unavailable */ }
}
function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, ch => {
    const n = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
    return (ch === "x" ? n : (n & 3) | 8).toString(16);
  });
}

export function useStudio(dock?: DockProps) {
  const { user } = useAuth();
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const nav = useNavigate();
  const routeId = idOf(dock ? dock.threadId : params.get("thread"));
  const novel = dock ? dock.novelId : idOf(params.get("novel"));
  const chapter = dock ? dock.chapterId : idOf(params.get("chapter"));
  const extras = dock ? "" : params.get("also") || "";
  const [thread, setThread] = useState<Thread | null>(null);
  const [scope, setScope] = useState<Scope>(scopeOf(novel, chapter));
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [books, setBooks] = useState<NovelListItem[]>([]);
  const [directory, setDirectory] = useState<ChapterEntry[]>([]);
  const [loading, setLoading] = useState(!!routeId);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState<Turn | null>(null);
  const [partial, setPartial] = useState("");
  const stream = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [failedTurn, setFailedTurn] = useState<Turn | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [directoryError, setDirectoryError] = useState(false);
  const [needsModel, setNeedsModel] = useState(false);
  const ticket = useRef(0);
  const retry = useRef<{scope: Scope; turn: Turn} | null>(null);
  const selected = useRef<number | null>(null);

  const latestDock = useRef(dock);
  latestDock.current = dock;
  const primary = scope.novel_ids[0];
  const transferred: StudioQuote | undefined = !dock ? location.state?.studioQuote : undefined;
  const quote = transferred && transferred.userId === user?.id && transferred.threadId === routeId &&
    transferred.novelId === primary && transferred.chapterId === scope.chapter_id ? transferred : undefined;
  const textKey = `inkmind:studio:${user?.id}:${routeId ? "t"+routeId : "draft-"+(novel || "idea")}`;
  const [text, setText] = useState(() => getDraft(textKey));
  const draft = useRef(text);
  const pending = sending?.message || thread?.pending_message;
  const locked = !!pending || loading || busy || !!dock?.refreshFailed;
  const activeBook = books.find(b => b.id === primary);
  const activeChapter = directory.find(c => c.id === scope.chapter_id);

  function editText(value: string) {
    draft.current = value;
    setText(value);
    setDraft(textKey, value);
  }
  useEffect(() => {
    draft.current = getDraft(textKey);
    setText(draft.current);
  }, [textKey]);
  useEffect(() => {
    return () => { ticket.current++; stream.current?.abort(); };
  }, []);
  useEffect(() => {
    let live = true;
    fetchNovels().then(rows => { if (live) setBooks(rows); }).catch(e => { if (live) setError(apiErrorMessage(e)); });
    studioApi.list().then(rows => { if (live) setThreads(rows); }).catch(e => { if (live) setError(apiErrorMessage(e)); });
    return () => { live = false; };
  }, [refresh]);
  useEffect(() => {
    let live = true;
    setDirectory([]);
    setDirectoryError(false);
    if (primary) fetchDirectory(primary).then(rows => { if (live) setDirectory(rows); })
      .catch(() => { if (live) setDirectoryError(true); });
    return () => { live = false; };
  }, [primary, refresh]);

  function remember(next: Thread) {
    selected.current = next.id;
    setThread(next);
    // The server can bind an open conversation to multiple mentioned books.
    if (next.novel_ids.length) setScope(prev => prev.novel_ids.length ? prev :
      { novel_ids: next.novel_ids, chapter_id: next.chapter_id });
    const { messages: _messages, ...summary } = next;
    setThreads(prev => [summary, ...prev.filter(row => row.id !== next.id)]);
  }
  function clearQuote() {
    retry.current = null;
    setFailedTurn(null);
    if (dock) dock.onClearSelection();
    else if (transferred) setParams(params, { replace: true, state: null });
  }
  function go(id: number | null, target?: Scope, replace = false, keepQuote = false) {
    if (dock) { dock.onThread(id); return; }
    const query = new URLSearchParams();
    if (id) query.set("thread", String(id));
    if (target?.novel_ids.length) query.set("novel", String(target.novel_ids[0]));
    if (target?.chapter_id) query.set("chapter", String(target.chapter_id));
    if (target && target.novel_ids.length > 1) query.set("also", target.novel_ids.slice(1).join(","));
    setParams(query, { replace, state: keepQuote && quote ? { studioQuote: { ...quote, threadId: id } } : null });
  }

  // A thread opened from a manuscript follows its live chapter. No entry in
  // the library is silently selected for a new, unbound conversation.
  useEffect(() => {
    if (selected.current === routeId && routeId) {
      if (novel) {
        if (retry.current && (retry.current.scope.chapter_id !== chapter || retry.current.scope.novel_ids[0] !== novel)) {
          retry.current = null;
          setFailedTurn(null);
          setNeedsModel(false);
          setError("");
        }
        setScope(prev => scopeOf(novel, chapter, prev.novel_ids));
      }
      return;
    }
    const current = ++ticket.current;
    stream.current?.abort();
    setPartial("");
    selected.current = null;
    setThread(null);
    setSending(null);
    setPreparing(false);
    setBusy(false);
    setNeedsModel(false);
    setError("");
    setFailedTurn(null);
    retry.current = null;
    const others = [...new Set(extras.split(",").map(idOf).filter((v): v is number => v !== null))].slice(0, 19);
    setScope(scopeOf(novel, chapter, others));
    setLoading(!!routeId);
    if (routeId) studioApi.get(routeId).then(next => {
      if (current !== ticket.current) return;
      remember(next);
      setScope(novel ? scopeOf(novel, chapter, next.novel_ids) : { novel_ids: next.novel_ids, chapter_id: next.chapter_id });
    }).catch(e => {
      if (current === ticket.current) setError(apiErrorMessage(e));
    }).finally(() => { if (current === ticket.current) setLoading(false); });
  }, [routeId, novel, chapter, extras]);

  // Rejoin an in-flight turn after reloading the tab or moving into the editor.
  useEffect(() => {
    if (!thread?.pending_message || sending || busy) return;
    let live = true;
    let timer: number;
    const poll = async () => {
      try {
        const next = await studioApi.get(thread.id);
        if (!live) return;
        if (next.pending_request_id !== thread.pending_request_id || !next.pending_message) {
          if (!next.pending_message && next.messages.length <= thread.messages.length) {
            if (!draft.current && thread.pending_message) editText(thread.pending_message);
            setError(t("studio_interrupted"));
          }
          remember(next);
          return;
        }
      } catch (e) {
        if (!live) return;
        setError(apiErrorMessage(e));
        if (axios.isAxiosError(e) && [401, 403, 404].includes(e.response?.status ?? 0)) return;
      }
      if (live) timer = window.setTimeout(poll, 1800);
    };
    timer = window.setTimeout(poll, 1200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [thread, sending, busy]);

  async function updateScope(next: Scope) {
    if (locked) return false;
    setError("");
    setFailedTurn(null);
    retry.current = null;
    if (!thread) {
      setScope(next);
      // Keep the URL and the unsent draft together across settings and reloads.
      if (!dock) {
        const key = `inkmind:studio:${user?.id}:draft-${next.novel_ids[0] || "idea"}`;
        if (text && key !== textKey && !getDraft(key)) { setDraft(key, text); editText(""); }
        go(null, next, true);
      }
      return true;
    }
    const stamp = ++ticket.current;
    setBusy(true);
    try {
      const updated = await studioApi.patch(thread.id, {...next, expected_scope: scopeSnapshot(thread)});
      if (stamp !== ticket.current) return false;
      remember(updated);
      setScope(next);
      if (!dock && (novel || quote)) go(thread.id, undefined, true);
      return true;
    } catch (e) {
      if (stamp === ticket.current) setError(apiErrorMessage(e));
      return false;
    } finally { if (stamp === ticket.current) setBusy(false); }
  }
  async function send(input: string, selection?: string, start?: number, preserveDraft = false) {
    const message = input.trim();
    if (!message || locked || (routeId && !thread)) return;
    const previous = retry.current;
    const turn: Turn = previous && sameScope(previous.scope, scope) && previous.turn.message === message &&
      previous.turn.selection === selection && previous.turn.selection_start === start
      ? previous.turn : { request_id: requestId(), message, selection, selection_start: start };
    retry.current = {scope, turn};
    const stamp = ++ticket.current;
    setError("");
    setFailedTurn(null);
    setNeedsModel(false);
    setSending(turn);
    setPartial("");
    // Keep the original draft in tab storage until saving, creating the thread
    // and updating its scope have all succeeded. Navigation can interrupt any await.
    setPreparing(true);
    let key = textKey;
    let dispatched = false;
    const chapterChanged = () => dock && (latestDock.current?.chapterId !== dock.chapterId ||
      latestDock.current?.novelId !== dock.novelId);
    try {
      const revision = dock ? await dock.beforeSend() : selection ? quote?.revision : undefined;
      if (stamp !== ticket.current) return;
      if (chapterChanged()) throw new Error(t("studio_chapter_changed"));
      let current = thread || await studioApi.create(scope);
      if (stamp !== ticket.current) return;
      if (chapterChanged()) throw new Error(t("studio_chapter_changed"));
      if (!sameScope(current, scope)) {
        current = await studioApi.patch(current.id, { ...scope, expected_scope: scopeSnapshot(current) });
      }
      if (stamp !== ticket.current) return;
      if (chapterChanged()) throw new Error(t("studio_chapter_changed"));
      remember(current);
      key = `inkmind:studio:${user?.id}:t${current.id}`;
      if (!preserveDraft) editText("");
      setPreparing(false);
      if (!thread) {
        setDraft(key, draft.current);
        setDraft(textKey, "");
        go(current.id, undefined, true, !!selection);
      }
      const controller = new AbortController();
      stream.current = controller;
      dispatched = true;
      const next = await studioApi.send(current.id, { ...turn, expected_scope: scopeSnapshot(scope),
        expected_revision: scope.chapter_id && scope.chapter_id === (dock?.chapterId ?? quote?.chapterId) ? revision : undefined },
        chunk => { if (stamp === ticket.current) setPartial(value => value + chunk); }, controller.signal);
      if (stamp === ticket.current) {
        remember(next);
        retry.current = null;
        if (quote && selection) go(current.id, undefined, true);
      }
    } catch (e) {
      if (stamp !== ticket.current) return;
      // A follow-up may already be typed. Never merge it into a retry.
      if (draft.current && (dispatched || preserveDraft)) setFailedTurn(turn);
      else {
        draft.current = input;
        setDraft(key, input);
        setText(input);
      }
      if (chapterChanged()) {
        retry.current = null;
        setError(t("studio_chapter_changed"));
        return;
      }
      setNeedsModel(e instanceof StudioResponseError && [400, 503, 502].includes(e.status ?? 0));
      setError(apiErrorMessage(e) || t("studio_interrupted"));
    } finally {
      if (stamp === ticket.current) {
        stream.current = null;
        setPreparing(false);
        setSending(null);
        setPartial("");
      }
    }
  }
  const retryFailed = failedTurn && retry.current && sameScope(retry.current.scope, scope) ?
    () => send(failedTurn.message, failedTurn.selection, failedTurn.selection_start, true) : undefined;
  async function cancel() {
    const id = sending?.request_id || thread?.pending_request_id;
    if (!thread || !id || busy) return;
    setBusy(true);
    const stamp = ticket.current;
    try {
      const next = await studioApi.cancel(thread.id, id);
      if (stamp !== ticket.current) return;
      ticket.current++;
      stream.current?.abort();
      setPartial("");
      remember(next);
      setSending(null);
      setBusy(false);
      retry.current = null;
      setError("");
      if (pending && !draft.current) editText(pending);
    } catch (e) { if (stamp === ticket.current) setError(apiErrorMessage(e)); }
    finally { if (stamp === ticket.current) setBusy(false); }
  }
  async function perform(action: StudioAction, operation: StudioOperation, payload?: StudioPayload) {
    if (!thread || locked) return false;
    const stamp = ++ticket.current;
    setBusy(true);
    setError("");
    try {
      const release = operation !== "dismiss" ? await dock?.beforeApply() : undefined;
      try {
        if (stamp !== ticket.current) return false;
        const next = await studioApi.action(thread.id, action.id, operation, payload);
        const updated = next.messages.flatMap(m => m.actions).find(a => a.id === action.id);
        if (stamp !== ticket.current) return false;
        remember(next);
        if (!dock) {
          setScope({ novel_ids: next.novel_ids, chapter_id: next.chapter_id });
          if (novel || quote) go(thread.id, undefined, true);
        }
        setRefresh(v => v + 1);
        if (operation !== "dismiss" && updated?.novel_id) {
          await latestDock.current?.onChanged({ novel_id: updated.novel_id, chapter_id: updated.chapter_id, kind: action.kind });
        }
        return true;
      } finally { release?.(); }
    } catch (e) {
      if (stamp === ticket.current) setError(apiErrorMessage(e));
      return false;
    } finally { if (stamp === ticket.current) setBusy(false); }
  }

  async function manage(row: ThreadSummary, title?: string) {
    if (title === undefined) {
      await studioApi.remove(row.id);
      if (user) clearReviewThread(user.id, row.id);
      setDraft(`inkmind:studio:${user?.id}:t${row.id}`, "");
      if (row.id === routeId) go(null);
      setThreads(prev => prev.filter(item => item.id !== row.id));
    } else {
      const next = await studioApi.patch(row.id, {title});
      if (row.id === routeId) remember(next);
      else setRefresh(v => v + 1);
    }
  }
  const openBook = (id: number, target?: number | null, withChat = false) => {
    const search = new URLSearchParams();
    if (target) search.set("chapter", String(target));
    if (thread) search.set("thread", String(thread.id));
    if (!withChat || window.matchMedia("(max-width: 899px)").matches) search.set("studio", "0");
    nav(`/novels/${id}/write?${search}`);
  };
  return { books, directory, directoryError, threads, thread, scope, activeBook, activeChapter, dock, routeId,
    text, editText, go, updateScope, send, cancel, perform, manage, openBook, pending, partial, locked, busy, preparing,
    quote, clearQuote,
    loading, error, needsModel, failedTurn, retryFailed, clearError: () => setError(""), reload: () => setRefresh(v => v + 1),
    canCancel: !!thread && !!(sending?.request_id || thread.pending_request_id) && !busy && !preparing,
  };
}

export type StudioState = ReturnType<typeof useStudio>;
