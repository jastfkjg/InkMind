import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "antd";
import { CheckOutlined, DeleteOutlined, EditOutlined, LockOutlined, PlusOutlined, ReadOutlined, SearchOutlined } from "@ant-design/icons";
import { apiErrorMessage } from "@/api/client";
import { storyApi, storyLayers, type StoryLayer, type StoryMemory, type MemoryFields } from "@/api/story";
import { useI18n } from "@/i18n";
import type { ChapterEntry } from "@/types";

type Props = {
  novelId: number;
  chapters: ChapterEntry[];
  chapterId: number | null;
  open: boolean;
  model: string | null;
  provider: string | null;
  canExtract: boolean;
  saveChapter: () => Promise<string>;
  finishRequested: boolean;
  onFinishHandled: () => void;
};

function MemoryEditor({ chapters, chapterId, initial, onClose, onSave }: {
  chapters: ChapterEntry[]; chapterId: number | null; initial: StoryMemory | "new";
  onClose: () => void; onSave: (fields: MemoryFields) => Promise<void>;
}) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const current = chapters.find(ch => ch.id === chapterId);
  const volumes = Array.from(new Set(chapters.map(ch => ch.volume).filter(Boolean)));
  const [fields, setFields] = useState<MemoryFields>(() => {
    if (initial === "new") return { layer: "book", title: "", content: "", volume: "",
      source_chapter_id: null, secret: false, reveal_chapter_id: null };
    const { layer, title, content, volume, source_chapter_id, secret, reveal_chapter_id } = initial;
    return { layer, title, content, volume, source_chapter_id, secret, reveal_chapter_id };
  });
  function patch(change: Partial<MemoryFields>) {
    setFields(f => ({ ...f, ...change })); setError("");
  }
  const options = chapters.map((ch, i) => <option value={ch.id} key={ch.id}>
    {i + 1} · {ch.title || t("write_untitled_chapter")}
  </option>);
  const unavailable = (id: number | null) => id !== null && !chapters.some(ch => ch.id === id);
  const valid = !!fields.title.trim() && !!fields.content.trim()
    && (fields.layer !== "chapter" || !!fields.source_chapter_id)
    && (fields.layer !== "volume" || !!fields.volume.trim())
    && !unavailable(fields.source_chapter_id) && !unavailable(fields.reveal_chapter_id);
  const submit = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      await onSave({ ...fields, title: fields.title.trim(), content: fields.content.trim(),
        volume: fields.layer === "volume" ? fields.volume.trim() : "",
        reveal_chapter_id: fields.secret ? fields.reveal_chapter_id : null });
      onClose();
    } catch (e) { setError(apiErrorMessage(e)); }
    finally { setSaving(false); }
  };
  return <Modal open title={t(initial === "new" ? "story_add" : "story_edit")} onCancel={onClose}
    onOk={() => void submit()} okText={t("ms_save")} cancelText={t("common_cancel")}
    okButtonProps={{ disabled: !valid }} cancelButtonProps={{ disabled: saving }} confirmLoading={saving}
    keyboard={!saving} maskClosable={false} closable={!saving} width={510}>
    <fieldset className="story-editor" disabled={saving}>
      <div className="story-fields">
        <label>{t("story_layer")}
          <select value={fields.layer} onChange={e => {
            const layer = e.target.value as StoryLayer;
            patch({ layer, source_chapter_id: layer === "chapter" ? fields.source_chapter_id ?? chapterId : fields.source_chapter_id,
              volume: layer === "volume" ? fields.volume || current?.volume || "" : "" });
          }}>
            {storyLayers.map(layer => <option key={layer} value={layer}>{t("story_layer_" + layer)}</option>)}
          </select>
        </label>
        <label>{t("story_source")}
          <select disabled={initial !== "new" && initial.status === "pending"} value={fields.source_chapter_id ?? ""} onChange={e => patch({ source_chapter_id: Number(e.target.value) || null })}>
            <option value="" disabled={fields.layer === "chapter"}>{t("story_no_source")}</option>
            {unavailable(fields.source_chapter_id) && <option disabled value={fields.source_chapter_id!}>{t("story_missing")}</option>}
            {options}
          </select>
        </label>
      </div>
      {fields.layer === "volume" && <label>{t("story_volume")}
        <input list="story-volumes" maxLength={120} value={fields.volume} onChange={e => patch({ volume: e.target.value })} />
        <datalist id="story-volumes">{volumes.map(v => <option key={v} value={v} />)}</datalist>
      </label>}
      <label>{t("story_title")}<input autoFocus value={fields.title} maxLength={120}
        placeholder={t("story_title_example")} onChange={e => patch({ title: e.target.value })} /></label>
      <label>{t("story_fact")}<textarea value={fields.content} rows={4} maxLength={2000}
        placeholder={t("story_fact_example")} onChange={e => patch({ content: e.target.value })} /></label>
      <label className="story-check"><input type="checkbox" checked={fields.secret}
        onChange={e => patch({ secret: e.target.checked, reveal_chapter_id: null })} />
        <LockOutlined aria-hidden />{t("story_secret")}</label>
      {fields.secret && <label>{t("story_reveal")}
        <select value={fields.reveal_chapter_id ?? ""} onChange={e => patch({ reveal_chapter_id: Number(e.target.value) || null })}>
          <option value="">{t("story_private")}</option>
          {unavailable(fields.reveal_chapter_id) && <option disabled value={fields.reveal_chapter_id!}>{t("story_missing")}</option>}
          {options}
        </select>
      </label>}
      <p className="story-help">{t(fields.secret ? "story_secret_hint" : "story_source_hint")}</p>
      {error && <p className="story-error" role="alert">{error}</p>}
    </fieldset>
  </Modal>;
}

