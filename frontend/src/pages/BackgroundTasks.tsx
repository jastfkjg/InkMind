import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState, useCallback, useRef } from "react";
import {
  Layout,
  Card,
  Table,
  Button,
  Space,
  Typography,
  Spin,
  Alert,
  Row,
  Col,
  Tag,
  Modal,
  Progress,
  Tooltip,
  Dropdown,
  type TableColumnsType,
} from "antd";
import {
  ReloadOutlined,
  ClockCircleOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  StopOutlined,
  EllipsisOutlined,
} from "@ant-design/icons";

import PageHeading from "@/components/PageHeading";
import AppHeader, { useHeaderTheme } from "@/components/AppHeader";
import { useNavigation } from "@/context/NavigationContext";
import { backDestinationKey } from "@/utils/backDestination";
import "@/styles/workspace-polish.css";
import { useI18n } from "@/i18n";
import {
  apiErrorMessage,
  fetchBackgroundTasks,
  retryBackgroundTask,
  fetchTaskProgress,
  cancelBackgroundTask,
  deleteBackgroundTask,
} from "@/api/client";
import type { BackgroundTask, TaskProgress } from "@/types";

const { Content } = Layout;
const { Title, Text, Paragraph } = Typography;

interface TaskWithProgress extends BackgroundTask {
  progressData?: TaskProgress;
}

const taskPriority = { running: 0, pending: 1, paused: 2, failed: 3, completed: 4, cancelled: 5 };
const isActiveTask = (task: BackgroundTask) => ["running", "pending", "paused"].includes(task.status);

