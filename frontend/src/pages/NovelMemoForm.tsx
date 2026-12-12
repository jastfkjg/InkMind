import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Form, Input, Button, Alert, App as AntApp } from "antd";
import { useUnsavedForm } from "@/hooks/useUnsavedForm";
import { useI18n } from "@/i18n";
import { ManagementLoading, ManagementPage, RecordFooter } from "@/components/novel/ManagementLayout";
import { EditorDirectory } from "@/components/novel/RecordNavigation";
import { useRecordList } from "@/components/novel/useRecordList";
import { apiErrorMessage, createMemo, fetchMemos, updateMemo } from "@/api/client";

const { TextArea } = Input;
const emptyValues = { title: "", body: "" };

export default function NovelMemoForm() {
  const { t } = useI18n();
  const { message: messageApi } = AntApp.useApp();
  const { novelId, memoId } = useParams();
  const id = Number(novelId);
  const mid = Number(memoId);
  const isEdit = Number.isFinite(mid);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const addedId = useRef<number>();
  const returnPath = `/novels/${id}/memos${params.size ? `?${params}` : ""}`;
  const [form] = Form.useForm<typeof emptyValues>();
  const { entries, loading, loadError, reload } = useRecordList(id, fetchMemos);
  const memo = entries.find(item => item.id === mid);
  const [errorMsg, setErrorMsg] = useState("");
  const { dirty, saving, initialize, refreshDirty, saveAndContinue, leaveDialog } = useUnsavedForm({
    form, emptyValues,
    async onSave(values) {
      setErrorMsg("");
      try {
        const payload = { title: values.title || "", body: values.body };
        if (isEdit) await updateMemo(id, mid, payload);
        else addedId.current = (await createMemo(id, payload)).id;
        messageApi.success(t(isEdit ? "memoform_updated" : "memoform_created"));
      } catch (error) { setErrorMsg(apiErrorMessage(error)); throw error; }
    },
  });
  useEffect(() => {
    if (memo) initialize({ title: memo.title || "", body: memo.body || "" });
  }, [memo, initialize]);

  function returnToSavedEntry() {
    const selected = addedId.current ?? mid;
    const next = new URLSearchParams(params);
    next.set("selected", String(selected));
    nav(`/novels/${id}/memos?${next}`);
  }

  const ready = !isEdit || Boolean(memo);
  const titleLabel = `${t("memoform_memo_title")} ${t("memoform_title_optional")}`;
  return (
    <ManagementPage className="novel-management-page--form"
      title={t(isEdit ? "novel_tab_memos" : "memoform_new_memo")}
      back={{ path: returnPath, label: t("memoform_back_to_list") }}>
      <EditorDirectory entries={entries} selectedId={memo?.id} />
      {leaveDialog}
      {loadError && <Alert type="error" showIcon title={t("memoform_operation_failed")} description={loadError}
        action={<Button size="small" onClick={reload}>{t("management_retry")}</Button>} />}
      {!ready && !loading && !loadError && <Alert type="error" showIcon title={t("memoform_memo_not_found")} />}
      {errorMsg && <Alert title={t("memoform_operation_failed")} description={errorMsg} type="error" showIcon />}
      {loading && isEdit && <ManagementLoading label={t("memoform_loading_memo")} />}
      <Form hidden={!ready} form={form} name="memoForm" onFinish={() => void saveAndContinue(returnToSavedEntry)}
        onValuesChange={refreshDirty} disabled={saving || !ready} layout="vertical" initialValues={emptyValues}
        className="novel-form-surface novel-form-surface--compact">
        <Form.Item name="title" className="record-title">
          <Input variant="borderless" aria-label={titleLabel} placeholder={titleLabel} />
        </Form.Item>
        <Form.Item name="body" label={t("record_memo_body")}
          rules={[{ required: true, whitespace: true, message: t("memoform_content_required") }]}>
          <TextArea autoSize={{ minRows: 8, maxRows: 28 }} placeholder={t("memoform_content_placeholder")} />
        </Form.Item>
        <RecordFooter dirty={dirty} saving={saving} create={!isEdit}
          action={<Button type="text" onClick={() => nav(returnPath)}>{t("memoform_cancel")}</Button>}
          submitLabel={t(isEdit ? "memoform_save_changes" : "memoform_add_memo")} />
      </Form>
    </ManagementPage>
  );
}
