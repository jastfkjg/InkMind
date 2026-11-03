import { useEffect, useState } from "react";
import { Tooltip } from "antd";
import { useI18n } from "@/i18n";
import { chapterSaveTime } from "@/utils/chapterSaveTime";
import { relativeEditTime } from "@/utils/relativeTime";

export type SaveStatus = "saved" | "saving" | "unsaved" | "error";

interface Props {
  status: SaveStatus;
  savedAt: string | undefined;
  preview: boolean;
  busy: boolean;
}

export default function WritingSaveStatus({ status, savedAt, preview, busy }: Props) {
  const { t, language } = useI18n();
  const timestamp = chapterSaveTime(savedAt);
  const [now, setNow] = useState(Date.now);
  const showTime = status === "saved" && !preview && !busy && timestamp !== null;

  // Keep the relative label fresh without re-rendering the manuscript each minute.
  useEffect(() => {
    if (!showTime) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [timestamp, showTime]);

  const label = preview ? t("write_preview_not_saved") : busy ? t("write_ai_working")
    : t({ saved: "write_saved", saving: "write_saving", unsaved: "write_save_pending", error: "write_save_failed" }[status]);
  const relative = timestamp === null ? "" : now - timestamp < 60_000 ? t("write_saved_just_now")
    : relativeEditTime(new Date(timestamp).toISOString(), language, new Date(now));
  const tooltip = timestamp !== null && !preview
    ? t("write_last_successful_save").replace("{time}", new Date(timestamp).toLocaleString(language, { hour12: false }))
    : undefined;
  const visualStatus = preview ? "preview" : busy ? "saving" : status;

  return <Tooltip title={tooltip} trigger={["hover", "focus"]}>
    <span className="write-save-feedback" tabIndex={tooltip ? 0 : undefined}>
      <span className={`write-save-status write-save-status--${visualStatus}`} role="status" aria-live="polite" aria-atomic="true">
        {visualStatus !== "error" && <span className={`write-save-dot write-save-dot--${visualStatus === "preview" ? "unsaved" : visualStatus}`} aria-hidden="true" />}
        {label}
      </span>
      {showTime && <time className="write-save-time" dateTime={new Date(timestamp).toISOString()}><span aria-hidden="true"> · </span>{relative}</time>}
    </span>
  </Tooltip>;
}
