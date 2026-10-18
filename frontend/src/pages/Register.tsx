import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Form, Input, Button, Alert, App as AntApp } from "antd";
import { UserOutlined, LockOutlined, SmileOutlined } from "@ant-design/icons";
import AuthLayout from "@/components/AuthLayout";
import { apiErrorMessage } from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";

export default function Register() {
  const { user, register } = useAuth();
  const { t } = useI18n();
  const { message } = AntApp.useApp();
  const nav = useNavigate();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (user) nav("/", { replace: true });
  }, [user, nav]);

  const onFinish = async (values: {
    email: string;
    password: string;
    displayName?: string;
  }) => {
    setErrorMsg("");
    setLoading(true);
    try {
      await register(values.email, values.password, values.displayName);
      message.success(t("register_success"));
      nav("/", { replace: true });
    } catch (ex) {
      setErrorMsg(apiErrorMessage(ex));
    } finally {
      setLoading(false);
    }
  };

  return <AuthLayout title={t("register_title")} subtitle={t("register_subtitle")} footer={<>{t("register_has_account")} <Link to="/login">{t("register_login_now")}</Link></>}>
      {errorMsg && <Alert title={t("register_failed")} description={errorMsg} type="error" showIcon />}
      <Form form={form} name="register" onFinish={onFinish} layout="vertical" size="large">
        <Form.Item name="email" label={t("register_email")} rules={[
          { required: true, message: t("validation_email_required") },
          { type: "email", message: t("validation_email_invalid") },
        ]}>
          <Input prefix={<UserOutlined aria-hidden="true" />} placeholder={t("register_email_placeholder")} autoComplete="email" />
        </Form.Item>
        <Form.Item name="password" label={t("register_password")} rules={[
          { required: true, message: t("validation_password_required") },
          { min: 6, message: t("validation_password_min").replace("{min}", "6") },
        ]}>
          <Input.Password prefix={<LockOutlined aria-hidden="true" />} placeholder={t("register_password_placeholder")} autoComplete="new-password" />
        </Form.Item>
        <Form.Item name="displayName" label={t("register_display_name")}>
          <Input prefix={<SmileOutlined aria-hidden="true" />} placeholder={t("register_display_name_placeholder")} autoComplete="nickname" />
        </Form.Item>
        <Form.Item style={{ marginBottom: 0 }}>
          <Button type="primary" htmlType="submit" loading={loading} block>{t("register_button")}</Button>
        </Form.Item>
      </Form>
    </AuthLayout>;
}
