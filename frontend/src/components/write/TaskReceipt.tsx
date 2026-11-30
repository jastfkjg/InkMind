import { useEffect, useState } from "react";
import { isAxiosError } from "axios";
import { Link } from "react-router-dom";
import { fetchBackgroundTask } from "@/api/client";
import { useI18n } from "@/i18n";
import type { BackgroundTask } from "@/types";

export default function TaskReceipt({ initial, onOpen, onDismiss }: {
  initial: BackgroundTask; onOpen: (task: BackgroundTask) => void; onDismiss: () => void;
}) {
  const { t } = useI18n();
  const [task, setTask] = useState(initial);
  const [offline, setOffline] = useState(false);
  const [removed, setRemoved] = useState(false);
  useEffect(() => {
    let live = true;
    let timer: number;
    async function check() {
      try {
        const next = await fetchBackgroundTask(initial.id);
        if (!live) return;
        setTask(next); setOffline(false);
        if (["completed", "failed", "cancelled"].includes(next.status)) return;
      } catch (error) {
        if (!live) return;
        if (isAxiosError(error) && error.response?.status === 404) { setRemoved(true); return; }
        setOffline(true);
      }
      if (live) timer = window.setTimeout(check, 3000);
    }
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [initial.id]);
  const ready = task.status === "completed" && task.task_items.some(item => item.status === "completed" && item.chapter_id);
  return <div className="writer-notice">
    <span role="status">{t(removed ? "task_removed_here" : offline ? "task_status_unavailable" : ready ? "task_ready_here" : task.status === "pending" ? "task_queued_here" : "tasks_status_" + task.status)}</span>
    {ready && <button onClick={() => onOpen(task)}>{t(task.preview_only ? "task_review_here" : "task_other_chapter")}</button>}
    {!removed && <Link to={`/tasks?task=${task.id}`}>{t("task_progress_here")}</Link>}
    <button className="writer-notice__close" aria-label={t("write_close")} onClick={onDismiss}>×</button>
  </div>;
}
