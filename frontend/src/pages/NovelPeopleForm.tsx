import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Form, Input, Button, Alert, App as AntApp } from "antd";
import { BulbOutlined } from "@ant-design/icons";
import { useUnsavedForm } from "@/hooks/useUnsavedForm";
import { useI18n } from "@/i18n";
import { ManagementLoading, ManagementPage, RecordFooter } from "@/components/novel/ManagementLayout";
import { EditorDirectory } from "@/components/novel/RecordNavigation";
import { useRecordList } from "@/components/novel/useRecordList";
import NovelAiNamingAskDock from "@/components/NovelAiNamingAskDock";
import { apiErrorMessage, createCharacter, fetchCharacters, updateCharacter } from "@/api/client";

const { TextArea } = Input;
const emptyValues = { name: "", profile: "", notes: "" };

export default function NovelPeopleForm() {
  const { t } = useI18n();
  const { message: messageApi } = AntApp.useApp();
  const { novelId, characterId } = useParams();
  const id = Number(novelId);
  const cid = Number(characterId);
  const isEdit = Number.isFinite(cid);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const addedId = useRef<number>();
  const returnPath = `/novels/${id}/people${params.size ? `?${params}` : ""}`;
  const [form] = Form.useForm<typeof emptyValues>();
  const { entries, loading, loadError, reload } = useRecordList(id, fetchCharacters);
  const character = entries.find(item => item.id === cid);
  const [errorMsg, setErrorMsg] = useState("");
  const [showNaming, setShowNaming] = useState(false);
  const { dirty, saving, initialize, refreshDirty, saveAndContinue, leaveDialog } = useUnsavedForm({
    form, emptyValues,
    async onSave(values) {
      setErrorMsg("");
      try {
        const payload = { name: values.name, profile: values.profile || "", notes: values.notes || "" };
        if (isEdit) await updateCharacter(id, cid, payload);
        else addedId.current = (await createCharacter(id, payload)).id;
        messageApi.success(t(isEdit ? "peopleform_saved" : "peopleform_added"));
      } catch (error) { setErrorMsg(apiErrorMessage(error)); throw error; }
    },
  });
  useEffect(() => {
    if (character) initialize({ name: character.name, profile: character.profile || "", notes: character.notes || "" });
  }, [character, initialize]);

  function returnToSavedEntry() {
    const selected = addedId.current ?? cid;
    const next = new URLSearchParams(params);
    next.set("selected", String(selected));
    nav(`/novels/${id}/people?${next}`);
  }

  const ready = !isEdit || Boolean(character);
  return (
    <ManagementPage className="novel-management-page--form"
      title={t(isEdit ? "record_character" : "peopleform_new_character")}
      back={{ path: returnPath, label: t("peopleform_back_to_list") }}
      action={ready && <Button type="text" icon={<BulbOutlined aria-hidden />} className="record-inspiration"
        aria-expanded={showNaming} aria-controls="character-naming" onClick={() => setShowNaming(open => !open)}>
        {t("management_ai_inspiration")}
      </Button>}>
      <EditorDirectory entries={entries} selectedId={character?.id} />
      {leaveDialog}
      {loadError && <Alert type="error" showIcon title={t("peopleform_loading_failed")} description={loadError}
        action={<Button size="small" onClick={reload}>{t("management_retry")}</Button>} />}
      {!ready && !loading && !loadError && <Alert type="error" showIcon title={t("peopleform_character_not_found")} />}
      {errorMsg && <Alert title={t("peopleform_save_failed")} description={errorMsg} type="error" showIcon />}
      {loading && isEdit && <ManagementLoading label={t("peopleform_loading_character")} />}
      <Form hidden={!ready} form={form} name="characterForm" onFinish={() => void saveAndContinue(returnToSavedEntry)}
        onValuesChange={refreshDirty} disabled={saving || !ready} layout="vertical" initialValues={emptyValues}
        className="novel-form-surface novel-form-surface--compact">
        <Form.Item name="name" className="record-title"
          rules={[{ required: true, whitespace: true, message: t("peopleform_name_required") }]}>
          <Input aria-label={t("peopleform_character_name")} aria-required="true" variant="borderless"
            placeholder={t("peopleform_name_placeholder")} />
        </Form.Item>
        <div id="character-naming" className="novel-ai-tools" hidden={!showNaming}>
          <NovelAiNamingAskDock novelId={id} />
        </div>
        <Form.Item name="profile" label={t("peopleform_personality")} tooltip={t("peopleform_personality_tooltip")}>
          <TextArea autoSize={{ minRows: 4, maxRows: 16 }} placeholder={t("peopleform_personality_placeholder")} />
        </Form.Item>
        <Form.Item name="notes" label={t("record_character_notes")} tooltip={t("peopleform_notes_tooltip")}>
          <TextArea autoSize={{ minRows: 3, maxRows: 10 }} placeholder={t("management_character_notes_placeholder")} />
        </Form.Item>
        <RecordFooter dirty={dirty} saving={saving} create={!isEdit}
          action={<Button type="text" onClick={() => nav(returnPath)}>{t("peopleform_cancel")}</Button>}
          submitLabel={t(isEdit ? "peopleform_save_changes" : "peopleform_add_character")} />
      </Form>
    </ManagementPage>
  );
}
