import { DownOutlined } from "@ant-design/icons";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { reviewedContent, type ReviewSegment } from "@/utils/previewReview";
import { reviewLabel } from "@/utils/reviewPresentation";
import type { ChapterEvaluateResult } from "@/api/client";

type Snapshot = { title: string; summary: string; content: string };
type Props = {
  original: Snapshot; proposal: Snapshot; segments: ReviewSegment[];
  rejected: Set<number>; useTitle: boolean; useSummary: boolean; disabled: boolean; activeChange: number;
  report?: ChapterEvaluateResult | null;
  onReview: (rejected: Set<number>, content: string) => void;
  onTitle: (value: boolean) => void; onSummary: (value: boolean) => void; onLocate: (index: number) => void;
};
export default function GenerationReview({ original, proposal, segments, rejected, useTitle, useSummary, disabled, activeChange, report, onReview, onTitle, onSummary, onLocate }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState({ title: false, summary: false });
  const changes = useMemo(() => segments.flatMap((segment, index) => segment.changed
    ? [{ ...segment, index, label: reviewLabel(segment, t) }] : []), [segments, t]);
  const current = activeChange < 0 ? changes[0]?.index : activeChange;
  const activeRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (activeChange >= 0) activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeChange]);
  const update = (next: Set<number>) => onReview(next, reviewedContent(segments, next));
  const toggle = (index: number, checked: boolean) => {
    const next = new Set(rejected);
    if (checked) next.delete(index);
    else next.add(index);
    update(next);
  };
  const fields = (["title", "summary"] as const).filter(field => original[field] !== proposal[field]);
  return <div className="generation-review">
    {report && <details className="review-change">
      <summary>{t("write_deai_score").replace("{score}", String(report.de_ai_score))}</summary>
      <small>{t("write_evaluate_issues")} · {report.issues.length}</small>
      {report.issues.map((issue, index) => <p key={index}><strong>{issue.aspect}</strong><br />{issue.detail}</p>)}
    </details>}
    {changes.length > 0 ? <div className="review-actions">
      <strong>{t("review_body_changes")} · {changes.length}</strong>
      {rejected.size > 0 && <button className="btn btn-ghost" disabled={disabled} onClick={() => update(new Set())}>{t("review_select_all")}</button>}
      {rejected.size < changes.length && <button className="btn btn-ghost" disabled={disabled} onClick={() => update(new Set(changes.map((s) => s.index)))}>{t("review_keep_all")}</button>}
    </div> : <p>{t("review_unchanged")}</p>}
    {changes.map((change, position) => {
      const kept = rejected.has(change.index);
      const active = current === change.index;
      return <section className={`review-change review-change--compact${active ? " is-current" : ""}`} key={change.index} ref={active ? activeRef : undefined}>
        <label>
          <input type="checkbox" aria-label={t("review_change").replace("{count}", String(position + 1))} checked={!kept} disabled={disabled}
            onChange={e => toggle(change.index, e.target.checked)} />
        </label>
        <button className="review-locate" disabled={disabled} aria-current={active ? "true" : undefined} aria-label={t("review_locate").replace("{count}", String(position + 1))} onClick={() => onLocate(change.index)}>
          <strong>{change.label}</strong>
          <span>{(kept ? change.before : change.after).trim() || t(kept ? "review_empty" : "review_delete")}</span>
        </button>
      </section>;
    })}
    {fields.length > 0 && <h4>{t("review_meta_fields")}</h4>}
    {fields.map((field) => <section className="review-change review-meta" key={field}>
      <div className="review-meta__heading">
        <label>
          <input type="checkbox" checked={field === "title" ? useTitle : useSummary} disabled={disabled}
            onChange={(e) => (field === "title" ? onTitle : onSummary)(e.target.checked)} />
          {t(field === "title" ? "review_use_title" : "review_use_summary")}
        </label>
        <button type="button" aria-expanded={expanded[field]} onClick={() => setExpanded(v => ({ ...v, [field]: !v[field] }))}>
          {t(field === "title" ? "review_title_change" : "review_summary_change")}<DownOutlined aria-hidden />
        </button>
      </div>
      {expanded[field] && <>
        <small>{t("review_original")}</small><p>{original[field] || t("review_empty")}</p>
        <small>{t("review_proposal")}</small>
      </>}
      <p>{proposal[field] || t("review_empty")}</p>
    </section>)}
  </div>;
}
