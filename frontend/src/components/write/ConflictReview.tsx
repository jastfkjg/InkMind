import { useMemo, useState } from "react";
import { Modal } from "antd";
import { useI18n } from "@/i18n";
import type { Chapter } from "@/types";
import { normalizeBodyParagraphIndent } from "@/utils/bodyParagraphIndent";
import { reviewSegments, reviewedContent } from "@/utils/previewReview";
import type { EditorSnapshot } from "@/utils/writeSession";

export type DraftConflict = { server: Chapter; local: EditorSnapshot; base?: EditorSnapshot };
export default function ConflictReview({ conflict, open, onCancel, onSave }: {
  conflict: DraftConflict; open: boolean; onCancel: () => void; onSave: (value: EditorSnapshot) => Promise<void>;
}) {
  const { t } = useI18n();
  const { server, local, base } = conflict;
  const remoteText = normalizeBodyParagraphIndent(server.content);
  const parts = useMemo(() => reviewSegments(remoteText, local.content), [remoteText, local.content]);
  const [remote, setRemote] = useState(() => {
    // Keep remote-only edits by default where their original paragraph is still in the local draft.
    const result = new Set<number>();
    const baseText = base && normalizeBodyParagraphIndent(base.content);
    const original = new Set<string>(baseText?.match(/[^\n]+(?:\n+|$)|\n+/g) ?? []);
    parts.forEach((p, i) => {
      if (p.changed && (local.content === baseText || (baseText !== remoteText && p.after && original.has(p.after)))) result.add(i);
    });
    return result;
  });
  const [title, setTitle] = useState(base?.title === local.title ? server.title : local.title);
  const [summary, setSummary] = useState(base?.summary === local.summary ? server.summary : local.summary);
  const [custom, setCustom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const merged = custom ?? reviewedContent(parts, remote);
  async function save() {
    setBusy(true); setError("");
    try { await onSave({ title, summary, content: merged }); }
    catch(e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <Modal open={open} width={760} title={t("ms_conflict")} onCancel={onCancel} onOk={save} okText={t("ms_merge")} cancelText={t("ms_merge_later")} confirmLoading={busy}>
    <p>{t("ms_conflict_hint")}</p><div className="ms-conflict-body">
      {(["title","summary"] as const).map(field => local[field] !== server[field] && <section key={field}><strong>{t("ms_" + field)}</strong>
        {[server, local].map((source,i) => <label key={i}><input type="radio" name={"merge-"+field} checked={(field === "title" ? title : summary) === source[field]} onChange={() => (field === "title" ? setTitle : setSummary)(source[field])} /> {t(i ? "ms_local" : "ms_server")}<p>{source[field] || "—"}</p></label>)}</section>)}
      {parts.map((p, i) => p.changed && <section className="ms-merge-pair" key={i}>{[true,false].map(useRemote =>
        <label key={String(useRemote)}><input type="radio" name={"merge-"+i} checked={remote.has(i) === useRemote} disabled={custom !== null || busy} onChange={() => setRemote(s => { const n = new Set(s); if (useRemote) n.add(i); else n.delete(i); return n; })} />
          {t(useRemote ? "ms_server" : "ms_local")}<p>{(useRemote ? p.before : p.after) || t("review_delete")}</p></label>)}</section>)}
      <details><summary>{t("ms_edit_merge")}</summary><textarea className="textarea" aria-label={t("ms_edit_merge")} rows={9} value={merged} onChange={e => setCustom(e.target.value)} />
        {custom !== null && <button className="btn btn-ghost" onClick={() => setCustom(null)}>{t("ms_use_choices")}</button>}</details>
    </div>{error && <p role="alert">{error}</p>}
  </Modal>;
}
