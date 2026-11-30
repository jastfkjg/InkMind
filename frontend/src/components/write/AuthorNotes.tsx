import { useEffect, useState } from "react";
import { Modal } from "antd";
import { addAnnotation, apiErrorMessage, listAnnotations, setAnnotationResolved } from "@/api/client";
import { useI18n } from "@/i18n";
import type { AuthorAnnotation, ChapterEntry } from "@/types";
import type { captureAnchor } from "@/utils/annotationAnchor";

export type NoteSelection = { chapterId: number; anchor: ReturnType<typeof captureAnchor> };
export default function AuthorNotes({ novelId, entries, selection, onClose, onJump }: {
  novelId: number; entries: ChapterEntry[]; selection: NoteSelection | null; onClose: () => void; onJump: (note: AuthorAnnotation) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<AuthorAnnotation[]>([]);
  const [note, setNote] = useState("");
  const [resolved, setResolved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (selection) return;
    let live = true;
    setLoading(true); setError("");
    listAnnotations(novelId).then(items => { if (live) setRows(items); }).catch(e => { if (live) setError(apiErrorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [novelId, retry, selection]);
  async function save() {
    if (!selection || !note.trim()) return;
    setBusy(true); setError("");
    try { await addAnnotation(novelId, selection.chapterId, { ...selection.anchor, note: note.trim() }); onClose(); }
    catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  async function toggle(row: AuthorAnnotation) {
    setBusy(true); setError("");
    try { const updated = await setAnnotationResolved(novelId, row, !row.resolved); setRows(items => items.map(item => item.id === row.id ? updated : item)); }
    catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  const items = rows.filter(r => r.resolved === resolved);
  return <Modal open title={t(selection ? "ms_add_note" : "ms_notes")} onCancel={onClose} onOk={save}
    okText={t("ms_save_note")} cancelText={t("common_cancel")} confirmLoading={busy} okButtonProps={{ disabled: !note.trim() }} footer={selection ? undefined : null}>
    {error && <p role="alert">{error} {!selection && <button className="btn btn-ghost" onClick={() => setRetry(n => n + 1)}>{t("management_retry")}</button>}</p>}
    {selection ? <div className="manuscript-fields"><blockquote>{selection.anchor.quote}</blockquote><label>{t("ms_note_body")}<textarea autoFocus className="textarea" rows={4} maxLength={4000} value={note} onChange={e => setNote(e.target.value)} /></label></div>
      : <><div className="ms-switch">{[false, true].map(v => <button key={String(v)} aria-pressed={resolved === v} onClick={() => setResolved(v)}>{t(v ? "ms_done_notes" : "ms_open_notes")}</button>)}</div>
        <div className="ms-notes-list">{loading ? <p>{t("common_loading")}</p> : !items.length && !error ? <p>{t("ms_no_notes")}</p> : items.map(row => <article key={row.id}>
          <small>{entries.find(e => e.id === row.chapter_id)?.title || t("write_untitled_chapter")}</small><blockquote>{row.quote}</blockquote><p>{row.note}</p>
          <div className="ms-links"><button onClick={async () => { try { if (!await onJump(row)) setError(t("ms_gone")); } catch (e) { setError(apiErrorMessage(e)); } }}>{t("proof_locate")}</button>
          <button disabled={busy} onClick={() => toggle(row)}>{t(row.resolved ? "ms_reopen" : "ms_resolve")}</button></div>
        </article>)}</div></>}
  </Modal>;
}
