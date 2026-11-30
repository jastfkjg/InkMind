import type { AuthorAnnotation } from "../types";
type Anchor = Pick<AuthorAnnotation, "start" | "quote" | "prefix" | "suffix">;
export function captureAnchor(text: string, start: number, end: number): Anchor {
  return { start, quote: text.slice(start, end), prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64) };
}

export function locateAnchor(text: string, anchor: Anchor): number | null {
  if (!anchor.quote) return null;
  let best = -1, bestScore = -1, tied = false, matches = 0;
  for (let at = text.indexOf(anchor.quote); at >= 0; at = text.indexOf(anchor.quote, at + 1)) {
    matches++;
    let left = 0, right = 0;
    while (left < anchor.prefix.length && anchor.prefix[anchor.prefix.length - left - 1] === text[at - left - 1]) left++;
    while (right < anchor.suffix.length && anchor.suffix[right] === text[at + anchor.quote.length + right]) right++;
    const score = left + right;
    if (score > bestScore) { best = at; bestScore = score; tied = false; }
    else if (score === bestScore) tied = true;
  }
  return matches === 1 || (matches > 1 && !tied && bestScore > 0) ? best : null;
}
