import { useEffect, useMemo, useState } from "react";
import { DownOutlined, PushpinFilled, PushpinOutlined, ReloadOutlined, ReadOutlined } from "@ant-design/icons";
import { apiErrorMessage } from "@/api/client";
import { fetchGenerationContext, type ContextItem, type ContextPreview, type ContextRequest } from "@/api/story";
import { useI18n } from "@/i18n";
import { contextKey, contextSelection, emptyRules, readContextRules, updateContextRule, type ContextRules } from "@/utils/contextChoices";
import "@/styles/story-tools.css";

function getRules(key: string) {
  try { return { key, value: readContextRules(localStorage, key), failed: false }; }
  catch { return { key, value: emptyRules, failed: true }; }
}

type Query = {
  userId: number;
  novelId: number;
  chapterId: number | null;
  input: ContextRequest | null;
};

export function useGenerationContext({ userId, novelId, chapterId, input }: Query) {
  const { t } = useI18n();
  const key = contextKey(userId, novelId, chapterId ?? 0);
  const [stored, setStored] = useState(() => getRules(key));
  const [checked, setChecked] = useState<string[] | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    key: string; request: ContextRequest; data?: ContextPreview; error?: string;
  }>();
  const sameChapter = key === stored.key;
  const rules = sameChapter ? stored.value : emptyRules;
  const restricted = checked !== null || !!rules.pinned.length || !!rules.excluded.length;
  useEffect(() => {
    setStored(getRules(key)); setStorageError(false); setChecked(null);
  }, [key]);

  // Avoid refetching on editor renders when only the request object's identity changed.
  const { mode, summary, instruction, content, title, word_count, chapter_count } = input ?? {};
  const request = useMemo(() => mode ? { mode, summary, instruction, content, title, word_count, chapter_count } : null, [mode, summary, instruction, content, title, word_count, chapter_count]);
  useEffect(() => {
    if (!chapterId || !request) { setResult(undefined); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      fetchGenerationContext(novelId, chapterId, request, signal).then(data => {
        if (!signal.aborted) setResult({ key, request, data });
      }).catch(error => {
        if (!signal.aborted) setResult({ key, request, error: apiErrorMessage(error) });
      });
    }, 240);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, novelId, chapterId, request, retry]);

  const view = result?.key === key && result.request.mode === mode ? result : undefined;
  const ready = view?.request === request && !!view?.data;
  const items = view?.data?.items ?? [];
  const selected = contextSelection(items, rules, checked);
  const selectedKeys = selected.map(item => item.rule_key);
  const total = (view?.data?.base_tokens ?? 0) + selected.reduce((sum, item) => sum + item.tokens, 0);
  function remember(value: ContextRules) {
    setStored({ key, value, failed: false });
    try {
      localStorage.setItem(key, JSON.stringify(value));
      setStorageError(false);
    } catch { setStorageError(true); }
  }
  function toggle(item: ContextItem, enable: boolean) {
    remember(updateContextRule(rules, item.rule_key, enable ? "default" : "exclude"));
    setChecked(enable ? [...selectedKeys, item.rule_key] : selectedKeys.filter(id => id !== item.rule_key));
  }
  function pin(item: ContextItem) {
    const pinned = rules.pinned.includes(item.rule_key);
    remember(updateContextRule(rules, item.rule_key, pinned ? "default" : "pin"));
    setChecked(pinned ? selectedKeys : [...selectedKeys, item.rule_key]);
  }
  function reset() {
    remember(emptyRules);
    setChecked(null);
  }
  async function resolve(selection?: ContextRequest, signal?: AbortSignal): Promise<string[] | undefined> {
    if (!sameChapter || stored.failed || !chapterId) throw Error(t("ctx_storage_invalid"));
    if (!restricted) return undefined;
    const actual = selection ?? request;
    if (!actual) throw Error(t("ctx_refresh"));
    const data = !selection && ready ? view?.data : await fetchGenerationContext(novelId, chapterId, actual, signal);
    if (!data) throw Error(t("ctx_refresh"));
    const keys = contextSelection(data.items, rules, checked).map(item => item.key);
    if (keys.length > 256) throw Error(t("ctx_limit"));
    return keys;
  }

  return {
    key, mode, selectedKeys, items, total, restricted, rules, toggle, pin, reset, resolve,
    base: view?.data?.base_tokens, error: stored.failed ? t("ctx_storage_invalid") : view?.error,
    storageError, ready, refresh: () => { setResult(undefined); setRetry(n => n + 1); },
    limit: () => setChecked(selectedKeys),
    clear: () => {
      remember({ pinned: [], excluded: [...new Set([...rules.excluded, ...items.map(item => item.rule_key)])] });
      setChecked([]);
    },
  };
}

