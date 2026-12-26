import { useEffect, useRef, useState } from "react";
import { CloseOutlined } from "@ant-design/icons";
import { useI18n } from "@/i18n";
import type { LineHeightId, LineWidthId, WriteBodyFontSizeId } from "./types";

const LINE_HEIGHT_IDS: LineHeightId[] = ["compact", "normal", "relaxed", "loose"];
const LINE_HEIGHT_VALUES: Record<LineHeightId, number> = { compact: 1.6, normal: 1.85, relaxed: 2.0, loose: 2.2 };
const WRITE_LINE_HEIGHT_KEY = "inkmind_write_line_height";

const LINE_WIDTH_IDS: LineWidthId[] = ["md", "page", "lg", "full"];
const LINE_WIDTH_LABEL_KEYS: Record<LineWidthId, string> = { page: "desk_paper", md: "write_line_width_md", lg: "write_line_width_lg", full: "write_line_width_full" };
const WRITE_LINE_WIDTH_KEY = "inkmind_write_line_width";
const WRITE_FOCUS_MODE_KEY = "inkmind_write_focus_mode";
const WRITE_TYPEWRITER_MODE_KEY = "inkmind_write_typewriter_mode";

const WRITE_BODY_FONT_SIZE_IDS: WriteBodyFontSizeId[] = ["xs", "sm", "md", "lg", "xl", "xxl"];
const WRITE_BODY_FONT_SIZE_PX: Record<WriteBodyFontSizeId, number> = { xs: 14, sm: 16, md: 17, lg: 19, xl: 21, xxl: 24 };
const WRITE_BODY_FONT_SIZE_KEY = "inkmind_write_body_font_size";
const LEGACY_BODY_FONT_SIZE_PX_KEY = "inkmind_write_body_font_size_px";

const READING_PRESETS = [
  { id: "writing", labelKey: "write_reading_preset_writing", fontSizeId: "md", lineHeightId: "normal" },
  { id: "reading", labelKey: "write_reading_preset_reading", fontSizeId: "lg", lineHeightId: "relaxed" },
  { id: "proofreading", labelKey: "write_reading_preset_proofreading", fontSizeId: "sm", lineHeightId: "compact" },
] as const;

function nearestFontSizeId(px: number): WriteBodyFontSizeId {
  let best = WRITE_BODY_FONT_SIZE_IDS[0];
  let d = Math.abs(px - WRITE_BODY_FONT_SIZE_PX[best]);
  for (const id of WRITE_BODY_FONT_SIZE_IDS) {
    const dd = Math.abs(px - WRITE_BODY_FONT_SIZE_PX[id]);
    if (dd < d) { d = dd; best = id; }
  }
  return best;
}

function readStoredBodyFontSizeId(): WriteBodyFontSizeId {
  try {
    const v = localStorage.getItem(WRITE_BODY_FONT_SIZE_KEY);
    if (v && WRITE_BODY_FONT_SIZE_IDS.includes(v as WriteBodyFontSizeId)) return v as WriteBodyFontSizeId;
    const legacy = localStorage.getItem(LEGACY_BODY_FONT_SIZE_PX_KEY);
    if (legacy) {
      const n = parseInt(legacy, 10);
      if (Number.isFinite(n)) {
        const id = nearestFontSizeId(Math.min(24, Math.max(14, n)));
        localStorage.setItem(WRITE_BODY_FONT_SIZE_KEY, id);
        localStorage.removeItem(LEGACY_BODY_FONT_SIZE_PX_KEY);
        return id;
      }
    }
  } catch { /* ignore */ }
  return "md";
}

const LEGACY_LINE_WIDTH_MAP: Record<string, LineWidthId> = {
  narrow: "md", medium: "md", wide: "lg", full: "full",
  xs: "md", sm: "md", lg: "lg", xl: "lg", "2xl": "lg",
};

