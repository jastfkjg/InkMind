import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Layout,
  Card,
  Typography,
  Button,
  Empty,
  Spin,
  Alert,
  Tooltip,
  message,
  Modal,
  Input,
  Select,
  Dropdown,
} from "antd";
import {
  PlusOutlined,
  CommentOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  UploadOutlined,
  ExportOutlined,
  DeleteOutlined,
  EllipsisOutlined,
  AppstoreOutlined,
  UnorderedListOutlined,
  SettingOutlined,
  PushpinOutlined,
  PushpinFilled,
  InboxOutlined,
  UndoOutlined,
  SearchOutlined,
  ArrowRightOutlined,
} from "@ant-design/icons";
import {
  apiErrorMessage,
  createNovel,
  deleteNovel,
  fetchNovels,
  updateNovel,
} from "@/api/client";
import ImportManuscriptModal from "@/components/ImportManuscriptModal";
import AppHeader, { useHeaderTheme } from "@/components/AppHeader";
import ExportNovelModal from "@/components/ExportNovelModal";
import { QuotaWarning } from "@/components/QuotaWarning";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";
import type { Novel, NovelListItem } from "@/types";
import { novelPrimaryHref } from "@/utils/novelSetup";
import { readPosition, sessionKey } from "@/utils/writeSession";
import { relativeEditTime } from "@/utils/relativeTime";
import { excerptsEnabled, libraryExcerpt, setExcerptsEnabled } from "@/utils/libraryExcerpt";
import "@/styles/library-organize.css";
import "@/styles/collection.css";

const { Content } = Layout;
const { Title } = Typography;

