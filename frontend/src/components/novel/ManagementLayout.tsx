import type { ReactNode } from "react";
import { Button, Spin } from "antd";
import { ArrowLeftOutlined, CheckOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import { useI18n } from "@/i18n";

export function ManagementPage({ title, back, description, count, action, className = "", children }: {
  title: string; back?: { path: string; label: string }; description?: string; count?: string;
  action?: ReactNode; className?: string; children: ReactNode;
}) {
  return <div className={`novel-management-page ${className}`}>
    <header className="novel-page-heading">
      <div><div className="novel-page-heading__title">
        <h1 aria-label={back ? title : undefined}>
          {back ? <Link className="novel-back-link" to={back.path} aria-label={back.label} title={back.label}>
            <ArrowLeftOutlined aria-hidden />{title}
          </Link> : title}
        </h1>
        {count && <span className="novel-page-count">{count}</span>}
      </div>
        {description && <p>{description}</p>}
      </div>
      <div className="novel-page-heading__action">
        {action}
      </div>
    </header>
    {children}
  </div>;
}

export function RecordFooter({ dirty, saving, create = false, action, submitLabel }: {
  dirty: boolean; saving: boolean; create?: boolean; action: ReactNode; submitLabel: string;
}) {
  const { t } = useI18n();
  return <footer className="novel-form-footer">
    <p role="status" className={dirty ? "novel-form-status is-dirty" : "novel-form-status"}>
      {!saving && !dirty && !create && <CheckOutlined aria-hidden />}
      {t(saving ? "form_saving" : dirty ? "form_unsaved" : create ? "form_new_draft" : "form_saved")}
    </p>
    <div className="novel-form-footer__actions">
      {action}
      <Button type="primary" htmlType="submit" loading={saving} disabled={!create && !dirty}>{submitLabel}</Button>
    </div>
  </footer>;
}

export function FormSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <section className="novel-form-section">
    <div className="novel-form-section__heading"><h2>{title}</h2>{description && <p>{description}</p>}</div>
    <div className="novel-form-section__fields">{children}</div>
  </section>;
}

export function ManagementLoading({ label }: { label: string }) {
  return <div className="novel-management-loading" role="status"><Spin /><span>{label}</span></div>;
}

export function CollectionEmpty({ icon, title, description, action }: { icon: ReactNode; title: string; description: string; action: ReactNode }) {
  return <div className="novel-collection-empty">
    <span className="novel-collection-empty__icon" aria-hidden="true">{icon}</span>
    <h2>{title}</h2><p>{description}</p>{action}
  </div>;
}
