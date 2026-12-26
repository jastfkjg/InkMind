import { Link, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { Layout, Alert, Grid } from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { apiErrorMessage, fetchNovel } from "@/api/client";
import AssistantEntry from "@/components/AssistantEntry";
import { WorkspaceHeader, WorkspaceSidebar } from "@/components/novel/WorkspaceChrome";
import RecordNavigation, { RecordNavigationProvider } from "@/components/novel/RecordNavigation";
import { useI18n } from "@/i18n";
import "@/styles/workspace-polish.css";
import type { Novel } from "@/types";

export default function NovelLayout() {
  const { novelId } = useParams();
  const id = Number(novelId);
  const nav = useNavigate();
  const { pathname } = useLocation();
  const { t } = useI18n();
  const writing = pathname.endsWith("/write") || pathname.endsWith("/write/");
  const [novel, setNovel] = useState<Novel | null>(null);
  const [err, setErr] = useState("");
  const wide = !!Grid.useBreakpoint().lg;
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const open = wide ? !collapsed : drawer;
  const toggle = () => wide ? setCollapsed(v => !v) : setDrawer(v => !v);
  useEffect(() => setDrawer(false), [pathname, wide]);
  useEffect(() => {
    if (!drawer) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [drawer]);
  useEffect(() => {
    if (!Number.isFinite(id)) {
      nav("/library", { replace: true });
      return;
    }
    let active = true;
    setErr("");
    setNovel(null);
    fetchNovel(id).then(n => { if (active) setNovel(n); })
      .catch(e => { if (active) setErr(apiErrorMessage(e)); });
    return () => { active = false; };
  }, [id, nav]);

  if (!Number.isFinite(id)) return null;
  const outlet = <Outlet key={id} context={{ novel, setNovel }} />;
  return (
    <Layout className="novel-layout paper-ui">
      {err && <Alert title={t("operation_failed_title")} description={err} type="error" showIcon />}
      {writing ? outlet : (
        <RecordNavigationProvider key={id} onSelect={() => setDrawer(false)}>
          <div className={`workspace-records${!wide ? " is-overlay" : ""}`}>
            {drawer && <button className="workspace-shade" onClick={toggle} aria-label={t("write_close_sidebar")} />}
            {open && <WorkspaceSidebar novel={novel} id="record-directory" onClose={toggle}>
              <RecordNavigation />
            </WorkspaceSidebar>}
            <div className="workspace-document">
              <WorkspaceHeader novel={novel} collapsed={!open} sidebarId="record-directory" onOpen={toggle}>
                <AssistantEntry />
                <Link className="workspace-return" to={`/novels/${id}/write`}><ArrowLeftOutlined />{t("desk_return")}</Link>
              </WorkspaceHeader>
              <Layout.Content className="novel-content">{outlet}</Layout.Content>
            </div>
          </div>
        </RecordNavigationProvider>
      )}
    </Layout>
  );
}
