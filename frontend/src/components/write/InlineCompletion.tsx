import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CheckOutlined, CloseOutlined, LoadingOutlined, RedoOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { isAxiosError } from "axios";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { inlineKey, inlineText, inlineWindow, type InlineMode } from "@/utils/inlineCompletion";
import "@/styles/inline-completion.css";

type Options = {
  textarea: RefObject<HTMLTextAreaElement>;
  novelId: number;
  chapterId: number | null;
  userId?: number;
  provider: string | null;
  enabled: boolean;
  content: string;
  setContent: (next: string) => void;
};

type Candidate = { original: string; cursor: number; variation: number; text: string };
type View = { kind: "ready"; candidate: Candidate } | { kind: "waiting" } | { kind: "notice"; key: string };
type State = ReturnType<typeof useInlineCompletion>;

function readMode(key: string): InlineMode {
  try {
    const value = localStorage.getItem(key);
    if (value === "auto" || value === "off") return value;
  } catch { /* A blocked preference store must never opt into automatic requests. */ }
  return "manual";
}

function sameCursor(node: HTMLTextAreaElement, draft: Candidate) {
  return node.isConnected && !node.readOnly && document.activeElement === node &&
    node.selectionStart === draft.cursor && node.selectionEnd === draft.cursor && node.value === draft.original;
}

