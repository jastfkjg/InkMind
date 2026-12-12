import { CheckOutlined, LeftOutlined, RightOutlined } from "@ant-design/icons";
import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { useI18n } from "@/i18n";
import type { ReviewSegment } from "@/utils/previewReview";
import { reviewRuns, needsSeparateComparison } from "@/utils/reviewPresentation";
import "@/styles/editor-review.css";

export type ReviewView = "draft" | "original" | "diff";
type Props = {
  original: string; draft: string; segments: ReviewSegment[]; rejected: Set<number>;
  view: ReviewView; activeChange: number; disabled: boolean; fontSize: number; lineHeight: number;
  onChoose: (index: number, accept: boolean) => void;
  onView: (view: ReviewView) => void; onLocate: (index: number) => void; onEdit: (text: string) => void;
};

// Paragraph margins are visual only. Keep the actual line breaks in the draft.
const paragraphText = (text: string) => text.replace(/(?:\r?\n)+$/, "");
const showSpaces = (text: string) => text.replace(/\r?\n/g, "↵").replace(/\t/g, "⇥").replace(/\s/g, "·");

const ChangeText = memo(function ChangeText({ segment, active, kept }: { segment: ReviewSegment; active: boolean; kept: boolean }) {
  const { t } = useI18n();
  // A large rewrite may contain hundreds of long paragraphs. Compute the
  // expensive comparisons only for the active paragraph and short edits.
  const runs = useMemo(() => active || segment.before.length + segment.after.length <= 320
    ? reviewRuns(segment) : null, [active, segment]);
  if (runs && !needsSeparateComparison(runs)) {
    return <>{runs.map((run, i) => {
      if (run.kind === "same") return i === runs.length - 1 ? paragraphText(run.text) : run.text;
      const Tag = run.kind === "remove" ? "del" : "ins";
      return <Tag key={i} title={t(run.kind === "remove" ? "review_original" : "review_proposal")}>
        <mark>{run.text.trim() ? paragraphText(run.text) : showSpaces(run.text)}</mark>
      </Tag>;
    })}</>;
  }
  if (!active) return <>
    <small>{t("review_locate_short")}</small>
    {paragraphText(kept ? segment.before : segment.after) || t(kept ? "review_empty" : "review_delete")}
  </>;
  return <>
    {segment.before && <div className="review-document__before"><small>{t("review_original")}</small>{paragraphText(segment.before)}</div>}
    <div className="review-document__after"><small>{t("review_proposal")}</small>{paragraphText(segment.after) || t("review_delete")}</div>
  </>;
});

export default function ReviewDocument({ original, draft, segments, rejected, view, activeChange, disabled, fontSize, lineHeight, onView, onLocate, onEdit, onChoose }: Props) {
  const { t } = useI18n();
  const scroll = useRef<HTMLDivElement>(null);
  const changes = useMemo(() => segments.flatMap((s, i) => s.changed ? [i] : []), [segments]);
  const current = changes.includes(activeChange) ? activeChange : changes[0];
  const position = changes.indexOf(current);
  const selected = changes.filter((i) => !rejected.has(i)).length;
  useLayoutEffect(() => {
    if (view !== "diff") return;
    const container = scroll.current;
    const target = container?.querySelector<HTMLElement>(`[data-review-segment="${current}"]`);
    if (container && target) container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
  }, [current, view]);

  let changeNumber = 0;
  const progress = t("review_count").replace("{total}", String(changes.length)).replace("{selected}", String(selected));
  return <section className="review-document" aria-label={t("review_workspace")}>
    <div className="review-document__toolbar">
      <div role="group" aria-label={t("review_view")}>
        {(["diff", "original", "draft"] as const).map((value) => <button className="btn btn-ghost" key={value} aria-pressed={view === value} onClick={() => onView(value)}>{t(`review_view_${value}`)}</button>)}
      </div>
      <div className="review-document__navigation">
        <span role="status" title={progress} aria-label={progress}>
          <span className="review-document__nav-label">{t("review_body_changes")} </span>{position + 1} / {changes.length}
        </span>
        <button className="btn btn-ghost" aria-label={t("review_previous")} title={t("review_previous")} disabled={position <= 0} onClick={() => onLocate(changes[position - 1])}><LeftOutlined /></button>
        <button className="btn btn-ghost" aria-label={t("review_next")} title={t("review_next")} disabled={!changes.length || position >= changes.length - 1} onClick={() => onLocate(changes[position + 1])}><RightOutlined /></button>
      </div>
    </div>
    {view === "draft" ? <textarea className="review-document__draft" aria-label={t("ai_stream_edit")} value={draft} disabled={disabled} style={{ fontSize, lineHeight }} onChange={(e) => onEdit(e.target.value)} />
      : <div ref={scroll} className="review-document__reading" tabIndex={0} aria-label={t(`review_view_${view}`)} style={{ fontSize, lineHeight }}>
        {view === "original" ? <div className="review-document__original">{original || t("review_empty")}</div>
          : segments.map((segment, i) => {
            if (!segment.changed) return <div key={i} className="review-document__segment">{paragraphText(segment.after)}</div>;
            const number = String(++changeNumber);
            const active = i === current, kept = rejected.has(i);
            return <div data-review-segment={i} key={i} className={`review-document__segment is-changed${active ? " is-current" : ""}${kept ? " is-rejected" : ""}`}>
              {active ? <>
                <ChangeText segment={segment} active kept={kept} />
                <div className="review-choice" role="group" aria-label={t("review_select_change").replace("{count}", number)}>
                  <button className="btn btn-ghost" disabled={disabled} aria-pressed={kept} onClick={() => onChoose(i, false)}>{kept && <CheckOutlined aria-hidden />}{t("inline_keep")}</button>
                  <button className="btn btn-ghost" disabled={disabled} aria-pressed={!kept} onClick={() => onChoose(i, true)}>{!kept && <CheckOutlined aria-hidden />}{t("inline_take")}</button>
                </div>
              </> : <button className="review-fold" onClick={() => onLocate(i)} aria-label={t("review_item").replace("{n}", number)}>
                <ChangeText segment={segment} active={false} kept={kept} />
                {kept && <small>{t("review_kept_original")}</small>}
              </button>}
            </div>;
          })}
      </div>}
  </section>;
}
