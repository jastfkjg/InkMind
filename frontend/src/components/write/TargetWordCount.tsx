import { useId } from "react";
import { useI18n } from "@/i18n";
import { TARGET_WORD_COUNT_OPTIONS } from "@/utils/generationOptions";
import "@/styles/target-word-count.css";

export default function TargetWordCount({ value, defaultCount, onChange, disabled, perChapter, assistant }: {
  value: number | undefined;
  defaultCount: number;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
  perChapter?: boolean;
  assistant?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="target-word-count">
      <div className="target-word-count__row">
        <label htmlFor={id}>{t(perChapter ? "write_per_chapter_word_count" : "write_target_word_count")}</label>
        <select id={id} value={value ?? ""} disabled={disabled} aria-describedby={`${id}-hint`} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : undefined)}>
          <option value="">{t("write_target_word_count_default").replace("{count}", String(defaultCount))}</option>
          {TARGET_WORD_COUNT_OPTIONS.map((count) => (
            <option key={count} value={count}>{t("write_target_word_count_option").replace("{count}", String(count))}</option>
          ))}
        </select>
      </div>
      <p id={`${id}-hint`}>{t(assistant ? "agent_target_word_count_hint" : "write_target_word_count_hint")}</p>
    </div>
  );
}
