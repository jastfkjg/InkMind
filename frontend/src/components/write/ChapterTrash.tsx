import { useEffect, useState } from "react";
import { Modal } from "antd";
import { apiErrorMessage, fetchDeletedChapters, type DeletedChapter } from "@/api/client";
import { useI18n } from "@/i18n";

export default function ChapterTrash({ novelId, onClose, onRestore }: {
  novelId: number; onClose: () => void; onRestore: (id: number) => Promise<void>;
}) {
  const { t, language } = useI18n();
  const [items, setItems] = useState<DeletedChapter[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true); setError("");
    fetchDeletedChapters(novelId).then(rows => { if (live) setItems(rows); })
      .catch(e => { if (live) setError(apiErrorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [novelId, retry]);
  async function restore(id: number) {
    setBusy(true); setError("");
    try { await onRestore(id); setItems(rows => rows.filter(row => row.id !== id)); }
    catch (e) { setError(apiErrorMessage(e)); }
    finally { setBusy(false); }
  }
  return <Modal open title={t("chapter_trash")} onCancel={onClose} footer={null}>
    {error && <p role="alert">{error} <button className="btn btn-ghost" onClick={() => setRetry(v => v + 1)}>{t("management_retry")}</button></p>}
    {loading ? <p role="status">{t("common_loading")}</p> : !items.length && !error ? <p>{t("trash_empty")}</p> : null}
    {items.map(item => <div className="trash-row" key={item.id}><div><strong>{item.title || t("write_untitled_chapter")}</strong><small>{new Date(item.deleted_at).toLocaleString(language)}</small></div>
      <button className="btn btn-ghost" disabled={busy} onClick={() => void restore(item.id)}>{t("trash_restore")}</button></div>)}
  </Modal>;
}