export default function BackgroundTasksPage() {
  const { t, isZh } = useI18n();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const requestedTask = Number(params.get("task"));
  const openedTask = useRef(0);
  const [retrying, setRetrying] = useState<number | null>(null);
  const [retryFailure, setRetryFailure] = useState<{ id: number; message: string } | null>(null);
  const { goBackSmart, lastValidPage } = useNavigation();
  const colors = useHeaderTheme();
  const [tasks, setTasks] = useState<TaskWithProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [taskFilter, setTaskFilter] = useState("all");
  const requestInFlight = useRef(false);
  const [err, setErr] = useState("");
  const [selectedTask, setSelectedTask] = useState<TaskWithProgress | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  useEffect(() => {
    if (!requestedTask || openedTask.current === requestedTask) return;
    const match = tasks.find(task => task.id === requestedTask);
    if (match) { setSelectedTask(match); setDetailModalOpen(true); openedTask.current = requestedTask; }
  }, [requestedTask, tasks]);

  const fmtTime = (iso: string | null) => {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(isZh ? "zh-CN" : "en-US");
  };

  const getStatusInfo = (status: string) => {
    const map: Record<string, { color: string; labelKey: string; icon: React.ReactNode }> = {
      pending: { color: "default", labelKey: "tasks_status_pending", icon: <ClockCircleOutlined /> },
      running: { color: "processing", labelKey: "tasks_status_running", icon: <PlayCircleOutlined /> },
      paused: { color: "warning", labelKey: "tasks_status_paused", icon: <PauseCircleOutlined /> },
      completed: { color: "success", labelKey: "tasks_status_completed", icon: <CheckCircleOutlined /> },
      failed: { color: "error", labelKey: "tasks_status_failed", icon: <CloseCircleOutlined /> },
      cancelled: { color: "default", labelKey: "tasks_status_cancelled", icon: <StopOutlined /> },
    };
    const info = map[status] || { color: "default", labelKey: status, icon: null };
    return { ...info, label: t(info.labelKey) };
  };

  const getTaskTypeLabel = (type: string) => {
    const map: Record<string, string> = {
      single_chapter: "tasks_type_single",
      batch_chapters: "tasks_type_batch",
      rewrite_chapter: "tasks_type_rewrite",
      append_chapter: "tasks_type_append",
    };
    return map[type] ? t(map[type]) : type;
  };

  const translateProgressMessage = (msg: string | null): string => {
    if (!msg) return "-";
    if (isZh) return msg;

    const patterns: Array<{ regex: RegExp; key: string; groups: string[] }> = [
      { regex: /^准备生成章节\.\.\.$/, key: "tasks_progress_preparing", groups: [] },
      { regex: /^正在规划批量章节\.\.\.$/, key: "tasks_progress_planning_batch", groups: [] },
      { regex: /^章节规划完成，开始逐章生成\.\.\.$/, key: "tasks_progress_planning_complete", groups: [] },
      { regex: /^用户或作品不存在$/, key: "tasks_error_user_novel_not_found", groups: [] },
      { regex: /^章节生成失败，未返回章节对象$/, key: "tasks_error_no_chapter_returned", groups: [] },
      { regex: /^章节生成失败$/, key: "tasks_error_generation_failed", groups: [] },
      { regex: /^章节「(.+?)」生成完成$/, key: "tasks_progress_chapter_completed", groups: ["title"] },
      { regex: /^任务已取消，已完成 (\d+) 章$/, key: "tasks_progress_cancelled", groups: ["count"] },
      { regex: /^正在生成第 (\d+)\/(\d+) 章：(.+)$/, key: "tasks_progress_generating", groups: ["idx", "total", "title"] },
      { regex: /^批量生成完成！成功生成 (\d+)\/(\d+) 章$/, key: "tasks_progress_batch_complete", groups: ["completed", "total"] },
      { regex: /^系统错误: (.+)$/, key: "tasks_error_system_error", groups: ["error"] },
    ];

    for (const { regex, key, groups } of patterns) {
      const match = msg.match(regex);
      if (match) {
        const params: Record<string, string> = {};
        groups.forEach((group, idx) => {
          params[group] = match[idx + 1] || "";
        });
        let translated = t(key);
        for (const [k, v] of Object.entries(params)) {
          translated = translated.replace(`{${k}}`, v);
        }
        return translated;
      }
    }

    return msg;
  };

  const loadTasks = useCallback(async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setErr("");
    try {
      const r = await fetchBackgroundTasks({ limit: 50 });

      const tasksWithProgress: TaskWithProgress[] = await Promise.all(
        r.map(async (task) => {
          if (task.status === "pending" || task.status === "running") {
            try {
              const progress = await fetchTaskProgress(task.id);
              return { ...task, progressData: progress };
            } catch {
              return task;
            }
          }
          return task;
        })
      );

      setTasks(tasksWithProgress);
      setSelectedTask((current) => current ? tasksWithProgress.find((task) => task.id === current.id) ?? current : null);
    } catch (e) {
      setErr(apiErrorMessage(e));
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks();

    const interval = setInterval(() => {
      if (!document.hidden) void loadTasks();
    }, 3000);

    return () => clearInterval(interval);
  }, [loadTasks]);

  const bgColor = colors.bgColor;
  const bgLinear = colors.bgLinear;
  const bgRadial = colors.bgRadial;
  const secondaryTextColor = colors.secondaryTextColor;

  const handleCancel = async (taskId: number) => {
    try {
      await cancelBackgroundTask(taskId);
      void loadTasks();
    } catch (e) {
      setErr(apiErrorMessage(e));
    }
  };

  const handleDelete = async (taskId: number) => {
    try {
      await deleteBackgroundTask(taskId);
      setConfirmDeleteId(null);
      void loadTasks();
    } catch (e) {
      setErr(apiErrorMessage(e));
    }
  };

  const openDetail = (task: TaskWithProgress) => {
    setSelectedTask(task);
    setDetailModalOpen(true);
  };

  const runningCount = tasks.filter((t) => t.status === "running" || t.status === "pending").length;
  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const failedCount = tasks.filter((t) => t.status === "failed").length;
  const visibleTasks = tasks
    .filter(task => taskFilter === "all" || (taskFilter === "active" ? isActiveTask(task) : task.status === taskFilter))
    .sort((a, b) => taskPriority[a.status] - taskPriority[b.status] || Date.parse(b.created_at) - Date.parse(a.created_at));

  const retry = async (task: TaskWithProgress) => {
    if (retrying !== null) return;
    setRetrying(task.id); setRetryFailure(null); setErr("");
    try {
      const updated = await retryBackgroundTask(task.id);
      setTasks((items) => items.map((item) => item.id === updated.id ? updated : item));
      setSelectedTask((current) => current?.id === updated.id ? updated : current);
      void loadTasks();
    } catch (error) {
      setRetryFailure({ id: task.id, message: apiErrorMessage(error) });
    }
    finally { setRetrying(null); }
  };
  const resultChapters = (task: TaskWithProgress) => task.task_items.filter((item) => item.status === "completed" && item.chapter_id);
  const resultLink = (task: TaskWithProgress) => {
    const chapter = resultChapters(task)[0];
    return `/novels/${task.novel_id}/write${chapter ? `?chapter=${chapter.chapter_id}${task.preview_only ? `&reviewTask=${task.id}` : ""}` : ""}`;
  };
  const taskActions = (task: TaskWithProgress) => <Space wrap size={4}>
    {resultChapters(task).length > 0 && <Button type="link" size="small" onClick={() => nav(resultLink(task))}>{t(task.preview_only ? "task_review_here" : "tasks_open_result")}</Button>}
    {["failed", "cancelled"].includes(task.status) && <>
      {task.retryable ? <Button size="small" aria-label={t("tasks_retry")} aria-busy={retrying === task.id} loading={retrying === task.id} disabled={retrying !== null} onClick={() => void retry(task)}>{t("tasks_retry")}</Button>
        : <Tooltip title={t("tasks_legacy_retry")}><Button type="link" size="small" onClick={() => nav(resultLink(task))}>{t("tasks_return_work")}</Button></Tooltip>}
      <Button type="link" size="small" onClick={() => nav("/settings")}>{t("tasks_fix_settings")}</Button>
    </>}
  </Space>;

  const columns: TableColumnsType<TaskWithProgress> = [
    {
      title: t("tasks_table_task"),
      dataIndex: "task_type" as const,
      key: "task_type",
      render: (type: string, record: TaskWithProgress) => (
        <div className="task-identity">
          <Text ellipsis title={record.title || `#${record.id}`}>{record.title || `#${record.id}`}</Text>
          <div className="task-context">
            <Link className="task-work-link" to={`/novels/${record.novel_id}/write`}>{record.novel_title || t("novel_untitled")}</Link>
            <span aria-hidden="true">·</span>
            <span>{getTaskTypeLabel(type)}</span>
          </div>
        </div>
      ),
    },
    {
      title: t("task_status_progress"),
      dataIndex: "status" as const,
      key: "status",
      render: (status: string, record: TaskWithProgress) => {
        const info = getStatusInfo(status);
        const progress = status === "running" ? record.progressData?.progress : undefined;

        const retryError = record.retryable && retryFailure?.id === record.id ? retryFailure.message : "";
        const message = retryError || (status === "failed" && record.error_message) || record.progress_message;
        return <div className="task-state" data-status={status}>
          <span className="task-state__label">
            {info.icon} <span>{info.label}</span>
            {progress != null && <span className="task-state__percentage">{Math.round(progress)}%</span>}
          </span>
          {progress != null && <Progress percent={Math.round(progress)} size={["100%", 4]} strokeColor="var(--accent)" showInfo={false} />}
          {record.batch_count > 1 && <Text type="secondary">{t("common_progress_chapters").replace("{completed}", String(record.completed_count)).replace("{total}", String(record.batch_count))}</Text>}
          {message && <Tooltip title={translateProgressMessage(message)}>
            <span className="task-state__message" role={retryError ? "alert" : undefined}>{translateProgressMessage(message)}</span>
          </Tooltip>}
        </div>;
      },
    },
    {
      title: t("tasks_table_tokens"),
      dataIndex: "total_tokens" as const,
      key: "total_tokens",
      responsive: ["lg"],
      render: (n: number) => {
        if (n === 0) return <Text type="secondary">-</Text>;
        return new Intl.NumberFormat(isZh ? "zh-CN" : "en-US").format(n);
      },
      width: 148,
    },
    {
      title: t("tasks_table_created"),
      dataIndex: "created_at" as const,
      key: "created_at",
      responsive: ["xl"],
      render: (time: string) => (
        <time dateTime={time} title={fmtTime(time)}>
          {new Date(time).toLocaleString(isZh ? "zh-CN" : "en-US", {
            month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
          })}
        </time>
      ),
      width: 198,
    },
    {
      title: t("tasks_table_actions"),
      key: "actions",
      align: "right",
      render: (_: unknown, record: TaskWithProgress) => {
        const canRetry = ["failed", "cancelled"].includes(record.status);
        const hasResult = resultChapters(record).length > 0;
        const running = ["pending", "running"].includes(record.status);
        return <div className="task-row-actions">
          {canRetry && record.retryable ? <Button size="small" className="task-retry" aria-label={t("tasks_retry")} aria-busy={retrying === record.id} loading={retrying === record.id} disabled={retrying !== null} onClick={() => void retry(record)}>{t("tasks_retry")}</Button>
            : hasResult ? <Button size="small" onClick={() => nav(resultLink(record))}>{t(record.preview_only ? "task_review_here" : "tasks_open_result")}</Button>
            : canRetry ? <Tooltip title={t("tasks_legacy_retry")}><Button size="small" onClick={() => nav(resultLink(record))}>{t("tasks_return_work")}</Button></Tooltip>
            : <Button size="small" onClick={() => openDetail(record)}>{t("tasks_action_view")}</Button>}
          <Dropdown trigger={["click"]} menu={{ items: [
            { key: "detail", label: t("tasks_action_view"), onClick: () => openDetail(record) },
            ...(canRetry && record.retryable && hasResult ? [{ key: "result", label: t("tasks_open_result"), onClick: () => nav(resultLink(record)) }] : []),
            ...(canRetry ? [{ key: "settings", label: t("tasks_fix_settings"), onClick: () => nav("/settings") }] : []),
            { key: "remove", label: t(running ? "tasks_action_cancel" : "tasks_action_delete"), danger: true,
              onClick: () => running ? void handleCancel(record.id) : setConfirmDeleteId(record.id) },
          ] }}><Button type="text" size="small" icon={<EllipsisOutlined />} aria-label={`${record.title || `#${record.id}`} · ${t("dashboard_more")}`} /></Dropdown>
        </div>;
      },
      width: 230,
    },
  ];

  return (
    <Layout className="management-page tasks-page collection-page"
      style={{
        minHeight: "100vh",
        background: bgColor,
        backgroundImage: bgRadial ? `${bgRadial}, ${bgLinear}` : bgLinear,
        transition: "background-color 0.3s ease",
      }}
    >
      <AppHeader
        back={lastValidPage?.startsWith("/novels/") ? { label: t(backDestinationKey(lastValidPage)), onClick: goBackSmart } : undefined}
        showAssistant
        showNavigation
        disabledMenuItem="tasks"
      />

      <Content className="auxiliary-content"
        style={{
          padding: "2rem",
          maxWidth: 1200,
          margin: "0 auto",
          width: "100%",
        }}
      >
        {err && (
          <Alert
            message={t("common_load_failed")}
            description={err}
            type="error"
            showIcon
            closable
            onClose={() => setErr("")}
            style={{ marginBottom: "1.5rem" }}
          />
        )}

        <PageHeading title={t("nav_background_tasks")} description={t("workspace_task_scope")} actions={
          <div className="task-refresh">
            {runningCount > 0 && <span className="task-filter-bar__refresh">{t("tasks_auto_refresh")}</span>}
            <Button type="text" icon={<ReloadOutlined />} onClick={() => { setLoading(true); void loadTasks(); }} loading={loading}>{t("common_refresh")}</Button>
          </div>
        } />
        <div className="task-filter-bar" role="group" aria-label={t("tasks_list_title")}>
          {["all", "active", "failed", "completed"].map((filter) => <button type="button" key={filter} aria-pressed={taskFilter === filter} onClick={() => setTaskFilter(filter)}>
            {t(`workspace_task_${filter}`)} <span>{filter === "all" ? tasks.length : filter === "active" ? tasks.filter(isActiveTask).length : filter === "failed" ? failedCount : completedCount}</span>
          </button>)}
        </div>
        <Card className="tasks-table-surface">
          <Spin spinning={loading}>
            {!loading && tasks.length === 0 ? (
              <div
                style={{
                  textAlign: "center",
                  padding: "4rem 2rem",
                }}
              >
                <Text
                  type="secondary"
                  style={{
                    fontSize: "1rem",
                    color: secondaryTextColor,
                  }}
                >
                  {t("tasks_empty_full_desc")}
                </Text>
              </div>
            ) : (
              <Table
                key={taskFilter}
                columns={columns}
                locale={{ emptyText: t("workspace_task_no_match") }}
                dataSource={visibleTasks}
                rowKey="id"
                pagination={{
                  defaultPageSize: 20,
                  hideOnSinglePage: visibleTasks.length <= 10,
                  showSizeChanger: true,
                  showTotal: (total) => t("tasks_total_records").replace("{total}", String(total)),
                  pageSizeOptions: ["10", "20", "50"],
                }}
                tableLayout="fixed"
              />
            )}
            {!loading && visibleTasks.length > 0 && visibleTasks.length <= 10 &&
              <p className="task-result-count">{t("tasks_total_records").replace("{total}", String(visibleTasks.length))}</p>}
          </Spin>
        </Card>
      </Content>

      <Modal
        title={
          <Space>
            <Title level={4} style={{ margin: 0 }}>
              {t("tasks_details_title")}
            </Title>
            {selectedTask && (
              <Tag color={getStatusInfo(selectedTask.status).color}>
                {getTaskTypeLabel(selectedTask.task_type)}
              </Tag>
            )}
          </Space>
        }
        open={detailModalOpen}
        onCancel={() => setDetailModalOpen(false)}
        footer={[
          <Button key="close" onClick={() => setDetailModalOpen(false)}>
            {t("common_close")}
          </Button>,
        ]}
        width={700}
      >
        {selectedTask && (
          <div>
            {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}
            {selectedTask.retryable && retryFailure?.id === selectedTask.id &&
              <Alert type="error" showIcon title={retryFailure.message} style={{ marginBottom: 12 }} />}
            <div className="task-detail-actions">{taskActions(selectedTask)}</div>
            <p><Link to={`/novels/${selectedTask.novel_id}/write`}>{selectedTask.novel_title || t("novel_untitled")}</Link></p>
            <Row gutter={[16, 16]}>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_id")}
                </Text>
                <br />
                <Text strong>{selectedTask.id}</Text>
              </Col>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_status")}
                </Text>
                <br />
                <Tag color={getStatusInfo(selectedTask.status).color}>
                  {getStatusInfo(selectedTask.status).icon}{" "}
                  {getStatusInfo(selectedTask.status).label}
                </Tag>
              </Col>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_created")}
                </Text>
                <br />
                <Text>{fmtTime(selectedTask.created_at)}</Text>
              </Col>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_started")}
                </Text>
                <br />
                <Text>{fmtTime(selectedTask.started_at)}</Text>
              </Col>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_completed")}
                </Text>
                <br />
                <Text>{fmtTime(selectedTask.completed_at)}</Text>
              </Col>
              <Col span={12}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_tokens")}
                </Text>
                <br />
                <Text strong style={{ fontFamily: "ui-monospace, monospace" }}>
                  {selectedTask.total_tokens > 0
                    ? new Intl.NumberFormat(isZh ? "zh-CN" : "en-US").format(selectedTask.total_tokens)
                    : "-"}
                </Text>
              </Col>
            </Row>

            <div style={{ marginTop: "1.5rem" }}>
              <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                {t("tasks_details_summary_label")}
              </Text>
              <br />
              <Paragraph ellipsis={{ rows: 3 }} style={{ marginTop: "0.25rem" }}>
                {selectedTask.summary || "-"}
              </Paragraph>
            </div>

            {selectedTask.progress_message && (
              <div style={{ marginTop: "1rem" }}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_progress_message")}
                </Text>
                <br />
                <Text style={{ marginTop: "0.25rem" }}>
                  {translateProgressMessage(selectedTask.progress_message)}
                </Text>
              </div>
            )}

            {selectedTask.error_message && (
              <Alert
                message={t("tasks_details_error")}
                description={translateProgressMessage(selectedTask.error_message)}
                type="error"
                showIcon
                style={{ marginTop: "1.5rem" }}
              />
            )}

            {selectedTask.batch_count > 1 && selectedTask.task_items && selectedTask.task_items.length > 0 && (
              <div style={{ marginTop: "1.5rem" }}>
                <Text type="secondary" style={{ fontSize: "0.85rem" }}>
                  {t("tasks_details_chapters_list")
                    .replace("{completed}", String(selectedTask.completed_count))
                    .replace("{total}", String(selectedTask.batch_count))}
                </Text>
                <div
                  style={{
                    marginTop: "0.5rem",
                    maxHeight: 300,
                    overflow: "auto",
                  }}
                >
                  {selectedTask.task_items.map((item, idx) => (
                    <Card
                      key={item.id}
                      size="small"
                      style={{ marginBottom: "0.5rem" }}
                      title={
                        <Space>
                          <Text strong>{t("tasks_details_chapter_num").replace("{n}", String(idx + 1))}</Text>
                          <Tag color={getStatusInfo(item.status).color}>
                            {getStatusInfo(item.status).label}
                          </Tag>
                        </Space>
                      }
                    >
                      {item.status === "completed" && item.chapter_id && <Link to={`/novels/${selectedTask.novel_id}/write?chapter=${item.chapter_id}${selectedTask.preview_only ? `&reviewTask=${selectedTask.id}` : ""}`}>{t(selectedTask.preview_only ? "task_review_here" : "tasks_open_result")}</Link>}
                      {item.generated_title && (
                        <div>
                          <Text type="secondary">{t("tasks_details_chapter_title_label")}</Text>
                          <Text strong>{item.generated_title}</Text>
                        </div>
                      )}
                      {item.summary && (
                        <div>
                          <Text type="secondary">{t("tasks_details_chapter_summary_label")}</Text>
                          <Text ellipsis>{item.summary}</Text>
                        </div>
                      )}
                      {item.error_message && (
                        <Alert
                          message={item.error_message}
                          type="error"
                          showIcon
                          style={{ marginTop: "0.5rem" }}
                        />
                      )}
                    </Card>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        title={t("tasks_delete_confirm_title")}
        open={confirmDeleteId !== null}
        onOk={() => confirmDeleteId !== null && void handleDelete(confirmDeleteId)}
        onCancel={() => setConfirmDeleteId(null)}
        okText={t("tasks_action_delete")}
        cancelText={t("common_cancel")}
        okButtonProps={{ danger: true }}
      >
        <Paragraph>
          {t("tasks_delete_confirm_content")}
        </Paragraph>
      </Modal>
    </Layout>
  );
}
