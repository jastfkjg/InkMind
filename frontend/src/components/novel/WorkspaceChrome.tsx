import { memo, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { App, Dropdown } from "antd";
import { ArrowLeftOutlined, DownOutlined, EditOutlined, MenuFoldOutlined, MenuOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import { apiErrorMessage, fetchNovels } from "@/api/client";
import { AccountControls } from "@/components/AppHeader";
import { useI18n } from "@/i18n";
import type { Novel } from "@/types";

type Props = { novel: Novel | null; children: ReactNode };
const sections = ["write", "settings", "people", "memos"] as const;

function WorkSwitcher({ novel }: { novel: Novel }) {
  const { message } = App.useApp();
  const { t } = useI18n();
  const nav = useNavigate();
  const [works, setWorks] = useState<Novel[]>([]);
  return <Dropdown trigger={["click"]} onOpenChange={open => {
    if (open) fetchNovels().then(setWorks).catch(error => message.error(apiErrorMessage(error)));
  }} menu={{
    selectedKeys: [String(novel.id)],
    items: (works.length ? works : [novel]).filter(work => !work.is_archived || work.id === novel.id)
      .map(work => ({ key: String(work.id), label: work.title || t("novel_untitled") })),
    onClick: ({ key }) => { if (Number(key) !== novel.id) nav(`/novels/${key}/write`); },
  }}>
    <button className="workspace-book" aria-label={`${t("workspace_switch")} · ${novel.title}`} title={novel.title}>
      <span>{novel.title || t("novel_untitled")}</span><DownOutlined />
    </button>
  </Dropdown>;
}

export function WorkspaceSidebar({ novel, children, onClose, count, hidden, id }: Props & {
  onClose: () => void; count?: number; hidden?: boolean; id: string;
}) {
  const { t } = useI18n();
  return <div id={id} className="workspace-sidebar" hidden={hidden}>
    <div className="workspace-sidebar-top">
      <Link to="/library" aria-label={t("workspace_library")}><ArrowLeftOutlined />{t("ui_library")}</Link>
      <button onClick={onClose} aria-label={t("write_close_sidebar")} title={t("write_close_sidebar")}><MenuFoldOutlined /></button>
    </div>
    {novel && <div className="workspace-book-info">
      <WorkSwitcher novel={novel} />
      <small>{[novel.genre, count != null && t("desk_chapters").replace("{n}", String(count))].filter(Boolean).join("　·　")}</small>
    </div>}
    <div className="workspace-navigation">{children}</div>
    <div className="workspace-account"><AccountControls /></div>
  </div>;
}

export const WorkspaceHeader = memo(function WorkspaceHeader({ novel, children, onOpen, collapsed, sidebarId, autoCollapsed }: Props & {
  onOpen: () => void; collapsed: boolean; sidebarId: string; autoCollapsed?: boolean;
}) {
  const { t } = useI18n();
  const { novelId } = useParams();
  const { pathname } = useLocation();
  const nav = useNavigate();
  const path = `/novels/${novelId}/`;
  const current = sections.find(key => pathname.startsWith(path + key)) || "write";
  const items = sections.map(key => ({ key, label: t("novel_tab_" + key) }));
  const sameWritePage = (key: string) => key === "write" && current === key;
  return <header role="banner" className="workspace-header">
    {collapsed && <button className="workspace-open" onClick={onOpen} aria-controls={sidebarId}
      title={t(autoCollapsed ? "write_layout_auto_collapsed" : "write_open_sidebar")} aria-label={t("write_open_sidebar")}>
      <MenuUnfoldOutlined className="workspace-wide" /><MenuOutlined className="workspace-small" />
    </button>}
    <nav className="workspace-tabs" aria-label={t("ui_navigation")}>
      {items.map(({ key, label }) => <NavLink key={key} to={path + key} onClick={event => { if (sameWritePage(key)) event.preventDefault(); }}>
        {current === key && key === "write" && <EditOutlined aria-hidden="true" />}{label}
      </NavLink>)}
    </nav>
    <Dropdown trigger={["click"]} menu={{ items, selectedKeys: [current], onClick: ({ key }) => { if (!sameWritePage(key)) nav(path + key); } }}>
      <button className="workspace-mobile-book" aria-label={`${t("ui_navigation")} · ${novel?.title || ""}`}>
        <span>{novel?.title || t("novel_untitled")}</span><DownOutlined />
      </button>
    </Dropdown>
    <div className="workspace-actions">{children}</div>
  </header>;
});
