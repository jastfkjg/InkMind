import { useEffect, useState } from "react";
import {
  Layout,
  Card,
  Table,
  Button,
  Space,
  Typography,
  Spin,
  Alert,
  Progress,
} from "antd";
import {
  ReloadOutlined,
  ArrowLeftOutlined,
  BarChartOutlined,
} from "@ant-design/icons";

import { Link } from "react-router-dom";
import AppHeader, { useHeaderTheme } from "@/components/AppHeader";
import PageHeading from "@/components/PageHeading";
import BillingPanel from "@/components/BillingPanel";
import { useNavigation } from "@/context/NavigationContext";
import { backDestinationKey } from "@/utils/backDestination";
import "@/styles/workspace-polish.css";
import { useI18n } from "@/i18n";
import { apiErrorMessage, fetchLlmUsage, fetchMyQuota } from "@/api/client";
import type { LlmUsageSummary, TokenQuotaStatus } from "@/types";

const { Content } = Layout;
const { Text } = Typography;

export default function UsageDashboard() {
  const { t, isZh } = useI18n();
  const { goBackSmart, lastValidPage } = useNavigation();
  const colors = useHeaderTheme();
  const [data, setData] = useState<LlmUsageSummary | null>(null);
  const [quota, setQuota] = useState<TokenQuotaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const fmtNum = (value: number | string | undefined): string => {
    if (typeof value === "number") {
      return new Intl.NumberFormat(isZh ? "zh-CN" : "en-US").format(value);
    }
    return String(value ?? "0");
  };

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(isZh ? "zh-CN" : "en-US");
  };

  const getActionLabel = (action: string): string => {
    const map: Record<string, string> = {
      generate: "usage_action_generate",
      rewrite: "usage_action_rewrite",
      append: "usage_action_append",
      evaluate: "usage_action_evaluate",
      expand: "usage_action_expand",
      polish: "usage_action_polish",
      naming: "usage_action_naming",
      chat: "usage_action_chat",
      "AI生成": "usage_action_generate",
      "AI改写": "usage_action_rewrite",
      "AI续写": "usage_action_append",
      "AI评估": "usage_action_evaluate",
      "AI扩写": "usage_action_expand",
      "AI润色": "usage_action_polish",
      "AI起名": "usage_action_naming",
      "AI提问": "usage_action_chat",
      "AI标题": "usage_action_title",
      "AI概要灵感": "usage_action_summary_inspire",
      "AI批量生成": "usage_action_batch_generate",
      "自动摘要": "usage_action_auto_summary",
      "后台章节生成": "usage_action_bg_generate",
      "后台批量章节规划": "usage_action_bg_batch_plan",
    };
    if (action.startsWith("后台批量章节生成")) {
      return t("usage_action_bg_batch_generate");
    }
    if (action === "LLM调用") {
      return t("usage_action_llm_call");
    }
    return map[action] ? t(map[action]) : action || "-";
  };

  async function load() {
    setErr("");
    setLoading(true);
    try {
      const [usageData, quotaData] = await Promise.all([
        fetchLlmUsage(200),
        fetchMyQuota().catch(() => null),
      ]);
      setData(usageData);
      if (quotaData) {
        setQuota(quotaData);
      }
    } catch (e) {
      setErr(apiErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const bgColor = colors.bgColor;
  const bgLinear = colors.bgLinear;
  const bgRadial = colors.bgRadial;
  const primaryColor = colors.primaryColor;

  const hasQuota = quota && quota.token_quota !== null;
  const quotaUsed = hasQuota ? quota!.token_quota_used : 0;
  const quotaRemaining = hasQuota
    ? quota!.token_quota_remaining ?? Math.max(0, quota!.token_quota! - quotaUsed)
    : 0;
  const quotaPercent = hasQuota && quota!.token_quota! > 0 ? (quotaUsed / quota!.token_quota!) * 100 : 0;
  const quotaIsLow = hasQuota && quotaRemaining < quota!.token_quota! * 0.2;
  const quotaIsExceeded = hasQuota && quotaRemaining <= 0;
  const quotaStatusColor = quotaIsExceeded ? "#c64545" : quotaIsLow ? "#d4a017" : primaryColor;

  const columns = [
    {
      title: t("usage_table_time"),
      dataIndex: "created_at" as const,
      key: "created_at",
      render: (text: string) => <Text type="secondary">{fmtTime(text)}</Text>,
      width: 180,
    },
    {
      title: t("usage_table_action"),
      dataIndex: "action" as const,
      key: "action",
      render: (action: string) => getActionLabel(action),
      width: 100,
    },
    {
      title: t("usage_table_provider"),
      dataIndex: "provider" as const,
      key: "provider",
      render: (provider: string, record: { source?: string }) => (
        <Space direction="vertical" size={0}>
          <Text strong>{provider || "-"}</Text>
          <Text type="secondary">{t(record.source === "custom" ? "ai_settings_custom_tag" : "ai_settings_builtin_tag")}</Text>
        </Space>
      ),
      width: 140,
    },
    {
      title: t("usage_table_input"),
      dataIndex: "input_tokens" as const,
      key: "input_tokens",
      render: (n: number) => (
        <Text type="secondary" style={{ fontFamily: "ui-monospace, monospace" }}>
          {fmtNum(n)}
        </Text>
      ),
      width: 120,
    },
    {
      title: t("usage_table_output"),
      dataIndex: "output_tokens" as const,
      key: "output_tokens",
      render: (n: number) => (
        <Text type="secondary" style={{ fontFamily: "ui-monospace, monospace" }}>
          {fmtNum(n)}
        </Text>
      ),
      width: 120,
    },
    {
      title: t("usage_table_total"),
      dataIndex: "total_tokens" as const,
      key: "total_tokens",
      render: (n: number) => (
        <Text
          strong
          style={{
            fontFamily: "ui-monospace, monospace",
            color: primaryColor,
          }}
        >
          {fmtNum(n)}
        </Text>
      ),
      width: 120,
    },
  ];

  return (
    <Layout
      className={`ops-page usage-page collection-page ${colors.isDark ? "ops-page--dark" : ""}`}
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
        disabledMenuItem="usage"
      />

      <Content className="auxiliary-content"
        style={{
          padding: "28px",
          maxWidth: 1200,
          margin: "0 auto",
          width: "100%",
        }}
      >
        <PageHeading title={t("usage_title")} description={t("workspace_usage_scope")} actions={
          <Button type="text" icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>{t("common_refresh")}</Button>
        } />
        {err && (
          <Alert
            message={t("common_load_failed")}
            description={err}
            type="error"
            showIcon
            style={{ marginBottom: "1.5rem" }}
          />
        )}

        {data && <>
          <dl className="usage-metrics">
            {[
              { title: t("workspace_usage_total"), value: data.total_tokens },
              { title: t("usage_table_input"), value: data.total_input_tokens },
              { title: t("usage_table_output"), value: data.total_output_tokens },
              { title: t("usage_total_calls"), value: data.total_calls },
            ].map(({ title, value }) => (
              <div key={title}><dt>{title}</dt><dd>{fmtNum(value)}</dd></div>
            ))}
          </dl>
          <div className="usage-source-summary" aria-label={t("workspace_usage_sources")}>
            <span>{t("workspace_usage_sources")}</span>
            <span>{t("usage_builtin_tokens")}<strong>{fmtNum(data.builtin_total_tokens)}</strong></span>
            <span>{t("usage_custom_tokens")}<strong>{fmtNum(data.custom_total_tokens)}</strong></span>
          </div>
          {hasQuota && <div className="usage-quota">
            <div className="usage-quota__label"><span>{t("quota_remaining")} <strong>{fmtNum(quotaRemaining)} / {fmtNum(quota!.token_quota!)}</strong></span><span>{t("quota_used")}: {fmtNum(quotaUsed)} · {Math.min(quotaPercent, 100).toFixed(1)}%</span></div>
            <Progress percent={Math.min(quotaPercent, 100)} size="small" showInfo={false} status={quotaIsExceeded ? "exception" : "normal"} strokeColor={quotaStatusColor} />
            {!!quota?.token_quota_reserved && <p className="workspace-hint">{t("billing_reserved").replace("{count}", fmtNum(quota.token_quota_reserved))}</p>}
          </div>}
        </>}
        <BillingPanel onPaymentChange={() => void load()} />

        <Card
          className="ops-panel"
          title={
            <div className="usage-record-heading">
              <h2>{t("usage_recent_records")}</h2>
              {data && <span>{t("usage_records_count").replace("{count}", String(data.items.length))}</span>}
            </div>
          }
        >
          <Spin spinning={loading}>
            {!loading && !data ? null : !loading && data?.items.length === 0 ? (
              <div className="usage-empty">
                <BarChartOutlined aria-hidden="true" />
                <h3>{t("usage_empty_title")}</h3>
                <p>{t("usage_empty_hint")}</p>
                <Link to="/"><ArrowLeftOutlined aria-hidden="true" />{t("workspace_library")}</Link>
              </div>
            ) : (
              <Table
                columns={columns}
                dataSource={data?.items || []}
                rowKey="id"
                pagination={{
                  defaultPageSize: 20,
                  showSizeChanger: true,
                  showTotal: (total) => t("usage_total_records").replace("{total}", String(total)),
                  pageSizeOptions: ["10", "20", "50", "100"],
                }}
                scroll={{ x: 800 }}
              />
            )}
          </Spin>
        </Card>
      </Content>
    </Layout>
  );
}
