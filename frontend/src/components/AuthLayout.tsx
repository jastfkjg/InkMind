import type { ReactNode } from "react";
import { BookOutlined } from "@ant-design/icons";
import { useI18n } from "@/i18n";
import AppHeader from "@/components/AppHeader";
import "@/styles/auth.css";

export default function AuthLayout({ title, subtitle, children, footer }: {
  title: string; subtitle: string; children: ReactNode; footer: ReactNode;
}) {
  const { t } = useI18n();
  return <div className="auth-page">
    <AppHeader showAccountMenu={false} leftContent={<span className="auth-brand"><BookOutlined aria-hidden="true" />{t("app_name")}</span>} />
    <main className="auth-content">
      <header className="auth-heading"><h1>{title}</h1><p>{subtitle}</p></header>
      {children}
      <footer className="auth-footer">{footer}</footer>
    </main>
  </div>;
}
