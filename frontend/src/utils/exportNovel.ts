import type { Chapter, Novel } from "@/types";

export type ExportTextFormat = "txt" | "md";
export type ExportFormat = ExportTextFormat | "pdf";

/** 文件名安全化，避免路径符等 */
export function safeExportBaseName(title: string): string {
  const t = (title || "未命名").trim() || "未命名";
  return t.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 80);
}

export function sortChaptersForExport(chapters: Chapter[]): Chapter[] {
  return chapters.slice().sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.id - b.id;
  });
}

/** 根据范围筛选章节（保持顺序） */
export function chaptersForScope(
  chapters: Chapter[],
  scope: "all" | "partial",
  selectedIds: ReadonlySet<number>
): Chapter[] {
  const sorted = sortChaptersForExport(chapters);
  if (scope === "all") return sorted;
  return sorted.filter((c) => selectedIds.has(c.id));
}

export function parseChapterRange(value: string, count: number): number[] | null {
  const picked = new Set<number>();
  for (const part of value.normalize("NFKC").split(/[,，、]/)) {
    const match = /^\s*(\d+)\s*(?:[-–—至]\s*(\d+)\s*)?$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]), end = Number(match[2] || match[1]);
    if (start < 1 || end < start || end > count) return null;
    for (let i = start; i <= end; i++) picked.add(i);
  }
  return [...picked];
}

type ManuscriptOptions = { includeBackground?: boolean; language?: string; chapterNumbers?: ReadonlyMap<number, number> };

function chapterHeading(chapter: Chapter, index: number, options: ManuscriptOptions) {
  const number = options.chapterNumbers?.get(chapter.id) ?? index + 1;
  return chapter.title?.trim() || (options.language === "en" ? `Chapter ${number}` : `第 ${number} 章`);
}

export function buildExportPlainText(novel: Novel, list: Chapter[], options: ManuscriptOptions = {}): string {
  const lines: string[] = [];
  const title = novel.title?.trim() || (options.language === "en" ? "Untitled" : "未命名");
  lines.push(options.language === "en" ? title : `《${title}》`);
  lines.push("");
  const bg = options.includeBackground && novel.background?.trim();
  if (bg) {
    lines.push(options.language === "en" ? "Story background" : "—— 作品背景 ——");
    lines.push(bg);
    lines.push("");
  }
  if (list.length === 0) {
    lines.push(options.language === "en" ? "(No chapters)" : "（暂无章节）");
    return lines.join("\n");
  }
  list.forEach((ch, i) => {
    const chTitle = chapterHeading(ch, i, options);
    lines.push(chTitle, "");
    lines.push((ch.content || "").trimEnd());
    lines.push("");
  });
  return lines.join("\n").trimEnd() + "\n";
}

export function buildExportMarkdown(novel: Novel, list: Chapter[], options: ManuscriptOptions = {}): string {
  const title = novel.title?.trim() || (options.language === "en" ? "Untitled" : "未命名");
  const parts: string[] = [];
  parts.push(options.language === "en" ? `# ${title}` : `# 《${title}》`);
  parts.push("");
  const bg = options.includeBackground && novel.background?.trim();
  if (bg) {
    parts.push(options.language === "en" ? "## Story background" : "## 作品背景");
    parts.push("");
    parts.push(bg);
    parts.push("");
  }
  if (list.length === 0) {
    parts.push(options.language === "en" ? "*(No chapters)*" : "*（暂无章节）*");
    return parts.join("\n");
  }
  list.forEach((ch, i) => {
    const chTitle = chapterHeading(ch, i, options);
    parts.push(`## ${chTitle}`);
    parts.push("");
    parts.push((ch.content || "").trimEnd());
    parts.push("");
  });
  return parts.join("\n").trimEnd() + "\n";
}

export function downloadTextFile(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadPdfBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.click();
  URL.revokeObjectURL(url);
}
