import { inlineChanges, reviewSegments, type ReviewSegment } from "./previewReview";

type Run = { kind: "same" | "remove" | "add"; text: string };

/** A conversation can hold many full chapters. Compare only a small window
 * around the first edit, even when it occurs at the very end of a chapter. */
export function revisionExcerpt(before: string, after: string): Run[] {
  if (before === after) return [];
  let start = 0;
  while (start < before.length && before.codePointAt(start) === after.codePointAt(start)) {
    start += before.codePointAt(start)! > 0xffff ? 2 : 1;
  }
  const left = Array.from(before.slice(Math.max(0, start - 48), start)).slice(-22).join("");
  // Anchor on paragraphs first, so an insertion followed by repeated lines
  // isn't displayed as a rewrite of the following sentence.
  const sample = (s: string) => s.slice(start).split("\n", 8).join("\n");
  const [change] = reviewSegments(sample(before), sample(after));
  if (!change) return [];
  const runs = reviewRuns(change) ?? [];
  if (!runs.length) {
    // Long unbroken paragraphs skip the full inline comparison.
    if (change.before.endsWith(change.after)) {
      runs.push({ kind: "remove", text: change.before.slice(0, Math.min(240, change.before.length - change.after.length)) });
      runs.push({ kind: "same", text: change.after.slice(0, 240) });
    } else if (change.after.endsWith(change.before)) {
      runs.push({ kind: "add", text: change.after.slice(0, Math.min(240, change.after.length - change.before.length)) });
      runs.push({ kind: "same", text: change.before.slice(0, 240) });
    } else {
      runs.push({ kind: "add", text: change.after.slice(0, 240) });
    }
  }
  const end = start + change.after.length;
  if (after.length > end) runs.push({ kind: "same", text: after.slice(end, end + 240) });
  const result: Run[] = left ? [{ kind: "same", text: (start > left.length ? "…" : "") + left }] : [];
  // For a substantial rewrite show the proposed text, leaving the full
  // comparison in review. A pure deletion must stay visible.
  let budget = 86;
  for (const [index, run] of runs.entries()) {
    if (run.kind === "remove" && run.text.length > 32 && runs[index + 1]?.kind === "add") continue;
    const chars = Array.from(run.text);
    result.push({ kind: run.kind, text: chars.slice(0, budget).join("") });
    budget -= chars.length;
    if (budget <= 0) {
      result.push({ kind: "same", text: "…" });
      break;
    }
  }
  return result;
}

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
