import { useEffect, useMemo, useState } from "react";
import { Modal } from "antd";
import { apiErrorMessage, exportNovelPdfBlob, fetchChapters, fetchNovel } from "@/api/client";
import type { Chapter, Novel } from "@/types";
import { parseChapterRange, buildExportMarkdown, buildExportPlainText, downloadPdfBlob, downloadTextFile, safeExportBaseName, sortChaptersForExport, type ExportFormat } from "@/utils/exportNovel";
import { useI18n } from "@/i18n";
import "@/styles/manuscript.css";

export default function ExportNovelModal({ novel, onClose }: { novel: Novel; onClose: () => void }) {
  const { t, language } = useI18n();
  const [work, setWork] = useState(novel);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [range, setRange] = useState("");
  const [rangeError, setRangeError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [partial, setPartial] = useState(false);
  const [author, setAuthor] = useState(false);
  const [background, setBackground] = useState(true);
  const [format, setFormat] = useState<ExportFormat>("txt");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pdf, setPdf] = useState<{ key: string; blob: Blob; url: string } | null>(null);
  const [pdfError, setPdfError] = useState("");
  const [pdfRetry, setPdfRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    Promise.all([fetchNovel(novel.id), fetchChapters(novel.id)]).then(([n, rows]) => {
      if (!live) return;
      setWork(n); setChapters(sortChaptersForExport(rows)); setPicked(new Set(rows.map(r => r.id))); setReady(true);
    }).catch(e => { if (live) setError(apiErrorMessage(e)); });
    return () => { live = false; };
  }, [novel.id, retry]);
  const list = useMemo(() => partial ? chapters.filter(c => picked.has(c.id)) : chapters, [partial, chapters, picked]);
  const chapterNumbers = useMemo(() => new Map(chapters.map((chapter, index) => [chapter.id, index + 1])), [chapters]);
  const includeBackground = author && background && Boolean(work.background.trim());
  const text = useMemo(() => (format === "md" ? buildExportMarkdown : buildExportPlainText)(work, list, { includeBackground, language, chapterNumbers }), [format, work, list, includeBackground, language, chapterNumbers]);
  const pdfKey = JSON.stringify([work.id, list.map(c => c.id), includeBackground, language]);
  useEffect(() => {
    let live = true;
    let url: string | undefined;
    setPdf(null); setPdfError("");
    if (format === "pdf" && ready && list.length) {
      exportNovelPdfBlob(work.id, list.map(c => c.id), includeBackground, language).then(blob => {
        if (!live) return;
        url = URL.createObjectURL(blob); setPdf({ key: pdfKey, blob, url });
      }).catch(e => { if (live) setPdfError(apiErrorMessage(e)); });
    }
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [format, ready, pdfKey, pdfRetry]);
  const actualPdf = pdf?.key === pdfKey ? pdf : null;
  function download() {
    const name = safeExportBaseName(work.title) + "." + format;
    if (format === "pdf") { if (!actualPdf) return; downloadPdfBlob(actualPdf.blob, name); }
    else downloadTextFile(text, name, format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8");
    onClose();
  }
  const volumes = [...new Set(chapters.map(c => c.volume || ""))];
  const firstPicked = chapters.find(c => picked.has(c.id));
  const selectedVolume = firstPicked && chapters.every(c => (c.volume === firstPicked.volume) === picked.has(c.id))
    ? volumes.indexOf(firstPicked.volume || "") : -1;
  const unappliedRange = partial && Boolean(range.trim());
  function clearRange() { setRange(""); setRangeError(false); }
  function applyRange() {
    const numbers = parseChapterRange(range, chapters.length);
    setRangeError(!numbers);
    if (numbers) { setPicked(new Set(numbers.map(n => chapters[n - 1].id))); clearRange(); }
  }
  return <Modal open className={`manuscript-dialog${expanded ? " proof-expanded" : ""}`} title={expanded ? work.title : t("exportmodal_title")} width={expanded ? 940 : 820} onCancel={expanded ? () => setExpanded(false) : onClose} footer={<>
    <button className="btn btn-ghost" onClick={expanded ? () => setExpanded(false) : onClose}>{t(expanded ? "proof_back_settings" : "exportmodal_close")}</button>{" "}
    <button className="btn btn-primary" disabled={!ready || !list.length || unappliedRange || (format === "pdf" && !actualPdf)} onClick={download}>{t("exportmodal_download")}</button>
  </>}>
    {error ? <p role="alert">{error} <button className="btn btn-ghost" onClick={() => setRetry(v => v + 1)}>{t("management_retry")}</button></p>
      : !ready ? <p role="status">{t("exportmodal_loading_chapters")}</p> : <div className="manuscript-export">
      <div className="manuscript-fields" hidden={expanded}>
        <fieldset><legend>{t("ms_edition")}</legend><div className="ms-switch">{[false, true].map(v => <button key={String(v)} aria-pressed={v === author} onClick={() => setAuthor(v)}>{t(v ? "ms_author" : "ms_reader")}</button>)}</div></fieldset>
        {author && <label><input type="checkbox" checked={background} disabled={!work.background.trim()} onChange={e => setBackground(e.target.checked)} /> {t("ms_include_background")}</label>}
        <fieldset><legend>{t("exportmodal_scope")}</legend><div className="ms-switch">{[false, true].map(v => <button key={String(v)} aria-pressed={v === partial} onClick={() => setPartial(v)}>{t(v ? "exportmodal_scope_partial" : "ms_entire")}</button>)}</div></fieldset>
        {partial && <div className="export-picking">
          {volumes.some(Boolean) && <label>{t("export_by_volume")}<select className="input" aria-label={t("export_by_volume")} value={selectedVolume < 0 ? "" : selectedVolume} onChange={e => {
            const v = volumes[Number(e.target.value)]; setPicked(new Set(chapters.filter(c => (c.volume || "") === v).map(c => c.id))); setRange(""); setRangeError(false);
          }}><option disabled value="">{t("export_choose_volume")}</option>{volumes.map((v,i) => <option value={i} key={v}>{v || t("ms_no_volume")}</option>)}</select></label>}
          <label>{t("export_range")}<span className="export-range"><input className="input" aria-label={t("export_range")} value={range} placeholder="1–5, 8" aria-invalid={rangeError} onKeyDown={e => { if (e.key === "Enter") applyRange(); }} onChange={e => { setRange(e.target.value); setRangeError(false); }} /><button className="btn btn-ghost" disabled={!range.trim()} onClick={applyRange}>{t("export_apply")}</button></span></label>
          {rangeError && <small role="alert" className="form-error">{t("export_range_error").replace("{n}",String(chapters.length))}</small>}
          <div className="ms-links"><button onClick={() => { clearRange(); setPicked(new Set(chapters.map(c => c.id))); }}>{t("exportmodal_select_all")}</button><button onClick={() => { clearRange(); setPicked(new Set()); }}>{t("exportmodal_select_none")}</button></div>
          <div className="ms-chapter-picks">{chapters.map((c, i) => <label key={c.id}><input type="checkbox" checked={picked.has(c.id)} onChange={() => { clearRange(); setPicked(current => { const next = new Set(current); if (next.has(c.id)) next.delete(c.id); else next.add(c.id); return next; }); }} /> {i + 1} · {c.title || t("write_untitled_chapter")}</label>)}</div></div>}
        <label>{t("exportmodal_format")}<select className="input" aria-label={t("exportmodal_format")} value={format} onChange={e => setFormat(e.target.value as ExportFormat)}><option value="txt">TXT</option><option value="md">Markdown</option><option value="pdf">PDF</option></select></label>
      </div>
      <section className="ms-proof"><header><strong>{t("ms_preview")}</strong>{!expanded && !!list.length && <button className="btn btn-ghost" disabled={unappliedRange} onClick={() => setExpanded(true)}>{t("proof_expand")}</button>}<span>{t("ms_chapters").replace("{n}", String(list.length))}</span></header>
        {!list.length ? <p>{t("exportmodal_select_at_least_one")}</p> : format !== "pdf" ? <pre tabIndex={0}>{text}</pre>
          : actualPdf ? <iframe title={t("ms_preview")} src={actualPdf.url + "#page=1&toolbar=0"} /> : pdfError ? <p role="alert">{pdfError} <button className="btn btn-ghost" onClick={() => setPdfRetry(n => n + 1)}>{t("management_retry")}</button></p> : <p role="status">{t("exportmodal_generating")}</p>}
      </section></div>}
  </Modal>;
}
