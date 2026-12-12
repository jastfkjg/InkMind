import { useEffect, useRef, useState } from "react";
import { useOutletContext, useParams } from "react-router-dom";
import { Form, Input, Button, Alert, Popconfirm, App as AntApp } from "antd";
import { SettingsDirectory, type SettingField } from "@/components/novel/RecordNavigation";
import { apiErrorMessage, updateNovel } from "@/api/client";
import { useUnsavedForm } from "@/hooks/useUnsavedForm";
import type { Novel } from "@/types";
import { useI18n } from "@/i18n";
import { ManagementLoading, ManagementPage, RecordFooter } from "@/components/novel/ManagementLayout";
type Ctx = { novel: Novel | null; setNovel: React.Dispatch<React.SetStateAction<Novel | null>> };
const { TextArea } = Input;
const emptyValues = { title: "", background: "", genre: "", writingStyle: "" };
const settingsOf = (novel: Novel) => ({
  title: novel.title, background: novel.background || "", genre: novel.genre || "", writingStyle: novel.writing_style || "",
});

export default function NovelSettings() {
  const { t } = useI18n();
  const { message: messageApi } = AntApp.useApp();
  const { novelId } = useParams();
  const id = Number(novelId);
  const { novel, setNovel } = useOutletContext<Ctx>();
  const [form] = Form.useForm<typeof emptyValues>();
  const [errorMsg, setErrorMsg] = useState("");
  const [active, setActive] = useState<SettingField>("title");
  const loadedId = useRef<number | null>(null);
  const { dirty, saving, initialize, refreshDirty, save, leaveDialog } = useUnsavedForm({
    form, emptyValues,
    async onSave(values) {
      setErrorMsg("");
      try {
        const n = await updateNovel(id, {
          title: values.title,
          background: values.background || "",
          genre: values.genre || "",
          writing_style: values.writingStyle || "",
        });
        setNovel(n);
        messageApi.success(t("settings_success"));
      } catch (error) {
        setErrorMsg(apiErrorMessage(error));
        throw error;
      }
    },
  });
  useEffect(() => {
    if (!novel || novel.id !== id || loadedId.current === id) return;
    loadedId.current = id;
    initialize(settingsOf(novel));
  }, [id, novel, initialize]);

  const ready = novel?.id === id;
  function resetChanges() {
    if (!ready) return;
    setErrorMsg("");
    initialize(settingsOf(novel));
  }
  return (
    <ManagementPage title={t("record_settings")} className="novel-management-page--form">
      {ready && <SettingsDirectory active={active} onFocus={field => form.focusField(field)} />}
      {leaveDialog}
      {errorMsg && <Alert title={t("save_error_title")} description={errorMsg} type="error" showIcon />}
      {!ready && <ManagementLoading label={t("loading_novel_info")} />}
      <Form hidden={!ready} form={form} name="novelSettings" onFinish={() => void save()}
        onValuesChange={refreshDirty} disabled={saving} layout="vertical" initialValues={emptyValues}
        className="novel-form-surface novel-form-surface--compact">
        <Form.Item name="title" className="record-title"
          rules={[{ required: true, whitespace: true, message: t("please_enter_novel_title") }]}>
          <Input variant="borderless" aria-label={t("novel_title")} aria-required="true" onFocus={() => setActive("title")}
            placeholder={t("enter_novel_title_placeholder")} />
        </Form.Item>
        <Form.Item name="genre" label={t("novel_genre")} tooltip={t("genre_tooltip")}>
          <Input onFocus={() => setActive("title")} placeholder={t("genre_placeholder")} />
        </Form.Item>
        <Form.Item name="writingStyle" label={t("writing_style")} tooltip={t("writing_style_tooltip")}>
          <TextArea autoSize={{ minRows: 2, maxRows: 10 }} onFocus={() => setActive("writingStyle")}
            placeholder={t("writing_style_placeholder")} />
        </Form.Item>
        <Form.Item name="background" label={t("background_setting")} tooltip={t("background_tooltip")}>
          <TextArea autoSize={{ minRows: 4, maxRows: 20 }} onFocus={() => setActive("background")}
            placeholder={t("background_placeholder")} />
        </Form.Item>
        <RecordFooter dirty={dirty} saving={saving} submitLabel={t("settings_save")}
          action={dirty && <Popconfirm title={t("record_reset_confirm")} okText={t("record_reset")}
            cancelText={t("common_cancel")} onConfirm={resetChanges}>
            <Button type="text" disabled={saving}>{t("record_reset")}</Button>
          </Popconfirm>} />
      </Form>
    </ManagementPage>
  );
}
