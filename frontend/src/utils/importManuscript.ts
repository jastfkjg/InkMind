export type ImportedChapter = { volume: string; title: string; content: string };
export type Manuscript = { title: string; chapters: ImportedChapter[] };

export function decodeManuscript(buffer: ArrayBuffer): string {
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(b);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(b);
  }
}

const numbering = "[0-9０-９〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+";
const volume = new RegExp(
  "^(?:第\\s*" + numbering + "\\s*[卷部]|卷\\s*" + numbering + "|(?:volume|book|part)\\s+[\\divxlcdm]+\\b)",
  "i",
);
const chapter = new RegExp(
  "^(?:第\\s*" +
    numbering +
    "\\s*[章节回]|chapter\\s+[\\divxlcdm]+\\b|(?:序章|楔子|尾声|后记|序言|prologue|epilogue)(?:$|[\\s：:、·—-]))",
  "i",
);
const trimBoundary = (text: string) => text.replace(/^\n+|\n+$/g, "");

export function parseManuscript(source: string, filename: string): Manuscript {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const titleFromFile = filename.replace(/\.(?:txt|md|markdown)$/i, "");
  const markdown = /\.(md|markdown)$/i.test(filename);
  const lines = text.split("\n");
  const headings = new Map<number, { text: string; level: number }>();
  let fence = "";
  lines.forEach((line, i) => {
    const cleaned = line.trim();
    const marker = markdown && /^(`{3,}|~{3,})/.exec(cleaned)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && cleaned === marker) fence = "";
      return;
    }
    if (fence || !cleaned || cleaned.length > 512) return;
    const md = markdown && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(cleaned);
    if (md) headings.set(i, { text: md[2], level: md[1].length });
    else if (
      cleaned.length <= 100 &&
      (volume.test(cleaned) || chapter.test(cleaned)) &&
      !/[。！？；]$/.test(cleaned)
    )
      headings.set(i, { text: cleaned, level: 0 });
  });
  const sequence = [...headings.entries()];
  const firstLine = lines.findIndex((line) => !!line.trim());
  const first = headings.get(firstLine);
  const bookHeading =
    first?.level === 1 &&
    !chapter.test(first.text) &&
    !volume.test(first.text) &&
    sequence.filter(([, h]) => h.level === 1).length === 1;
  const quoted = /^《(.+)》$/.exec(lines[firstLine]?.trim() || "");
  const title = bookHeading ? first!.text.replace(/^《(.+)》$/, "$1") : quoted?.[1] || titleFromFile;
  // An H2 followed by H3 can denote a volume. Once a chapter starts, deeper headings stay in its prose.
  const volumeLines = new Set(
    sequence
      .filter(
        ([line, h], i) =>
          h.level === 2 &&
          !chapter.test(h.text) &&
          sequence[i + 1]?.[1].level === 3 &&
          !lines
            .slice(line + 1, sequence[i + 1][0])
            .join("")
            .trim(),
      )
      .map(([line]) => line),
  );
  const chapters: ImportedChapter[] = [];
  let currentVolume = "",
    currentTitle = "",
    chapterLevel = 0,
    explicit = false;
  let volumeStart = -1;
  let body: string[] = [];
  function flush() {
    const content = trimBoundary(body.join("\n"));
    if (explicit || content.trim()) chapters.push({ volume: currentVolume, title: currentTitle, content });
    body = [];
    explicit = false;
    currentTitle = "";
    chapterLevel = 0;
  }
  lines.forEach((line, i) => {
    if (i === firstLine && (bookHeading || quoted)) return;
    const h = headings.get(i);
    if (!h) {
      body.push(line);
      return;
    }
    if ((volume.test(h.text) || volumeLines.has(i)) && h.text.length <= 120) {
      flush();
      if (volumeStart === chapters.length) chapters.push({ volume: currentVolume, title: "", content: "" });
      currentVolume = h.text;
      volumeStart = chapters.length;
      return;
    }
    if (chapter.test(h.text) || (h.level > 0 && h.level <= (chapterLevel || (currentVolume ? 3 : 2)))) {
      flush();
      currentTitle = h.text;
      chapterLevel = h.level;
      explicit = true;
      return;
    }
    body.push(line);
  });
  flush();
  if (volumeStart === chapters.length) chapters.push({ volume: currentVolume, title: "", content: "" });
  if (!chapters.length && text.trim())
    chapters.push({ volume: currentVolume, title: "", content: trimBoundary(text) });
  return { title, chapters };
}

export function mergePrevious(chapters: ImportedChapter[], index: number): ImportedChapter[] {
  if (index <= 0 || !chapters[index]) return chapters;
  const current = chapters[index],
    previous = chapters[index - 1];
  const content = [
    previous.content,
    current.volume !== previous.volume ? current.volume : "",
    current.title,
    current.content,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [...chapters.slice(0, index - 1), { ...previous, content }, ...chapters.slice(index + 1)];
}

export function splitChapter(chapters: ImportedChapter[], index: number, caret: number): ImportedChapter[] {
  const row = chapters[index];
  const left = row.content.slice(0, caret),
    right = row.content.slice(caret);
  if (!left.trim() || !right.trim()) return chapters;
  return [
    ...chapters.slice(0, index),
    { ...row, content: trimBoundary(left) },
    { volume: row.volume, title: "", content: trimBoundary(right) },
    ...chapters.slice(index + 1),
  ];
}
