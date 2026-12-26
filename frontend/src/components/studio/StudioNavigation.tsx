import { useEffect, useState } from "react";
import { Alert, App, Button, Checkbox, Dropdown, Input, Modal, Select, Spin } from "antd";
import { BookOutlined, CheckOutlined, CommentOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, FormOutlined, SearchOutlined, SlidersOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import { apiErrorMessage, fetchDirectory } from "@/api/client";
import { studioApi, type ThreadSummary } from "@/api/studio";
import { useI18n } from "@/i18n";
import type { ChapterEntry } from "@/types";
import type { StudioState } from "./useStudio";

export function ContextPicker({ state, close }: { state: StudioState; close: () => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState(state.scope.novel_ids);
  const [chapter, setChapter] = useState(state.scope.chapter_id);
  const [directory, setDirectory] = useState<ChapterEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const main = ids[0];
  useEffect(() => {
    let live = true;
    setError(""); setDirectory([]); setLoading(!!main);
    if (main) fetchDirectory(main).then(rows => { if (live) setDirectory(rows); })
      .catch(() => { if (live) setError(t("studio_directory_error")); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [main, t]);
  const rows = state.books.filter(book => book.title.toLowerCase().includes(query.trim().toLowerCase()));
  function update(next: number[]) {
    if (main !== next[0]) setChapter(null);
    setIds(next);
  }
  return <Modal open title={t("studio_scope")} className="studio-modal" onCancel={close}
    footer={<div className="studio-modal-actions">
      {ids.length > 0 && <Button type="text" disabled={state.busy} onClick={() => update([])}>{t("studio_scope_clear")}</Button>}
      <Button onClick={close}>{t("common_cancel")}</Button>
      <Button type="primary" loading={state.busy} disabled={loading || (chapter != null && !!error)} onClick={async () => {
        if (await state.updateScope({novel_ids: ids, chapter_id: chapter})) close();
      }}>{t("studio_choose")}</Button>
    </div>}>
    <p>{t(state.books.length ? "studio_scope_help" : "studio_scope_empty")}</p>
    {state.books.length > 5 && <Input allowClear prefix={<SearchOutlined />} placeholder={t("studio_search")} aria-label={t("studio_search")} onChange={e => setQuery(e.target.value)} />}
    <div className="studio-options">
      {rows.map(book => <div key={book.id}>
        <Checkbox checked={ids.includes(book.id)} disabled={ids.length >= 20 && !ids.includes(book.id)}
          onChange={e => update(e.target.checked ? [...ids, book.id] : ids.filter(id => id !== book.id))}>
          {book.title || t("dashboard_untitled")} {book.is_archived && <small>{t("library_view_archived")}</small>}
        </Checkbox>
        {main === book.id ? <small><CheckOutlined /> {t("studio_primary")}</small> : ids.includes(book.id) ?
          <Button type="link" size="small" onClick={() => update([book.id, ...ids.filter(id => id !== book.id)])}>
            {t("studio_make_primary")}
          </Button> : <small>{t("library_chapters").replace("{count}", String(book.chapter_count))}</small>}
      </div>)}
      {!rows.length && !!state.books.length && <p>{t("write_search_empty")}</p>}
    </div>
    {ids.length >= 20 && <p>{t("studio_scope_limit")}</p>}
    {main && <div className="studio-field">
      <span>{state.books.find(b => b.id === main)?.title} · {t("studio_chapter")}</span>
      <Select showSearch={{ optionFilterProp: "label" }} aria-label={t("studio_chapter")} loading={loading}
        value={chapter && directory.some(ch => ch.id === chapter) ? chapter : 0}
        onChange={value => setChapter(value || null)} options={[{ value: 0, label: t("studio_no_chapter") }, ...directory.map((ch, i) => ({
          value: ch.id, label: t("studio_chapter_num").replace("{n}", String(i + 1)) + "  " + ch.title,
        }))]} />
    </div>}
    {state.thread && <p>{t("studio_scope_changed")}</p>}
    {(state.error || error) && <Alert role="alert" type="error" title={state.error || error} />}
  </Modal>;
}

export function Preferences({ close }: { close: () => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    studioApi.preferences().then(v => { if (active) setValue(v); }).catch(e => { if (active) setError(apiErrorMessage(e)); });
    return () => { active = false; };
  }, []);
  return <Modal open title={t("studio_personal")} className="studio-modal" confirmLoading={saving}
    okButtonProps={{disabled: value === null}} okText={t("common_save")} cancelText={t("common_cancel")}
    onCancel={close} onOk={async () => {
      if (value === null) return;
      setSaving(true);
      try { await studioApi.setPreferences(value); close(); }
      catch (e) { setError(apiErrorMessage(e)); }
      finally { setSaving(false); }
    }}>
    <p>{t("studio_personal_hint")}</p>
    {value === null ? !error && <Spin /> : <Input.TextArea autoFocus rows={6} maxLength={4000} aria-label={t("studio_personal")}
      placeholder={t("studio_example")} value={value} onChange={e => setValue(e.target.value)} />}
    {error && <Alert role="alert" type="error" title={error} />}
  </Modal>;
}

export function StudioNavigation({ state, close, preferences, start }: {
  state: StudioState; close: () => void; preferences: () => void; start: () => void;
}) {
  const { t } = useI18n();
  const { modal, message } = App.useApp();
  const [rename, setRename] = useState<ThreadSummary | null>(null);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const recent = state.books.filter(b => !b.is_archived)
    .sort((a,b) => (b.last_edited_at || b.updated_at).localeCompare(a.last_edited_at || a.updated_at)).slice(0,4);
  const rows = state.threads.filter(row => !state.dock || row.novel_ids.includes(state.dock.novelId));
  function remove(row: ThreadSummary) {
    modal.confirm({ title: t("studio_history_delete"), content: t("studio_history_clear"),
      okType: "danger", okText: t("common_delete"), cancelText: t("common_cancel"),
      onOk: async () => { try { await state.manage(row); } catch (e) { message.error(apiErrorMessage(e)); } },
    });
  }
  async function save() {
    if (!rename || !title.trim() || saving) return;
    setSaving(true);
    try { await state.manage(rename, title.trim()); setRename(null); }
    catch (e) { message.error(apiErrorMessage(e)); }
    finally { setSaving(false); }
  }
  return <div className="studio-rail">
    <button className="studio-new" disabled={state.busy} onClick={() => { start(); close(); }}><FormOutlined />{t("studio_new")}</button>
    {!state.dock && recent.length > 0 && <div className="studio-shelf">
      <div className="studio-caption">{t("studio_recent")}<Link to="/library">{t("studio_show_library")}</Link></div>
      {recent.map(book => <div className="studio-row" key={book.id}>
        <button disabled={state.busy} onClick={() => { state.go(null, { novel_ids: [book.id], chapter_id: book.last_chapter_id }); close(); }}
          aria-pressed={!state.thread && state.activeBook?.id === book.id} title={book.title}>
          <BookOutlined /><span>{book.title || t("dashboard_untitled")}</span>
        </button>
        <Link to={`/novels/${book.id}/write`} title={t("studio_writing")} aria-label={book.title + " · " + t("studio_writing")}><EditOutlined /></Link>
      </div>)}
    </div>}
    <div className="studio-caption">{t("studio_history")}</div>
    <div className="studio-threads">
      {rows.map(row => <div className="studio-row" key={row.id}>
        <button className="studio-topic" title={row.title} aria-pressed={state.routeId === row.id}
          disabled={state.busy} onClick={() => { state.go(row.id); close(); }}>
          <CommentOutlined /><span>{row.title}</span>
        </button>
        <Dropdown trigger={["click"]} disabled={!!row.pending_message || (state.routeId === row.id && state.locked)}
          menu={{ items: [
            { key: "rename", label: t("studio_history_rename"), icon: <EditOutlined />, onClick: () => { setRename(row); setTitle(row.title); } },
            { key: "delete", danger: true, label: t("studio_history_delete"), icon: <DeleteOutlined />, onClick: () => remove(row) },
          ] }}>
          <button aria-label={row.title + " · " + t("studio_more")}><EllipsisOutlined /></button>
        </Dropdown>
      </div>)}
      {!rows.length && <p className="studio-hint">{t("studio_history_empty")}</p>}
    </div>
    <button className="studio-preferences" onClick={() => { close(); preferences(); }}><SlidersOutlined />{t("studio_personal")}</button>
    <Modal open={!!rename} title={t("studio_history_rename")} onCancel={() => setRename(null)} okText={t("common_save")}
      cancelText={t("common_cancel")} confirmLoading={saving} onOk={save} okButtonProps={{ disabled: !title.trim() }}>
      <Input value={title} onPressEnter={save} aria-label={t("studio_history_rename")} onChange={e => setTitle(e.target.value)} maxLength={120} />
    </Modal>
  </div>;
}
