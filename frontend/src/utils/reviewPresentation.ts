import { inlineChanges, type ReviewSegment } from "./previewReview";

type Run = { kind: "same" | "remove" | "add"; text: string };

/** Join the two highlighted streams, printing equal text once. A run may be
 * split on only one side of an insertion or deletion. Never edit the draft. */
export function reviewRuns({ before, after }: ReviewSegment): Run[] | null {
  // Avoid repeated character-level comparisons for whole-paragraph rewrites.
  if (before.length + after.length > 2400) return null;
  const { before: a, after: b } = inlineChanges(before, after);
  const runs: Run[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (a[i]?.changed) runs.push({ kind: "remove", text: a[i++].text });
    else if (b[j]?.changed) runs.push({ kind: "add", text: b[j++].text });
    else {
      if (!a[i] || !b[j]) return null;
      const length = Math.min(a[i].text.length, b[j].text.length);
      const text = a[i].text.slice(0, length);
      if (text !== b[j].text.slice(0, length)) return null;
      runs.push({ kind: "same", text });
      a[i].text = a[i].text.slice(length);
      b[j].text = b[j].text.slice(length);
      if (!a[i].text) i++;
      if (!b[j].text) j++;
    }
  }
  return runs;
}

export function needsSeparateComparison(runs: Run[] | null): boolean {
  if (!runs || runs.length > 24) return true;
  const changed = runs.reduce((n, r) => n + (r.kind === "same" ? 0 : r.text.length), 0);
  return changed > 120;
}

/** A short label for the side index. Include a neighbour when the change
 * only added/removed characters, e.g. 盐 → 海盐. */
export function reviewLabel({ before, after }: ReviewSegment, t: (key: string) => string): string {
  if (!before.trim() && after.trim()) return t("review_new_paragraph");
  if (!after.trim() && before.trim()) return t("review_delete");
  if (before.trim() === after.trim()) return t("review_whitespace");
  if (before.length + after.length > 2400) return t("review_rewritten");
  const a = Array.from(before.trim()), b = Array.from(after.trim());
  let start = 0, tail = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (tail + start < Math.min(a.length, b.length) && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  if (start + tail === Math.min(a.length, b.length)) {
    if (tail && /[\p{L}\p{N}]/u.test(a[a.length - tail])) tail--;
    else if (start) start--;
    else if (tail) tail--;
  }
  if (Math.max(a.length, b.length) - start - tail > 13) return t("review_rewritten");
  const part = (chars: string[]) => chars.slice(start, chars.length - tail).join("").replace(/\s/g, "·");
  return part(a) + " → " + part(b);
}
