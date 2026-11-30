import { useState } from "react";
import { Modal } from "antd";
import { apiErrorMessage, placeChapter } from "@/api/client";
import { useI18n } from "@/i18n";
import type { ChapterEntry } from "@/types";

export default function ChapterOrganizer({ novelId, entries, initialId, onClose, onSave }: {
  novelId: number; entries: ChapterEntry[]; initialId: number; onClose: () => void; onSave: (rows: ChapterEntry[]) => void;
}) {
  const { t } = useI18n();
  const initial = entries.find(row => row.id === initialId) ?? entries[0];
  const [id, setId] = useState(initial.id);
  const [volume, setVolume] = useState(initial.volume || "");
  const [flag, setFlag] = useState(initial.needs_revision);
  const [target, setTarget] = useState("");
  const [side, setSide] = useState<"before" | "after">("after");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const volumes = [...new Set(entries.map(e => e.volume).filter(Boolean))];
  const label = (row: ChapterEntry, i: number) => (i + 1) + " · " + (row.title || t("write_untitled_chapter"));
  async function save() {
    setBusy(true); setError("");
    try {
      const rows = await placeChapter(novelId, id, { volume: volume.trim(), needs_revision: flag, relative_to: Number(target) || undefined, side });
      onSave(rows); onClose();
    } catch (e) { setError(apiErrorMessage(e)); } finally { setBusy(false); }
  }
  return <Modal open title={t("ms_organize")} onCancel={onClose} okText={t("ms_save")} cancelText={t("common_cancel")} onOk={save} confirmLoading={busy}>
    <div className="manuscript-fields">
      <label>{t("write_chapters")}<select className="input" aria-label={t("write_chapters")} value={id} onChange={e => {
        const next = entries.find(row => row.id === Number(e.target.value))!;
        setId(next.id); setVolume(next.volume || ""); setFlag(next.needs_revision); setTarget("");
      }}>{entries.map((row, i) => <option value={row.id} key={row.id}>{label(row, i)}</option>)}</select></label>
      <label>{t("ms_volume")}<input className="input" maxLength={120} aria-label={t("ms_volume")} list="volume-choices" value={volume} placeholder={t("ms_no_volume")} onChange={e => { setVolume(e.target.value); setTarget(""); }} /></label>
      <datalist id="volume-choices">{volumes.map(v => <option key={v} value={v} />)}</datalist>
      <label>{t("ms_target")}<select className="input" aria-label={t("ms_target")} value={target} onChange={e => setTarget(e.target.value)}><option value="">{t("ms_keep_order")}</option>
        {entries.map((row, i) => row.id !== id && (row.volume || "") === volume.trim() && <option key={row.id} value={row.id}>{label(row, i)}</option>)}</select></label>
      {target && <div className="ms-switch">{(["before","after"] as const).map(v => <button key={v} aria-pressed={side === v} onClick={() => setSide(v)}>{t("ms_" + v)}</button>)}</div>}
      <label><input type="checkbox" checked={flag} onChange={e => setFlag(e.target.checked)} /> {t("ms_review_flag")}</label>
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>;
}
