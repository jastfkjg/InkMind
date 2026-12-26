import { normalizeBodyParagraphIndent } from "../../utils/bodyParagraphIndent";

/** Anchor the visible selection to the exact text sent to the server, in JS UTF-16 units. */
export function studioSelection(
  content: string,
  range: { start: number; end: number } | null,
  stored?: string,
): { selection: string; selectionStart?: number } {
  if (!range || !content.slice(range.start, range.end).trim()) return { selection: "" };
  const { start, end } = range;
  // Dirty text will be flushed before sending. Otherwise the manuscript may lack
  // the paragraph indents added solely for display in the writing textarea.
  if (stored == null || stored === content || normalizeBodyParagraphIndent(stored) !== content) {
    return { selection: content.slice(start, end), selectionStart: start };
  }
  const original = stored.split(/\r?\n/);
  const lines = content.split("\n");
  const rawOffset = (index: number) => {
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      if (index <= lines[i].length) {
        // Normalization only changes the leading whitespace of a line.
        return offset + Math.max(0, original[i].length - (lines[i].length - index));
      }
      index -= lines[i].length + 1;
      offset = stored.indexOf("\n", offset) + 1;
    }
    return stored.length;
  };
  const selectionStart = rawOffset(start);
  return { selection: stored.slice(selectionStart, rawOffset(end)), selectionStart };
}
