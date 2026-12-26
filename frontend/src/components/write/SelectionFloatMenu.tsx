import { memo, useLayoutEffect, useRef, type RefObject } from "react";
import { CommentOutlined, MessageOutlined, ReadOutlined, EditOutlined, FileTextOutlined, HighlightOutlined, PlusOutlined } from "@ant-design/icons";
import { useI18n } from "@/i18n";
import type { SelectionAiMode } from "./types";

interface SelectionFloatMenuProps {
  editorRef: RefObject<HTMLTextAreaElement>;
  top: number;
  left: number;
  busy: boolean;
  onRunAi: (mode: SelectionAiMode) => void;
  onChat?: () => void;
  onSources?: () => void;
  onAddToMemo: () => void;
  onAnnotate: () => void;
}

function SelectionFloatMenu({ editorRef, top, left, busy, onRunAi, onChat, onSources, onAddToMemo, onAnnotate }: SelectionFloatMenuProps) {
  const { t, language } = useI18n();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    const card = editor?.closest(".write-editor-card");
    const bar = menu.current;
    if (!editor || !card || !bar) return;
    const viewport = window.visualViewport;
    const place = () => {
      const bounds = card.getBoundingClientRect();
      const text = editor.getBoundingClientRect();
      const yMin = Math.max(bounds.top, viewport?.offsetTop ?? 0);
      const yMax = Math.min(bounds.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight));
      // Measure the localised labels, then prefer the margin nearest the selection.
      bar.classList.add("is-rail");
      const railWidth = bar.offsetWidth, railHeight = bar.offsetHeight;
      const spaceLeft = text.left - bounds.left, spaceRight = bounds.right - text.right;
      const room = railWidth + 36;
      if (innerWidth >= 900 && Math.max(spaceLeft, spaceRight) >= room && yMax - yMin >= railHeight + 16) {
        const onLeft = spaceRight < room || (spaceLeft >= room && left <= text.left + text.width / 2);
        bar.style.left = (onLeft ? text.left - 24 - railWidth : text.right + 24) + "px";
        bar.style.top = Math.max(yMin + 8, Math.min(top, yMax - railHeight - 8)) + "px";
      } else {
        bar.classList.remove("is-rail");
        bar.style.left = (bounds.left + bounds.width / 2) + "px";
        const bottom = yMax - bar.offsetHeight - 4;
        // Leave the last selected line visible, even above a mobile keyboard.
        const y = top + 56 > bottom ? text.top - bar.offsetHeight : bottom;
        bar.style.top = Math.max(yMin, y) + "px";
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(editor);
    observer.observe(card);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [top, left, editorRef, language, Boolean(onChat)]);

  return (
    <div className="write-selection-float" ref={menu} role="toolbar" aria-label={t("selection_actions")}
      onMouseDown={e => e.preventDefault()}>
      <button type="button" className="write-selection-float__item" disabled={busy} onClick={onAnnotate} aria-label={t("ms_add_note")}>
        <CommentOutlined aria-hidden />{t("selection_short_note")}
      </button>
      <button type="button" className="write-selection-float__item" disabled={busy} onClick={onAddToMemo} aria-label={t("write_selection_to_memo")}>
        <FileTextOutlined aria-hidden />{t("selection_short_memo")}
      </button>
      <div className="write-selection-ai" role="group" aria-label={t("write_selection_ai_aria")}>
        {onChat && <button type="button" className="write-selection-float__item" disabled={busy} onClick={onChat}>
          <MessageOutlined aria-hidden />{t("desk_ask_selection")}
        </button>}
        <button type="button" className="write-selection-float__item" disabled={busy} onClick={() => onRunAi("rewrite")}>
          <EditOutlined aria-hidden />{t("write_selection_rewrite")}
        </button>
        <button type="button" className="write-selection-float__item" disabled={busy} onClick={() => onRunAi("expand")}>
          <PlusOutlined aria-hidden />{t("write_selection_expand")}
        </button>
        <button type="button" className="write-selection-float__item" disabled={busy} onClick={() => onRunAi("polish")}>
          <HighlightOutlined aria-hidden />{t("write_selection_polish")}
        </button>
        {onSources && <button type="button" className="write-selection-float__item" disabled={busy}
          aria-label={t("ctx_selection")} onClick={onSources}>
          <ReadOutlined aria-hidden />{t("ctx_short")}
        </button>}
      </div>
    </div>
  );
}

export default memo(SelectionFloatMenu);
