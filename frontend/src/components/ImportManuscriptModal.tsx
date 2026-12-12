import { useEffect, useRef, useState } from "react";
import { Modal } from "antd";
import { FileTextOutlined, UploadOutlined } from "@ant-design/icons";
import { useI18n } from "@/i18n";
import { apiErrorMessage, importManuscript } from "@/api/client";
import {
  decodeManuscript,
  mergePrevious,
  parseManuscript,
  splitChapter,
  type ImportedChapter,
  type Manuscript,
} from "@/utils/importManuscript";

type Edit = { chapters: ImportedChapter[]; index: number };
export default function ImportManuscriptModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (id: number, chapter: number) => void;
}) {
  const { t } = useI18n();
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const readId = useRef(0);
  const sending = useRef(false);
  const [book, setBook] = useState<Manuscript | null>(null);
  const [filename, setFilename] = useState("");
  const [index, setIndex] = useState(0);
  const [filter, setFilter] = useState("");
  const [caret, setCaret] = useState(0);
  const [history, setHistory] = useState<Edit[]>([]);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [mobilePage, setMobilePage] = useState<"list" | "page">("list");
  const requestId = useRef("");
  useEffect(
    () => () => {
      readId.current++;
    },
    [],
  );
  async function openFile(file?: File) {
    if (!file || sending.current) return;
    const attempt = ++readId.current;
    setError("");
    setReading(false);
    if (!/\.(txt|md|markdown)$/i.test(file.name)) {
      setError(t("imp_format_error"));
      return;
    }
    setReading(true);
    try {
      const text = decodeManuscript(await file.arrayBuffer());
      if (attempt !== readId.current) return;
      if (!text.trim() || text.includes("\u0000")) {
        setError(t("imp_empty"));
        return;
      }
      const draft = parseManuscript(text, file.name);
      setBook(draft);
      setFilter("");
      setFilename(file.name);
      setIndex(0);
      setCaret(0);
      setHistory([]);
      setMobilePage("list");
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      requestId.current = [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
      ].join("-");
    } catch {
      if (attempt === readId.current) setError(t("imp_read_error"));
    } finally {
      if (attempt === readId.current) setReading(false);
    }
  }
  function select(i: number) {
    setIndex(i);
    setCaret(0);
    setMobilePage("page");
    if (editor.current) editor.current.scrollTop = 0;
  }
  function update(fields: Partial<ImportedChapter>) {
    if (!book) return;
    setBook({ ...book, chapters: book.chapters.map((c, i) => (i === index ? { ...c, ...fields } : c)) });
    setHistory([]);
  }
  function restructure(chapters: ImportedChapter[], next: number) {
    if (!book || book.chapters === chapters) return;
    setHistory((h) => [...h.slice(-9), { chapters: book.chapters, index }]);
    setBook({ ...book, chapters });
    select(next);
  }
  async function submit() {
    if (!book || !book.title.trim() || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await importManuscript(requestId.current, book.title.trim(), book.chapters);
      onImported(result.novel_id, result.first_chapter_id);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const row = book?.chapters[index];
  const indexed =
    book?.chapters
      .map((chapter, i) => ({ chapter, i }))
      .filter(({ chapter, i }) =>
        `${i + 1} ${chapter.title} ${chapter.volume}`
          .toLocaleLowerCase()
          .includes(filter.trim().toLocaleLowerCase()),
      ) || [];
  const name = (i: number) => t("write_chapter_number").replace("{number}", String(i + 1));
  return (
    <Modal
      open
      title={t("imp_title")}
      width={book ? 900 : 540}
      className="manuscript-dialog import-dialog"
      closable={!busy}
      maskClosable={false}
      keyboard={!busy}
      onCancel={onClose}
      footer={
        book ? (
          <div className="import-footer">
            <span>{t("imp_count").replace("{n}", String(book.chapters.length))}</span>
            <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
              {t("common_cancel")}
            </button>
            <button
              className="btn btn-primary"
              onClick={submit}
              disabled={busy || reading || !book.title.trim() || book.title.length > 512}
            >
              {t(busy ? "imp_saving" : "imp_confirm")}
            </button>
          </div>
        ) : null
      }
    >
      <input
        hidden
        type="file"
        accept=".txt,.md,.markdown"
        ref={fileInput}
        onChange={(e) => {
          void openFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {reading && <p role="status">{t("imp_reading")}</p>}
      {!book || !row ? (
        <button
          type="button"
          className={`import-drop${dragging ? " is-over" : ""}`}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void openFile(e.dataTransfer.files[0]);
          }}
        >
          <UploadOutlined aria-hidden="true" />
          <strong>{t("imp_choose")}</strong>
          <small>{t("imp_file_hint")}</small>
        </button>
      ) : (
        <fieldset disabled={busy} className="import-fields">
          <div className="import-source">
            <FileTextOutlined aria-hidden="true" />
            <span>{filename}</span>
            <button type="button" className="btn btn-ghost" onClick={() => fileInput.current?.click()}>
              {t("imp_switch")}
            </button>
          </div>
          <label className="import-book-title">
            {t("imp_book_title")}
            <input
              className="input"
              maxLength={512}
              value={book.title}
              aria-label={t("imp_book_title")}
              onChange={(e) => setBook({ ...book, title: e.target.value })}
            />
          </label>
          <div className="ms-switch import-mobile-tabs">
            {(["list", "page"] as const).map((v) => (
              <button key={v} onClick={() => setMobilePage(v)} aria-pressed={mobilePage === v}>
                {t(v === "list" ? "imp_directory" : "ms_body_tab")}
              </button>
            ))}
          </div>
          <div className={`import-spread mobile-${mobilePage}`}>
            <nav className="import-index" aria-label={t("imp_directory")}>
              <input
                className="input import-search"
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                aria-label={t("write_search_chapters")}
                placeholder={t("write_search_chapters")}
              />
              {!indexed.length && <p role="status">{t("write_search_empty")}</p>}
              {indexed.map(({ chapter: ch, i }, pos) => (
                <div key={i}>
                  {(pos === 0 || indexed[pos - 1].chapter.volume !== ch.volume) && (
                    <small>{ch.volume || t("ms_no_volume")}</small>
                  )}
                  <button aria-current={i === index ? "page" : undefined} onClick={() => select(i)}>
                    {!/^第.{1,10}[章回节]|^chapter\s/i.test(ch.title) && <span>{i + 1}</span>}
                    {ch.title || t("write_untitled_chapter")}
                  </button>
                </div>
              ))}
            </nav>
            <div className="import-chapter">
              <div className="import-heading-fields">
                <label>
                  {t("ms_volume")}
                  <input
                    className="input"
                    value={row.volume}
                    maxLength={120}
                    onChange={(e) => update({ volume: e.target.value })}
                  />
                </label>
                <label>
                  {t("imp_chapter_title")}
                  <input
                    className="input"
                    value={row.title}
                    maxLength={512}
                    placeholder={name(index)}
                    onChange={(e) => update({ title: e.target.value })}
                  />
                </label>
              </div>
              <label className="import-body-label">
                {t("imp_preview")}
                <textarea
                  ref={editor}
                  className="textarea"
                  aria-label={t("imp_preview")}
                  value={row.content}
                  onChange={(e) => {
                    update({ content: e.target.value });
                    setCaret(e.target.selectionStart);
                  }}
                  onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
                  onClick={(e) => setCaret(e.currentTarget.selectionStart)}
                  onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
                />
              </label>
              <div className="import-edits">
                <button
                  className="btn btn-ghost"
                  onClick={() => restructure(mergePrevious(book.chapters, index), index - 1)}
                  disabled={!index}
                >
                  {t("imp_merge")}
                </button>
                <button
                  className="btn btn-ghost"
                  disabled={!row.content.slice(0, caret).trim() || !row.content.slice(caret).trim()}
                  onClick={() => restructure(splitChapter(book.chapters, index, caret), index + 1)}
                >
                  {t("imp_split")}
                </button>
                {history.length > 0 && (
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      const prev = history[history.length - 1];
                      setBook({ ...book, chapters: prev.chapters });
                      setHistory(history.slice(0, -1));
                      select(prev.index);
                    }}
                  >
                    {t("trash_undo")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </fieldset>
      )}
    </Modal>
  );
}