export function useInlineCompletion(options: Options) {
  const { textarea, userId, novelId, chapterId, provider, enabled, content, setContent } = options;
  const key = `inkmind_inline_mode:${userId ?? "guest"}`;
  const [preference, setPreference] = useState(() => ({ key, mode: readMode(key) }));
  const mode = preference.key === key ? preference.mode : readMode(key);
  const active = enabled && mode !== "off";
  const [view, setView] = useState<View | null>(null);
  const timer = useRef<number>();
  const autoAfter = useRef(0);
  const composing = useRef(false);
  const applying = useRef(false);
  const current = useRef<Candidate | null>(null);
  const request = useRef<AbortController | null>(null);

  const dismiss = useCallback(() => {
    window.clearTimeout(timer.current);
    current.current = null;
    request.current?.abort();
    request.current = null;
    setView(null);
  }, []);

  const notice = useCallback((message: string) => {
    dismiss();
    setView({ kind: "notice", key: message });
    timer.current = window.setTimeout(dismiss, 4000);
  }, [dismiss]);

  const suggest = useCallback(async (action: "auto" | "manual" | "alternate" = "manual") => {
    const node = textarea.current;
    if (!active || !node || node.readOnly || composing.current || !chapterId || request.current) return;
    const previous = current.current;
    if (action === "alternate" && (!previous || !sameCursor(node, previous))) return dismiss();
    if (action === "manual") node.focus({ preventScroll: true });
    if (document.activeElement !== node) return;
    if (node.selectionStart !== node.selectionEnd) return action === "manual" && notice("inline_selection");
    const original = node.value;
    const cursor = node.selectionStart;
    const { prefix, suffix } = inlineWindow(original, cursor);
    if (!prefix.trim()) return action === "manual" && notice("inline_empty");
    if (action === "auto" && prefix.trim().length < 4) return;
    const variation = action === "alternate" && previous ? (previous.variation % 3) + 1 : 0;
    dismiss();
    const candidate = { original, cursor, variation, text: "" };
    const handle = new AbortController();
    current.current = candidate;
    request.current = handle;
    autoAfter.current = Date.now() + 8000;
    setView({ kind: "waiting" });
    try {
      const { data } = await api.post<{ text: string }>(
        `/novels/${novelId}/chapters/${chapterId}/inline-completion`,
        { prefix, suffix, variation, llm_provider: provider },
        { signal: handle.signal, timeout: 30000 },
      );
      if (request.current !== handle) return;
      if (!sameCursor(node, candidate)) return dismiss();
      candidate.text = inlineText(data.text, prefix, suffix);
      if (!candidate.text || (action === "alternate" && candidate.text === previous?.text)) {
        if (previous?.text && action === "alternate") {
          current.current = { ...previous, variation };
          setView({ kind: "ready", candidate: current.current });
          return;
        }
        return action === "auto" ? dismiss() : notice("inline_no_result");
      }
      setView({ kind: "ready", candidate });
    } catch (error) {
      if (request.current !== handle) return;
      autoAfter.current = Date.now() + 60000;
      notice(isAxiosError(error) && error.response?.status === 429 ? "inline_quota" : "inline_failed");
    } finally {
      if (request.current === handle) request.current = null;
    }
  }, [active, chapterId, dismiss, notice, novelId, provider, textarea]);

  const accept = useCallback(() => {
    const node = textarea.current;
    const draft = current.current;
    if (!node || !draft?.text || !sameCursor(node, draft) || composing.current) return dismiss();
    dismiss();
    applying.current = true;
    try {
      // The browser's edit transaction preserves native undo for the controlled textarea.
      try { document.execCommand?.("insertText", false, draft.text); } catch { /* Use setRangeText below. */ }
      if (node.value === draft.original) node.setRangeText(draft.text, draft.cursor, draft.cursor, "end");
      setContent(node.value);
    } finally {
      applying.current = false;
    }
  }, [dismiss, setContent, textarea]);

  useLayoutEffect(() => {
    const node = textarea.current;
    if (!node || !active) return;
    const moved = () => {
      if (current.current && !sameCursor(node, current.current)) dismiss();
    };
    const keydown = (event: KeyboardEvent) => {
      if (composing.current || event.defaultPrevented) return;
      const command = inlineKey(event, !!current.current?.text, !!request.current);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation(); // The editor also has custom Enter and Escape actions.
      if (event.repeat) return;
      if (command === "accept") accept();
      else if (command === "dismiss") dismiss();
      else void suggest(command === "alternate" ? "alternate" : "manual");
    };
    const schedule = () => {
      dismiss();
      if (mode !== "auto" || applying.current || composing.current || node.selectionStart !== node.selectionEnd) return;
      const cursor = node.selectionStart;
      const value = node.value;
      timer.current = window.setTimeout(() => {
        if (node.value === value && node.selectionStart === cursor) void suggest("auto");
      }, Math.max(1500, autoAfter.current - Date.now()));
    };
    const input = (event: Event) => {
      if (event.target !== node) return;
      const edit = event as InputEvent;
      if (edit.isComposing || !["insertText", "insertCompositionText", "insertFromComposition"].includes(edit.inputType)) dismiss();
      else schedule();
    };
    let beforeComposition = "";
    const start = () => {
      beforeComposition = node.value;
      composing.current = true;
      dismiss();
    };
    const end = (event: CompositionEvent) => {
      composing.current = false;
      if (event.data && beforeComposition !== node.value) schedule();
      beforeComposition = "";
    };
    const wheel = () => { if (current.current?.text) dismiss(); };
    const listeners = new AbortController();
    const bind = { signal: listeners.signal };
    node.addEventListener("keydown", keydown, bind);
    // React handles this controlled field at the root during bubbling. Wait until that
    // handler has seen the keystroke before hiding the overlay or changing React state.
    document.addEventListener("input", input, bind);
    node.addEventListener("compositionstart", start, bind);
    node.addEventListener("compositionend", end, bind);
    node.addEventListener("pointerdown", dismiss, bind);
    node.addEventListener("scroll", wheel, bind);
    node.addEventListener("blur", dismiss, bind);
    document.addEventListener("selectionchange", moved, bind);
    window.addEventListener("blur", dismiss, bind);
    return () => {
      listeners.abort();
      composing.current = false;
      dismiss();
    };
  }, [accept, active, dismiss, mode, suggest, textarea, userId]);

  useLayoutEffect(() => {
    if (current.current && content !== current.current.original) dismiss();
  }, [content, dismiss]);

  const setMode = (next: InlineMode) => {
    dismiss();
    setPreference({ key, mode: next });
    try { localStorage.setItem(key, next); } catch { /* Use the in-page preference. */ }
  };
  return { active, mode, setMode, view, suggest, accept, dismiss, textarea };
}

