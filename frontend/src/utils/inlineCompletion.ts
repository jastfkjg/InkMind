export type InlineMode = "off" | "manual" | "auto";

// Work in UTF-16 offsets like selectionStart. Avoid cutting a surrogate pair at either edge.
export function inlineWindow(content: string, cursor: number) {
  let start = Math.max(0, cursor - 1000);
  let end = Math.min(content.length, cursor + 200);
  if (/[\uDC00-\uDFFF]/.test(content[start])) start++;
  if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
  return { prefix: content.slice(start, cursor), suffix: content.slice(cursor, end) };
}

export function inlineText(raw: string, prefix: string, suffix: string): string {
  const line = raw.split(/\r?\n/).find(part => part.trim()) ?? "";
  const clean = line.trim();
  if (!clean || Array.from(clean).length > 160) return "";
  if (clean.length >= 4 && (prefix.trimEnd().endsWith(clean) || suffix.trimStart().startsWith(clean))) return "";

  // Keep spacing for English while avoiding a duplicate space after the writer's own.
  const latin = /[a-z\d.,!?;:)"'’”]$/i.test(prefix) && /^[a-z\d“‘"]/i.test(clean);
  const leading = prefix && !/\s$/.test(prefix) && (line.startsWith(" ") || latin) ? " " : "";
  const trailing = /^[a-z\d]/i.test(suffix) && /[a-z\d.,!?;:)"'’”]$/i.test(clean) ? " " : "";
  return leading + clean + trailing;
}

export function inlineKey(
  key: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode">,
  visible: boolean,
  pending: boolean,
) {
  if (key.isComposing || key.keyCode === 229 || key.shiftKey) return null;
  if (key.ctrlKey || key.metaKey) return key.key === "Enter" && !key.altKey ? "request" : null;
  if (key.altKey) return key.key === "ArrowRight" && visible ? "alternate" : null;
  if (key.key === "Escape" && (visible || pending)) return "dismiss";
  return key.key === "Tab" && visible ? "accept" : null;
}
