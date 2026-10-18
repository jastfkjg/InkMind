import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Form, Input, Button, Alert, App as AntApp } from "antd";
import { UserOutlined, LockOutlined } from "@ant-design/icons";
import AuthLayout from "@/components/AuthLayout";
import { apiErrorMessage } from "@/api/client";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";

export default function Login() {
  const { user, login } = useAuth();
  const { t } = useI18n();
  const { message } = AntApp.useApp();
  const nav = useNavigate();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (user) nav("/", { replace: true });
  }, [user, nav]);

  const onFinish = async (values: { email: string; password: string }) => {
    setErrorMsg("");
    setLoading(true);
    try {
      await login(values.email, values.password);
      message.success(t("login_success"));
      nav("/", { replace: true });
    } catch (ex) {
      setErrorMsg(apiErrorMessage(ex));
    } finally {
      setLoading(false);
    }
  };

  return <AuthLayout title={t("login_title")} subtitle={t("login_subtitle")} footer={<>{t("login_no_account")} <Link to="/register">{t("login_register_now")}</Link></>}>
      {errorMsg && <Alert title={t("login_failed")} description={errorMsg} type="error" showIcon />}
      <Form form={form} name="login" onFinish={onFinish} layout="vertical" size="large">
        <Form.Item name="email" label={t("login_email")} rules={[
          { required: true, message: t("validation_email_required") },
          { type: "email", message: t("validation_email_invalid") },
        ]}>
          <Input prefix={<UserOutlined aria-hidden="true" />} placeholder={t("login_email_placeholder")} autoComplete="email" />
        </Form.Item>
        <Form.Item name="password" label={t("login_password")} rules={[
          { required: true, message: t("validation_password_required") },
        ]}>
          <Input.Password prefix={<LockOutlined aria-hidden="true" />} placeholder={t("login_password_placeholder")} autoComplete="current-password" />
        </Form.Item>
        <Form.Item style={{ marginBottom: 0 }}>
          <Button type="primary" htmlType="submit" loading={loading} block>{t("login_button")}</Button>
        </Form.Item>
      </Form>
    </AuthLayout>;
}