function readStoredLineWidth(): LineWidthId {
  try {
    const v = localStorage.getItem(WRITE_LINE_WIDTH_KEY);
    if (v) {
      if (LINE_WIDTH_IDS.includes(v as LineWidthId)) return v as LineWidthId;
      const mapped = LEGACY_LINE_WIDTH_MAP[v];
      if (mapped) { localStorage.setItem(WRITE_LINE_WIDTH_KEY, mapped); return mapped; }
    }
  } catch { /* ignore */ }
  return "page";
}

function readStoredFocusMode(): boolean {
  try { return localStorage.getItem(WRITE_FOCUS_MODE_KEY) === "true"; } catch { return false; }
}

function useStoredChoice<T extends string>(key: string, choices: readonly T[], fallback: T | (() => T)) {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key) as T;
      if (choices.includes(stored)) return stored;
    } catch { /* Blocked storage. */ }
    return typeof fallback === "function" ? fallback() : fallback;
  });
  useEffect(() => { try { localStorage.setItem(key, value); } catch { /* Optional preference. */ } }, [key, value]);
  return [value, setValue] as const;
}

export const AI_SHORTCUTS = {
  none: "desk_pin_none", append: "write_ai_quick_continue", rewrite: "write_ai_quick_rewrite",
  check: "write_ai_quick_check", naming: "write_ai_naming",
} as const;
type Shortcut = keyof typeof AI_SHORTCUTS;
const shortcuts = Object.keys(AI_SHORTCUTS) as Shortcut[];
const gaps = ["compact", "normal", "relaxed"] as const;
const gapSizes = { compact: 8, normal: 15, relaxed: 26 };

export function useEditorSettings() {
  const [bodyFontSizeId, setBodyFontSizeId] = useStoredChoice(WRITE_BODY_FONT_SIZE_KEY, WRITE_BODY_FONT_SIZE_IDS, readStoredBodyFontSizeId);
  const [lineHeightId, setLineHeightId] = useStoredChoice(WRITE_LINE_HEIGHT_KEY, LINE_HEIGHT_IDS, "normal");
  const [lineWidthId, setLineWidthId] = useStoredChoice(WRITE_LINE_WIDTH_KEY, LINE_WIDTH_IDS, readStoredLineWidth);
  const [focusMode, setFocusMode] = useState(readStoredFocusMode);
  const [typewriterMode, setTypewriterMode] = useStoredChoice(WRITE_TYPEWRITER_MODE_KEY, ["on","off"] as const, "off");
  const [font, setFont] = useStoredChoice("inkmind_write_font", ["serif", "sans"] as const, "serif");
  const [gap, setGap] = useStoredChoice("inkmind_read_gap", gaps, "normal");
  const [shortcut, setShortcut] = useStoredChoice("inkmind_write_shortcut", shortcuts, "none");
  useEffect(() => {
    try { localStorage.setItem(WRITE_FOCUS_MODE_KEY, String(focusMode)); } catch { /* Optional preference. */ }
  }, [focusMode]);
  return {
    bodyFontSizeId, setBodyFontSizeId, lineHeightId, setLineHeightId, lineWidthId, setLineWidthId,
    focusMode, setFocusMode, typewriterMode, setTypewriterMode, font, setFont, gap, setGap,
    shortcut, setShortcut, paragraphGap: gapSizes[gap], bodyFontSizePx: WRITE_BODY_FONT_SIZE_PX[bodyFontSizeId],
    lineHeight: LINE_HEIGHT_VALUES[lineHeightId],
  };
}

