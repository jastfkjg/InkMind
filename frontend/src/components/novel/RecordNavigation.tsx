import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Input } from "antd";
import {
  BookOutlined, EditOutlined, FileTextOutlined, PlusOutlined, SearchOutlined, UserOutlined,
} from "@ant-design/icons";
import { Link, useMatch, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useI18n } from "@/i18n";
import type { Character, Memo } from "@/types";
import "@/styles/record-workspace.css";

type Navigation = {
  slot: HTMLDivElement | null;
  setSlot: (element: HTMLDivElement | null) => void;
  onSelect?: () => void;
};

const NavigationContext = createContext<Navigation>({ slot: null, setSlot: () => {} });

// Keep the directory in the same React tree as the form or browser that owns
// the data. Switching between a drawer and the dock never reloads a record.
export function RecordNavigationProvider({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return <NavigationContext.Provider value={{ slot, setSlot, onSelect }}>{children}</NavigationContext.Provider>;
}

export default function RecordNavigation() {
  const { setSlot } = useContext(NavigationContext);
  return <div ref={setSlot} className="record-directory" />;
}

export function useRecordDocked() {
  return Boolean(useContext(NavigationContext).slot);
}

type DirectoryItem = { id: number; title: string };

export function RecordDirectory({ items, count, selectedId, query, onQuery, onSelect }: {
  items: DirectoryItem[];
  count: number;
  selectedId?: number;
  query: string;
  onQuery: (value: string) => void;
  onSelect: (id: number) => void;
}) {
  const { slot, onSelect: closeDrawer } = useContext(NavigationContext);
  const { t } = useI18n();
  const { novelId } = useParams();
  const people = useMatch("/novels/:novelId/people/*");
  const base = `/novels/${novelId}/${people ? "people" : "memos"}`;
  const creating = useMatch(`${base}/new`);
  const [searchOpen, setSearchOpen] = useState(false);
  const current = useRef<HTMLButtonElement>(null);
  const label = t(people ? "novel_tab_people" : "novel_tab_memos");
  const searchLabel = t(people ? "management_people_search" : "management_memos_search");
  const addLabel = t(people ? "people_create_character" : "memos_create_memo");
  const showSearch = searchOpen || Boolean(query);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [slot, selectedId]);
  if (!slot) return null;
  return createPortal(<>
    <div className="record-directory__heading">
      <span>{label} <span className="record-directory__count">{count}</span></span>
      <button type="button" aria-label={searchLabel} title={searchLabel} aria-expanded={showSearch}
        onClick={() => { if (showSearch) onQuery(""); setSearchOpen(!showSearch); }}><SearchOutlined aria-hidden /></button>
      {!creating && <Link aria-label={addLabel} title={addLabel} to={`${base}/new`} onClick={closeDrawer}><PlusOutlined aria-hidden /></Link>}
    </div>
    {showSearch && <div className="record-directory__search">
      <Input autoFocus={searchOpen} type="search" aria-label={searchLabel} placeholder={searchLabel}
        value={query} onChange={event => onQuery(event.target.value)} allowClear />
      <span role="status">{t("management_search_count").replace("{count}", String(items.length))}</span>
    </div>}
    <nav className="record-directory__items" aria-label={label}>
      {items.map(item => (
        <button key={item.id} type="button" title={item.title}
          ref={selectedId === item.id ? current : undefined}
          aria-current={selectedId === item.id ? "true" : undefined}
          onClick={() => { closeDrawer?.(); onSelect(item.id); }}>
          {people ? <UserOutlined aria-hidden /> : <FileTextOutlined aria-hidden />}
          <span className="record-directory__title">{item.title}</span>
        </button>
      ))}
      {!items.length && query && <p>{t("management_no_results")}</p>}
    </nav>
  </>, slot);
}

export function EditorDirectory({ entries, selectedId }: {
  entries: Character[] | Memo[]; selectedId?: number;
}) {
  const { t } = useI18n();
  const { novelId } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Keep search local during edits. Changing URL search params would
  // otherwise trigger the unsaved-changes guard on every keystroke.
  const [query, setQuery] = useState("");
  const keyword = query.trim().toLocaleLowerCase();
  const items = entries.filter(item => !keyword || ("name" in item ?
    [item.name, item.profile, item.notes] : [item.title, item.body]
  ).join(" ").toLocaleLowerCase().includes(keyword)).map(item => ({
    id: item.id,
    title: "name" in item ? item.name : item.title.trim() || item.body.trim().slice(0, 40) || t("memos_no_title"),
  }));
  function select(id: number) {
    if (id === selectedId) return;
    const item = entries.find(entry => entry.id === id);
    if (!item) return;
    const next = new URLSearchParams(params);
    next.set("selected", String(id));
    if (query) next.set("q", query);
    else next.delete("q");
    navigate(`/novels/${novelId}/${"name" in item ? "people" : "memos"}/${id}/edit?${next}`);
  }
  return <RecordDirectory items={items} count={entries.length} selectedId={selectedId}
    query={query} onQuery={setQuery} onSelect={select} />;
}

export type SettingField = "title" | "writingStyle" | "background";

export function SettingsDirectory({ active, onFocus }: {
  active: SettingField;
  onFocus: (field: SettingField) => void;
}) {
  const { slot, onSelect } = useContext(NavigationContext);
  const { t } = useI18n();
  if (!slot) return null;
  const entries = [
    ["title", "peopleform_basic_info", <BookOutlined aria-hidden />],
    ["writingStyle", "writing_style", <EditOutlined aria-hidden />],
    ["background", "background_setting", <FileTextOutlined aria-hidden />],
  ] as const;
  return createPortal(<>
    <div className="record-directory__heading">{t("record_settings")}</div>
    <nav className="record-directory__items" aria-label={t("record_settings")}>
      {entries.map(([id, label, icon]) => (
        <button type="button" key={id} aria-current={id === active ? "true" : undefined}
          onClick={() => { onSelect?.(); requestAnimationFrame(() => onFocus(id)); }}>
          {icon}<span>{t(label)}</span>
        </button>
      ))}
    </nav>
  </>, slot);
}
