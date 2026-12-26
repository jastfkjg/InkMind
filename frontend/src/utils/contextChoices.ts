import type { ContextItem } from "@/api/story";

export type ContextRules = { pinned: string[]; excluded: string[] };
export const emptyRules: ContextRules = { pinned: [], excluded: [] };

export function contextKey(userId: number, novelId: number, chapterId: number) {
  return `inkmind_context:${userId}:${novelId}:${chapterId}`;
}

export function readContextRules(storage: Pick<Storage, "getItem">, key: string): ContextRules {
  const raw = storage.getItem(key);
  if (!raw) return emptyRules;
  const parsed = JSON.parse(raw);
  const keys = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(v => typeof v === "string" && v.length > 0);
  if (!keys(parsed?.pinned) || !keys(parsed?.excluded)) throw new Error("Invalid context settings");
  return { pinned: parsed.pinned, excluded: parsed.excluded };
}

export function updateContextRule(rules: ContextRules, key: string, next: "pin" | "exclude" | "default") {
  const pinned = rules.pinned.filter(id => id !== key);
  const excluded = rules.excluded.filter(id => id !== key);
  if (next === "pin") pinned.push(key);
  if (next === "exclude") excluded.push(key);
  return { pinned, excluded };
}

// Only the server's current candidates are eligible. A stored pin cannot restore
// a deleted, stale, future, or secret record.
export function contextSelection(items: ContextItem[], rules: ContextRules, checked: string[] | null) {
  const included = new Set(checked);
  const exclusions = new Set(rules.excluded);
  const pins = new Set(rules.pinned);
  return items.filter(item => !exclusions.has(item.rule_key) &&
    (pins.has(item.rule_key) || (checked === null ? item.selected : included.has(item.rule_key))));
}
