/** Chapter timestamps are UTC; SQLite responses may omit the timezone suffix. */
export function chapterSaveTime(iso: string | null | undefined): number | null {
  if (!iso?.trim()) return null;
  const value = iso.trim();
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`;
  const timestamp = Date.parse(zoned);
  return Number.isFinite(timestamp) ? timestamp : null;
}