export function InlinePreferences({ state }: { state: State }) {
  const { t } = useI18n();
  return <div className="inline-preferences">
    <label className="desk-option">{t("inline_title")}
      <select value={state.mode} onChange={e => state.setMode(e.target.value as InlineMode)}>
        {(["off", "manual", "auto"] as const).map(mode => <option key={mode} value={mode}>{t("inline_" + mode)}</option>)}
      </select>
    </label>
    {state.mode !== "off" && <>
      <p>{t("inline_details")}</p>
      <p>{t("inline_data")} {state.mode === "auto" && t("inline_cooldown")}</p>
    </>}
  </div>;
}

export function InlineAction({ state }: { state: State }) {
  const { t } = useI18n();
  if (!state.active) return null;
  const { view, accept, suggest, dismiss } = state;
  return <div className="inline-action" data-stage={view?.kind ?? "idle"} onMouseDown={e => e.preventDefault()}>
    {view?.kind === "ready" ? <>
      <button type="button" className="inline-accept" onClick={accept} title={t("inline_accept") + " · Tab"}>
        <CheckOutlined aria-hidden />{t("inline_accept")}<kbd>Tab</kbd>
      </button>
      <button type="button" aria-label={t("inline_alternate")} title={t("inline_alternate") + " · Alt + →"} onClick={() => void suggest("alternate")}><RedoOutlined /></button>
      <button type="button" aria-label={t("inline_dismiss")} title={t("inline_dismiss") + " · Esc"} onClick={dismiss}><CloseOutlined /></button>
    </> : view?.kind === "waiting" ? (
      <button type="button" aria-label={t("inline_cancel")} onClick={dismiss}><LoadingOutlined />{t("inline_waiting")}<CloseOutlined /></button>
    ) : view?.kind === "notice" ? (
      <button type="button" aria-label={t("inline_retry")} onClick={() => void suggest()}><RedoOutlined /><span role="status">{t(view.key)}</span></button>
    ) : (
      <button type="button" title={t("inline_trigger_tip")} onClick={() => void suggest()}><ThunderboltOutlined aria-hidden />{t("inline_trigger")}</button>
    )}
  </div>;
}

// Render only while a complete suggestion exists. The native textarea retains its exact value,
// selection, undo history and scroll offset; the visible layer can reflow the following prose.
export function InlineSuggestion({ state }: { state: State }) {
  const { t } = useI18n();
  const mirror = useRef<HTMLDivElement>(null);
  const insertion = useRef<HTMLSpanElement>(null);
  const draft = state.view?.kind === "ready" ? state.view.candidate : null;
  const textarea = state.textarea;
  useLayoutEffect(() => {
    const node = textarea.current;
    const layer = mirror.current;
    const part = insertion.current;
    if (!node || !layer || !part || !draft) return;
    const position = () => {
      const style = getComputedStyle(node);
      for (const prop of ["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "word-spacing",
        "padding", "line-break", "white-space", "word-break", "overflow-wrap", "tab-size", "text-align", "text-indent"]) {
        layer.style.setProperty(prop, style.getPropertyValue(prop));
      }
      layer.style.width = node.clientWidth + "px";
      layer.scrollTop = node.scrollTop;
      const box = layer.getBoundingClientRect();
      const text = part.getBoundingClientRect();
      if (text.bottom > box.bottom) layer.scrollTop += Math.ceil(text.bottom - box.bottom);
      if (text.top < box.top) layer.scrollTop -= Math.ceil(box.top - text.top);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    return () => observer.disconnect();
  }, [draft, textarea]);

  if (!draft || !state.active) return null;
  return <div ref={mirror} className="inline-suggestion">
    <span aria-hidden>{draft.original.slice(0, draft.cursor)}</span>
    <span ref={insertion} className="inline-suggestion-text" role="status" aria-label={t("inline_suggestion")}>{draft.text}</span>
    <span aria-hidden>{draft.original.slice(draft.cursor)}</span>
  </div>;
}