export default function EditorSettings({ settings, inlineControls, layoutControls, onClose, onRead, reading }: {
  settings: ReturnType<typeof useEditorSettings>;
  layoutControls: React.ReactNode;
  inlineControls: React.ReactNode;
  onClose: () => void;
  onRead?: () => void;
  reading: boolean;
}) {
  const { t } = useI18n();
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  const { bodyFontSizeId, lineHeightId, lineWidthId, font, typewriterMode, gap, shortcut } = settings;
  return <aside className="desk-typography" id="desk-typography" aria-label={t("write_editor_settings")}>
    <div className="desk-panel-heading">
      <strong>{t("write_editor_settings")}</strong>
      <button ref={closeButton} type="button" onClick={onClose} aria-label={t("desk_close_reading")}><CloseOutlined /></button>
    </div>
    <div role="radiogroup" aria-label={t("write_reading_presets")}>
      {READING_PRESETS.map(preset => {
        const active = preset.fontSizeId === bodyFontSizeId && preset.lineHeightId === lineHeightId;
        return <label key={preset.id} className={`write-reading-preset${active ? " is-active" : ""}`}>
          <input type="radio" name="reading-preset" checked={active} onChange={() => {
            settings.setBodyFontSizeId(preset.fontSizeId);
            settings.setLineHeightId(preset.lineHeightId);
          }} />
          <span aria-hidden="true" style={{ fontSize: WRITE_BODY_FONT_SIZE_PX[preset.fontSizeId] }}>Aa</span>
          {t(preset.labelKey)}
          <small>{WRITE_BODY_FONT_SIZE_PX[preset.fontSizeId]}px · {LINE_HEIGHT_VALUES[preset.lineHeightId]}</small>
        </label>;
      })}
    </div>
    <div className="desk-option" role="group" aria-label={t("desk_font")}>
      <span>{t("desk_font")}</span>
      {(["serif", "sans"] as const).map(f => <button key={f} aria-pressed={font === f} onClick={() => settings.setFont(f)}>{t("desk_" + f)}</button>)}
    </div>
    <label className="desk-option">{t("write_line_width")}
      <select value={lineWidthId} onChange={e => settings.setLineWidthId(e.target.value as LineWidthId)}>
        {LINE_WIDTH_IDS.map(id => <option key={id} value={id}>{t(LINE_WIDTH_LABEL_KEYS[id])}</option>)}
      </select>
    </label>
    <div className="desk-option desk-gaps" role="group" aria-label={t("desk_gap")}>
      <span>{t("desk_gap")}</span>
      {gaps.map(g => <button key={g} aria-pressed={gap === g} onClick={() => settings.setGap(g)}>{t("write_line_height_" + g)}</button>)}
    </div>
    <p>{t("desk_spacing_hint")}</p>
    {onRead && <button className="desk-read-btn" aria-pressed={reading} onClick={onRead}>{t(reading ? "desk_preview_exit" : "desk_preview")}</button>}
    <details>
      <summary>{t("write_reading_custom")}</summary>
      <label className="desk-option">{t("write_font_size")}
        <select value={bodyFontSizeId} onChange={e => settings.setBodyFontSizeId(e.target.value as WriteBodyFontSizeId)}>
          {WRITE_BODY_FONT_SIZE_IDS.map(id => <option value={id} key={id}>{WRITE_BODY_FONT_SIZE_PX[id]}px</option>)}
        </select>
      </label>
      <label className="desk-option">{t("write_line_height")}
        <select value={lineHeightId} onChange={e => settings.setLineHeightId(e.target.value as LineHeightId)}>
          {LINE_HEIGHT_IDS.map(id => <option key={id} value={id}>{t("write_line_height_" + id)} · {LINE_HEIGHT_VALUES[id]}</option>)}
        </select>
      </label>
      <label className="desk-option">{t("write_typewriter_mode")}
        <input type="checkbox" checked={typewriterMode === "on"} onChange={e => settings.setTypewriterMode(e.target.checked ? "on" : "off")} />
      </label>
    </details>
    <details className="desk-widths"><summary>{t("desk_width")}</summary>{layoutControls}</details>
    {inlineControls}
    <label className="desk-option desk-shortcut">{t("desk_pin")}
      <select value={shortcut} onChange={e => settings.setShortcut(e.target.value as Shortcut)}>
        {shortcuts.map(key => <option key={key} value={key}>{t(AI_SHORTCUTS[key])}</option>)}
      </select>
    </label>
  </aside>;
}
