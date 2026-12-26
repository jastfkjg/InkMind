import { CommentOutlined } from "@ant-design/icons";
import { Link, useLocation, useParams } from "react-router-dom";
import { useI18n } from "@/i18n";

export default function AssistantEntry() {
  const { novelId } = useParams();
  const { state } = useLocation();
  const { t } = useI18n();
  const thread = state?.studioThread;
  const to = Number.isSafeInteger(thread) && thread > 0 ? `/chat?thread=${thread}` : `/chat?novel=${novelId}`;
  return <Link className="workspace-return studio-return" to={to} aria-label={t("studio_chat")} title={t("studio_chat")}>
    <CommentOutlined aria-hidden /><span className="workspace-label">{t("studio_chat")}</span>
  </Link>;
}
