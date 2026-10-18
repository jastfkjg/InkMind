import { useState, useEffect } from "react";
import { Outlet, useNavigate, useLocation } from "react-router-dom";
import { Layout, Menu, Button } from "antd";
import { TeamOutlined, FileTextOutlined, SafetyOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import AppHeader, { useHeaderTheme } from "@/components/AppHeader";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";
import { useNavigation } from "@/context/NavigationContext";
import { backDestinationKey } from "@/utils/backDestination";
import "@/styles/workspace-polish.css";

const { Sider, Content } = Layout;

export default function AdminLayout() {
  const { user } = useAuth();
  const { t } = useI18n();
  const nav = useNavigate();
  const colors = useHeaderTheme();
  const { goBackSmart, lastValidPage } = useNavigation();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => window.matchMedia("(max-width: 991px)").matches);
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 991px)").matches);

  useEffect(() => { if (user && !user.is_admin) nav("/"); }, [user, nav]);

  const menuItems = [
    { key: "/admin/users", icon: <TeamOutlined />, label: t("nav_admin_users") },
    { key: "/admin/logs", icon: <FileTextOutlined />, label: t("nav_admin_logs") },
  ];
  return <Layout className={`ops-page ops-admin-shell${colors.isDark ? " ops-page--dark" : ""}`} style={{ background: colors.bgColor }}>
    <Sider theme={colors.isDark ? "dark" : "light"} width={184} collapsedWidth={0} trigger={null}
      collapsible collapsed={collapsed} breakpoint="lg" onBreakpoint={(broken) => { setNarrow(broken); setCollapsed(broken); }}>
      <div className="admin-sidebar-brand"><SafetyOutlined aria-hidden="true" /><span>{t("nav_admin")}</span></div>
      <Menu mode="inline" selectedKeys={[location.pathname.startsWith("/admin/logs") ? "/admin/logs" : "/admin/users"]}
        items={menuItems} onClick={({ key }) => { nav(key); if (narrow) setCollapsed(true); }} />
    </Sider>
    <Layout style={{ background: colors.bgColor }}>
      <AppHeader back={{ label: t(backDestinationKey(lastValidPage)), onClick: goBackSmart }} leftContent={
        <div className="admin-header-title">
          <Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} aria-label={t("ui_navigation")}
            aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)} />
          <span>{t("nav_admin")}</span>
        </div>
      } />
      <Content className="admin-main"><div className="ops-admin-content"><Outlet /></div></Content>
    </Layout>
  </Layout>;
}