type Controller = ReturnType<typeof useGenerationContext>;

function ContextRow({ item, state }: { item: ContextItem; state: Controller }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const picked = state.selectedKeys.includes(item.rule_key);
  const pinned = state.rules.pinned.includes(item.rule_key);
  const source = t(item.layer ? "story_layer_" + item.layer : "ctx_" + item.kind);
  const label = item.title || source;
  return <div className={`story-source${picked ? " is-checked" : ""}`}>
    <div className="story-source-line">
      <label><input type="checkbox" checked={picked} aria-label={label}
        onChange={e => state.toggle(item, e.target.checked)} /></label>
      <button type="button" className="story-source-name" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        <span>{label}</span>
        <small>{item.title !== source && source + " · "}{item.tokens.toLocaleString()} Tokens
          {item.pinned && !pinned && " · " + t("ctx_from_reference")}</small>
      </button>
      <button type="button" className="story-icon" aria-label={t(pinned ? "ctx_unpin" : "ctx_pin") + " · " + label}
        title={t(pinned ? "ctx_unpin" : "ctx_pin")} aria-pressed={pinned} onClick={() => state.pin(item)}>
        {pinned ? <PushpinFilled aria-hidden /> : <PushpinOutlined aria-hidden />}
      </button>
    </div>
    {expanded && <p className="story-source-body">{item.text}</p>}
  </div>;
}

export function GenerationContext({ state, disabled, onMemory, initialExpanded = false }: {
  state: Controller; disabled: boolean; onMemory?: () => void; initialExpanded?: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(initialExpanded);
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const filtered = query ? state.items.filter(item =>
    [item.title, item.text, t(item.layer ? "story_layer_" + item.layer : "ctx_" + item.kind)]
      .some(text => text.toLocaleLowerCase().includes(query))
  ) : state.items;
  return <section className="story-context" aria-label={t("ctx_sources")}>
    <button className="story-context-toggle" type="button" aria-expanded={expanded}
      onClick={() => setExpanded(v => !v)}>
      <ReadOutlined aria-hidden />
      <strong>{t("ctx_sources")}</strong>
      <span>{state.error ? t("ctx_unavailable") : state.ready
        ? t("ctx_estimate").replace("{n}", state.total.toLocaleString()) : t("ctx_calculating")}</span>
      <DownOutlined aria-hidden />
    </button>
    {!expanded && state.restricted && state.ready && <small>{t("ctx_custom").replace("{count}", String(state.selectedKeys.length))}</small>}
    {expanded && <>
      <p className="story-help">{t(state.restricted ? "ctx_controlled" : "ctx_automatic")}</p>
      {state.error && <div className="story-error" role="alert">{state.error}
        <button type="button" onClick={state.refresh}><ReloadOutlined aria-hidden /> {t("management_retry")}</button>
      </div>}
      {state.storageError && <p className="story-error" role="alert">{t("ctx_storage_error")}</p>}
      {state.base != null && <div className="story-base">
        <strong>{t("ctx_required")}</strong> · {state.base.toLocaleString()} Tokens
        <div>{t(state.mode === "batch" ? "ctx_batch_base" : state.mode === "generate" ? "ctx_generate_base" : "ctx_edit_base")}</div>
      </div>}
      <fieldset disabled={disabled || !state.ready || Boolean(state.error)}>
        <div className="story-commands">
          <strong>{t("ctx_picked").replace("{n}", String(state.selectedKeys.length)).replace("{m}", String(state.items.length))}</strong>
          <button type="button" onClick={state.clear}>{t("ctx_clear")}</button>
          {!state.restricted && <button type="button" onClick={state.limit}>{t("ctx_limit_to")}</button>}
        </div>
        {(state.items.length > 7 || search) && <input type="search" className="story-lookup"
          placeholder={t("ctx_search")} aria-label={t("ctx_search")} value={search} onChange={e => setSearch(e.target.value)} />}
        <div className="story-sources">
          {filtered.map(item => <ContextRow key={item.key} item={item} state={state} />)}
          {!filtered.length && query && <p className="story-help">{t("management_no_results")}</p>}
        </div>
      </fieldset>
      {!state.items.length && state.ready && <p className="story-help">{t("ctx_empty")}</p>}
      <p className="story-help">{t("ctx_help")}</p>
      <div className="story-commands">
        {onMemory && <button type="button" disabled={disabled} onClick={onMemory}>{t("ctx_manage")}</button>}
        <button type="button" disabled={disabled} onClick={state.refresh}>{t("ctx_reload")}</button>
        <button type="button" disabled={disabled} onClick={state.reset}>{t("ctx_reset")}</button>
      </div>
    </>}
  </section>;
}