export default function Dashboard() {
  const { user, logout } = useAuth();
  const { t, language } = useI18n();
  const colors = useHeaderTheme();
  const [novels, setNovels] = useState<NovelListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [rename, setRename] = useState<NovelListItem | null>(null);
  const [bookTitle, setBookTitle] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renaming, setRenaming] = useState(false);
  async function saveName() {
    if (!rename || renaming) return;
    if (!bookTitle.trim()) { setRenameError(t("ms_rename_error")); return; }
    setRenaming(true);
    try {
      const updated = await updateNovel(rename.id, { title: bookTitle.trim() });
      setNovels(rows => rows.map(row => row.id === updated.id ? { ...row, ...updated } : row));
      setRename(null);
    } catch (e) { setRenameError(apiErrorMessage(e)); }
    finally { setRenaming(false); }
  }
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [organizing, setOrganizing] = useState<Set<number>>(new Set());
  const [scope, setScope] = useState<"active" | "archived">("active");
  const [modal, modalContextHolder] = Modal.useModal();
  const [messageApi, messageContextHolder] = message.useMessage();
  const [exportNovel, setExportNovel] = useState<Novel | null>(null);
  const nav = useNavigate();
  const [view, setView] = useState<"grid" | "list">(() => {
    try { return localStorage.getItem("inkmind_library_view") === "grid" ? "grid" : "list"; } catch { return "list"; }
  });
  useEffect(() => { try { localStorage.setItem("inkmind_library_view", view); } catch { /* optional preference */ } }, [view]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("recent");
  const activeNovels = useMemo(() => novels.filter((novel) => !novel.is_archived), [novels]);
  const archivedCount = novels.length - activeNovels.length;
  const recentNovel = useMemo(() => activeNovels
    .filter((novel) => novel.chapter_count > 0)
    .sort((a, b) => Date.parse(b.last_edited_at || b.updated_at) - Date.parse(a.last_edited_at || a.updated_at))[0], [activeNovels]);
  const visibleNovels = useMemo(() => novels
    .filter((novel) => Boolean(novel.is_archived) === (scope === "archived"))
    .filter((novel) => `${novel.title} ${novel.genre}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)) ||
      (sort === "title" ? a.title.localeCompare(b.title) : Date.parse(b.last_edited_at || b.updated_at) - Date.parse(a.last_edited_at || a.updated_at))), [novels, query, sort, scope]);

  const featured = !loading && scope === "active" && !query.trim() && sort === "recent" ? recentNovel : undefined;
  const remaining = featured ? visibleNovels.filter((novel) => novel.id !== featured.id) : visibleNovels;
  const [showExcerpt, setShowExcerpt] = useState(() => !!user && excerptsEnabled(user.id));
  const excerpt = featured && showExcerpt && user ? libraryExcerpt(user.id, featured) : "";

  function writingEntry(novel: NovelListItem, lastEdit = false): string {
    const position = user ? readPosition(localStorage, sessionKey(user.id, novel.id)) : null;
    const chapterId = lastEdit ? novel.last_chapter_id : position?.chapterId ?? novel.last_chapter_id;
    return novelPrimaryHref(novel) + (chapterId ? `?chapter=${chapterId}` : "");
  }

  async function organize(novel: NovelListItem, change: { is_pinned?: boolean; is_archived?: boolean }) {
    if (organizing.has(novel.id)) return;
    setOrganizing((previous) => new Set(previous).add(novel.id));
    setErr("");
    try {
      const updated = await updateNovel(novel.id, change);
      setNovels((previous) => previous.map((item) => item.id === novel.id ? { ...item, ...updated } : item));
      messageApi.success(t(change.is_archived === true ? "library_organized_archived" :
        change.is_archived === false ? "library_organized_restored" :
        change.is_pinned ? "library_organized_pinned" : "library_organized_unpinned"));
    } catch (error) {
      setErr(apiErrorMessage(error));
      messageApi.error(t("operation_failed_title"));
    } finally {
      setOrganizing((previous) => { const next = new Set(previous); next.delete(novel.id); return next; });
    }
  }

  async function load() {
    setErr("");
    try {
      const list = await fetchNovels();
      setNovels(list);
    } catch (e) {
      setErr(apiErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function onCreate() {
    setCreating(true);
    try {
      const n = await createNovel({ title: t("dashboard_untitled"), create_first_chapter: true });
      messageApi.success(t("create_novel_success"));
      nav(novelPrimaryHref(n));
    } catch (e) {
      setErr(apiErrorMessage(e));
      messageApi.error(t("dashboard_create_failed"));
    } finally {
      setCreating(false);
    }
  }

  function showDeleteConfirm(novel: Novel) {
    modal.confirm({
      title: t("dashboard_delete_confirm_title"),
      content: t("dashboard_delete_confirm_content").replace("{title}", novel.title || t("dashboard_untitled")),
      okText: t("dashboard_yes_delete"),
      okType: "danger",
      cancelText: t("common_cancel"),
      async onOk() {
        try {
          await deleteNovel(novel.id);
          setNovels((prev) => prev.filter((x) => x.id !== novel.id));
          messageApi.success(t("dashboard_delete_success"));
        } catch (e) {
          setErr(apiErrorMessage(e));
          messageApi.error(t("dashboard_delete_failed"));
        }
      },
    });
  }

  function novelMenu(novel: NovelListItem) {
    return (
      <Dropdown trigger={["click"]} menu={{ items: [
        { key: "studio", icon: <CommentOutlined />, label: t("studio_discuss"), onClick: () => nav(`/chat?novel=${novel.id}`) },
        { key: "rename", icon: <EditOutlined />, label: t("ms_rename"), onClick: () => { setRename(novel); setBookTitle(novel.title); setRenameError(""); } },
        { key: "pin", icon: novel.is_pinned ? <PushpinFilled /> : <PushpinOutlined />, label: t(novel.is_pinned ? "library_unpin" : "library_pin"), disabled: organizing.has(novel.id), onClick: () => organize(novel, { is_pinned: !novel.is_pinned }) },
        { key: "archive", icon: novel.is_archived ? <UndoOutlined /> : <InboxOutlined />, label: t(novel.is_archived ? "library_restore" : "library_archive"), disabled: organizing.has(novel.id), onClick: () => organize(novel, { is_archived: !novel.is_archived }) },
        ...(novel.id === featured?.id ? [{
          key: "excerpt",
          icon: showExcerpt ? <EyeInvisibleOutlined /> : <EyeOutlined />,
          label: t(showExcerpt ? "library_recent_excerpt_hide" : "library_recent_excerpt_show"),
          onClick: () => {
            if (user) setExcerptsEnabled(user.id, !showExcerpt);
            setShowExcerpt(!showExcerpt);
          },
        }] : []),
        { type: "divider" },
        { key: "settings", icon: <SettingOutlined />, label: t("nav_settings"), onClick: () => nav(`/novels/${novel.id}/settings`) },
        { key: "export", icon: <ExportOutlined />, label: t("dashboard_export_novel"), onClick: () => setExportNovel(novel) },
        { key: "delete", icon: <DeleteOutlined />, label: t("dashboard_delete_novel"), danger: true, onClick: () => showDeleteConfirm(novel) },
      ] }}>
        <Button type="text" className="library-item__more" icon={<EllipsisOutlined />} loading={organizing.has(novel.id)} disabled={organizing.has(novel.id)} aria-label={`${novel.title} · ${t("dashboard_more")}`} />
      </Dropdown>
    );
  }

  return (
    <Layout className="dashboard-layout paper-ui collection-page" style={{ minHeight: "100vh", background: colors.bgColor }}>
      {modalContextHolder}
      {messageContextHolder}
      <AppHeader
        showNavigation
        padding="0 1.5rem"
        onLogout={logout}
      />
      <Content className="dashboard-content library-content">
        {err && <Alert message={t("operation_failed_title")} description={err} type="error" showIcon />}
        <QuotaWarning />
        <div className="library-heading">
          <Title level={1}>{t("dashboard_title")}</Title>
          <div className="library-heading-actions">
            <Button type="text" icon={<UploadOutlined aria-hidden="true" />} onClick={() => setImporting(true)}>{t("imp_title")}</Button>
            <Button type={featured ? "default" : "primary"} icon={<PlusOutlined />} onClick={onCreate} loading={creating}>{t("dashboard_create_novel")}</Button>
          </div>
        </div>
        {featured && (
          <section className="library-item library-recent" aria-label={t("library_recent_continue")}>
            <div className="library-recent__main">
              <div className="library-recent__label">
                <EditOutlined aria-hidden="true" />{t("library_recent_continue")}
                <span aria-hidden="true">·</span>
                <time dateTime={featured.last_edited_at}>{relativeEditTime(featured.last_edited_at, language)}</time>
                {featured.is_pinned && <PushpinFilled aria-label={t("library_pinned")} />}
              </div>
              <div className="library-recent__title">
                <Link to={writingEntry(featured, true)} title={featured.title || t("dashboard_untitled")}>{featured.title || t("dashboard_untitled")}</Link>
                <span>{featured.last_chapter_title || t("write_untitled_chapter")}</span>
              </div>
              {excerpt && <blockquote>{excerpt}</blockquote>}
              <div className="library-recent__meta">
                {featured.genre && <span>{featured.genre}</span>}
                <span>{t("library_chapters").replace("{count}", String(featured.chapter_count))}</span>
                <span aria-hidden="true">·</span>
                <span>{t("library_words").replace("{count}", (featured.total_words ?? 0).toLocaleString(language))}</span>
              </div>
            </div>
            <Link className="library-continue" to={writingEntry(featured)}>{t("dashboard_write")}<ArrowRightOutlined aria-hidden="true" /></Link>
            <div className="library-recent__actions">{novelMenu(featured)}</div>
          </section>
        )}
        <div className={`library-toolbar library-toolbar--${view}`}>
          <div className="library-scope-tabs" role="group" aria-label={t("library_organization")}>
            <Button type="text" aria-pressed={scope === "active"} onClick={() => setScope("active")}>{t("library_active")}<span>{activeNovels.length}</span></Button>
            <Button type="text" aria-pressed={scope === "archived"} onClick={() => setScope("archived")}>{t("library_archived")}<span>{archivedCount}</span></Button>
          </div>
          <div className="dashboard-controls">
            <Input type="search" prefix={<SearchOutlined aria-hidden="true" />} allowClear value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("dashboard_search")} aria-label={t("dashboard_search")} />
            <Select value={sort} variant="borderless" onChange={setSort} aria-label={t("dashboard_sort")} options={[
              { value: "recent", label: t("dashboard_sort_recent") }, { value: "title", label: t("dashboard_sort_title") },
            ]} />
            <div className="library-view-switch" role="group" aria-label={t("library_view")}>
              <Tooltip title={t("library_grid")}><Button icon={<AppstoreOutlined />} aria-label={t("library_grid")} aria-pressed={view === "grid"} type="text" onClick={() => setView("grid")} /></Tooltip>
              <Tooltip title={t("library_list")}><Button icon={<UnorderedListOutlined />} aria-label={t("library_list")} aria-pressed={view === "list"} type="text" onClick={() => setView("list")} /></Tooltip>
            </div>
          </div>
        </div>
        {scope === "archived" && <p className="library-archive-hint"><InboxOutlined aria-hidden="true" />{t("library_archive_hint")}</p>}
        <Spin spinning={loading}>
          {!loading && novels.length === 0 ? (
            <div className="library-empty">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<><Title level={4}>{t("dashboard_no_novels")}</Title><p>{t("library_empty_hint")}</p></>} />
              <Button type="primary" onClick={onCreate} loading={creating}>{t("dashboard_create_novel")}</Button>
            </div>
          ) : visibleNovels.length === 0 && !loading ? (
            <div className="library-organized-empty">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query.trim() ? t("write_search_empty") : t(scope === "archived" ? "library_archive_empty" : "library_active_empty")} />
              {!query.trim() && scope === "active" && archivedCount > 0 && <Button onClick={() => setScope("archived")}>{t("library_view_archived")}</Button>}
            </div>
          ) : (
            <div className={`library-items library-items--${view}`}>
              {remaining.map((novel) => {
                const entry = writingEntry(novel);
                const edited = novel.last_edited_at || novel.updated_at;
                return (
                  <Card key={novel.id} className="library-item" size="small">
                    {view === "list" && <span className="library-cover" aria-hidden="true">
                      <span>{novel.title || t("dashboard_untitled")}</span>
                    </span>}
                    <div className="library-item__eyebrow" hidden={!novel.genre && !novel.is_pinned}>
                      {novel.genre && <span>{novel.genre}</span>}
                      {novel.is_pinned && <Tooltip title={t("library_pinned")}><PushpinFilled role="img" aria-label={t("library_pinned")} className="library-item__pin" /></Tooltip>}
                    </div>
                    <div className="library-item__main">
                      <div className="library-item__title">
                        <Link to={entry} title={novel.title || t("dashboard_untitled")}>{novel.title || t("dashboard_untitled")}</Link>
                        {(novel.genre || novel.is_pinned) && <small className="library-title-genre">{novel.is_pinned && <PushpinFilled aria-label={t("library_pinned")} />} {novel.genre}</small>}
                      </div>
                      <p className="library-item__description">{novel.background?.trim() || t("library_description_empty")}</p>
                      <div className="library-item__progress">
                        <span>{t("library_chapters").replace("{count}", String(novel.chapter_count ?? 0))}</span>
                        <span aria-hidden="true">·</span>
                        <span>{t("library_words").replace("{count}", (novel.total_words ?? 0).toLocaleString(language))}</span>
                      </div>
                      {(view === "grid" || !!novel.last_chapter_id) && <p className="library-item__chapter" title={novel.last_chapter_title || undefined}>
                        {novel.last_chapter_id ? t("library_last_chapter").replace("{title}", novel.last_chapter_title || t("write_untitled_chapter")) : t("library_ready_to_write")}
                      </p>}
                    </div>
                    <div className="library-item__actions">
                      <Tooltip title={new Date(edited).toLocaleString(language)}><time dateTime={edited}>{relativeEditTime(edited, language)}</time></Tooltip>
                      <Link to={entry} className="library-continue">{t(novel.chapter_count ? "dashboard_write" : "library_start_writing")}<ArrowRightOutlined aria-hidden="true" /></Link>
                      {novelMenu(novel)}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </Spin>
      </Content>
      <Modal open={Boolean(rename)} title={t("ms_rename")} okText={t("ms_save")} cancelText={t("common_cancel")} confirmLoading={renaming} onOk={saveName} onCancel={() => { if (!renaming) setRename(null); }} afterOpenChange={open => { if (open) document.getElementById("library-rename")?.focus(); }}>
        <label htmlFor="library-rename">{t("novel_title")}</label>
        <Input id="library-rename" maxLength={512} value={bookTitle} onChange={e => { setBookTitle(e.target.value); setRenameError(""); }} onPressEnter={saveName} />
        {renameError && <p role="alert">{renameError}</p>}
      </Modal>
      {importing && <ImportManuscriptModal onClose={() => setImporting(false)} onImported={(novel, chapter) => nav(`/novels/${novel}/write?chapter=${chapter}`)} />}
      {exportNovel && <ExportNovelModal novel={exportNovel} onClose={() => setExportNovel(null)} />}
    </Layout>
  );
}