export default function StoryMemoryPanel(props: Props) {
  const { novelId, open, chapterId, chapters, model, canExtract, provider, saveChapter, finishRequested, onFinishHandled } = props;
  const { t } = useI18n();
  const api = useMemo(() => storyApi(novelId), [novelId]);
  const [entries, setEntries] = useState<StoryMemory[]>([]);
  const [tab, setTab] = useState<"confirmed" | "pending">("confirmed");
  const [layer, setLayer] = useState<StoryLayer | "all">("all");
  const [currentOnly, setCurrentOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<StoryMemory | "new" | null>(null);
  const [remove, setRemove] = useState<StoryMemory | null>(null);
  const [extracting, setExtracting] = useState<number | null>(null);
  const [ask, setAsk] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const lock = useRef(false);
  const query = useRef<AbortController | null>(null);
  const activeChapter = useRef(chapterId);
  activeChapter.current = chapterId;
  const load = useCallback(async () => {
    query.current?.abort();
    const request = new AbortController();
    query.current = request;
    setLoading(true); setError("");
    try {
      const rows = await api.list(request.signal);
      if (!request.signal.aborted) setEntries(rows);
    } catch (error) {
      if (!request.signal.aborted) setError(apiErrorMessage(error));
    } finally { if (!request.signal.aborted) setLoading(false); }
  }, [api]);
  useEffect(() => {
    if (open && !lock.current) void load();
    return () => query.current?.abort();
  }, [open, chapterId, load]);
  useEffect(() => {
    if (open && finishRequested) {
      setAsk(true);
      onFinishHandled();
    }
  }, [open, finishRequested, onFinishHandled]);
  useEffect(() => { setMessage(""); setAsk(false); setCurrentOnly(false); }, [chapterId]);
  const chaptersById = useMemo(() => new Map(chapters.map((ch, i) => [ch.id,
    `${i + 1} · ${ch.title || t("write_untitled_chapter")}`])), [chapters, t]);
  const chapterName = (id: number) => chaptersById.get(id) || t("story_missing");
  function changeTab(next: "confirmed" | "pending") {
    setTab(next); setSearch(""); setLayer("all"); setCurrentOnly(false);
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; query.current?.abort(); setLoading(false); setPending(true); setMessage(""); setError("");
    try { await action(); }
    catch (e) { setError(apiErrorMessage(e)); }
    finally { setPending(false); lock.current = false; }
  }
  function extract() {
    if (!chapterId || !canExtract || !model) return;
    setAsk(false);
    void run(async () => {
      setExtracting(chapterId);
      try {
        const revision = await saveChapter();
        const suggestions = await api.extract(chapterId, revision, provider);
        await load();
        if (activeChapter.current === chapterId) {
          changeTab("pending"); setCurrentOnly(true);
          setMessage(suggestions.length ? t("story_extracted").replace("{n}", String(suggestions.length)) : t("story_no_changes"));
        }
      } finally { setExtracting(null); }
    });
  }
  function review(rows: StoryMemory[], action: "confirm" | "ignore") {
    void run(async () => {
      const result = await api.review(rows.map(row => row.id), action);
      setEntries(result);
      if (!result.some(row => row.status === "pending")) changeTab("confirmed");
      setMessage(t(action === "confirm" ? "story_confirmed_n" : "story_ignored_n").replace("{n}", String(rows.length)));
    });
  }
  async function save(fields: MemoryFields) {
    if (lock.current) return;
    lock.current = true;
    query.current?.abort(); setLoading(false); setMessage(""); setError("");
    try {
      const data = await api.save(fields, editing && editing !== "new" ? editing.id : undefined);
      setEntries(rows => [data, ...rows.filter(row => row.id !== data.id)]);
      if (data.status !== tab) changeTab(data.status);
      setMessage(t(data.status === "confirmed" ? "story_saved" : "story_saved_pending"));
    } finally { lock.current = false; }
  }
  const reviewRows = entries.filter(item => item.status === "pending");
  const phrase = search.trim().toLocaleLowerCase();
  const visible = entries.filter(item => item.status === tab
    && (!currentOnly || item.source_chapter_id === chapterId) && (layer === "all" || item.layer === layer)
    && `${item.title} ${item.content} ${item.volume}`.toLocaleLowerCase().includes(phrase));
  const eligible = visible.filter(item => !item.stale);
  const disabled = pending || loading;
  return <div className="reference-body story-memory" hidden={!open}>
    <header>
      <strong>{t("story_memory")}</strong>
      <button type="button" disabled={disabled} onClick={() => setEditing("new")}><PlusOutlined aria-hidden />{t("story_new")}</button>
    </header>
    <div className="story-commands story-extraction">
      <button className="story-extract" type="button" disabled={disabled || !model || !canExtract}
        onClick={() => setAsk(true)}><ReadOutlined aria-hidden />{t("story_finish")}</button>
    </div>
    {extracting && <p className="story-help" role="status">{t("story_extracting")} · {chapterName(extracting)}</p>}
    {!model && <p className="story-help">{t("story_needs_model")}</p>}
    {model && !canExtract && !extracting && <p className="story-help">{t("story_needs_text")}</p>}
    <div className="story-view" role="group" aria-label={t("story_status")}>
      <button type="button" aria-pressed={tab === "confirmed"} onClick={() => changeTab("confirmed")}>
        {t("story_confirmed")} <span>{entries.length - reviewRows.length}</span>
      </button>
      <button type="button" aria-pressed={tab === "pending"} onClick={() => changeTab("pending")}>
        {t("story_pending")} <span>{reviewRows.length}</span>
      </button>
    </div>
    {(entries.length > 4 || search || layer !== "all") && <div className="story-filter">
      <label><SearchOutlined aria-hidden /><input type="search" value={search} aria-label={t("story_search")}
        placeholder={t("story_search")} onChange={e => setSearch(e.target.value)} /></label>
      <select value={layer} aria-label={t("story_layer")} onChange={e => setLayer(e.target.value as StoryLayer | "all")}>
        <option value="all">{t("story_all")}</option>
        {storyLayers.map(v => <option value={v} key={v}>{t("story_layer_" + v)}</option>)}
      </select>
    </div>}
    {tab === "pending" && chapterId && <label className="story-check">
      <input type="checkbox" checked={currentOnly} onChange={e => setCurrentOnly(e.target.checked)} />
      {t("story_pending_here")}
    </label>}
    {loading && <p role="status" className="story-help">{t("common_loading")}</p>}
    {error && <p role="alert" className="story-error">{error} <button type="button" onClick={() => void load()}>{t("ctx_reload")}</button></p>}
    {message && <p role="status" className="story-help">{message}</p>}
    {!visible.length && !loading && !error && <p className="story-empty">
      {t(search || layer !== "all" ? "management_no_results" : tab === "pending" ? "story_no_pending" : "story_empty")}
    </p>}
    {tab === "pending" && visible.length > 0 && <div className="story-commands">
      <button type="button" disabled={disabled || !eligible.length || eligible.length > 500}
        onClick={() => review(eligible, "confirm")}>{t("story_accept_all")} · {eligible.length}</button>
      <button type="button" disabled={disabled || visible.length > 500} onClick={() => review(visible, "ignore")}>{t("story_ignore_all")}</button>
    </div>}
    {visible.map(item => <article className="story-item" key={item.id}>
      <div className="story-meta">
        <span>{t("story_layer_" + item.layer)}</span>
        {item.layer === "volume" && item.volume && <span>{item.volume}</span>}
        {item.source_chapter_id && <span>{chapterName(item.source_chapter_id)}</span>}
      </div>
      <h4>{item.title}</h4>
      <p>{item.content}</p>
      {item.secret && <small className="story-secret"><LockOutlined aria-hidden />{item.reveal_chapter_id ?
        t("story_reveal_at").replace("{chapter}", chapterName(item.reveal_chapter_id)) : t("story_private")}</small>}
      {item.stale && <p className="story-error">{t("story_stale")}</p>}
      <div className="story-commands">
        {item.status === "pending" && <>
          <button type="button" disabled={disabled || item.stale} onClick={() => review([item], "confirm")}><CheckOutlined aria-hidden />{t("story_accept")}</button>
          <button type="button" disabled={disabled} onClick={() => review([item], "ignore")}>{t("story_ignore")}</button>
        </>}
        <button type="button" className="story-icon" aria-label={t("story_edit") + " · " + item.title}
          disabled={disabled} onClick={() => setEditing(item)}><EditOutlined aria-hidden /></button>
        {item.status === "confirmed" && <button type="button" className="story-icon" disabled={disabled}
          aria-label={t("story_delete") + " · " + item.title} onClick={() => setRemove(item)}><DeleteOutlined aria-hidden /></button>}
      </div>
    </article>)}
    {editing && <MemoryEditor initial={editing} chapterId={chapterId} chapters={chapters} onClose={() => setEditing(null)} onSave={save} />}
    {remove && <Modal open title={t("story_delete")} okText={t("story_delete")} okButtonProps={{ danger: true }}
      cancelText={t("common_cancel")} onCancel={() => setRemove(null)} onOk={() => {
        setRemove(null);
        void run(async () => { await api.remove(remove.id); setEntries(list => list.filter(m => m.id !== remove.id)); });
      }}><p>{t("story_delete_warning").replace("{name}", remove.title)}</p></Modal>}
    {ask && chapterId && open && <Modal open title={t("story_finish")} okText={t("story_extract")}
      okButtonProps={{ disabled: !canExtract || !model || disabled }} cancelText={t("common_cancel")}
      onCancel={() => setAsk(false)} onOk={extract}>
      <strong>{chapterName(chapterId)}</strong>
      <p>{t("story_consent").replace("{model}", model || "")}</p>
    </Modal>}
  </div>;
}
