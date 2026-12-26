"""Resolve a chat's actual library scope, reading position and offline lookups."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Chapter, Character, Novel, NovelMemo


def _number(value: str) -> int:
    if value.isdecimal():
        return int(value)
    result = pending = 0
    for char in value:
        if char in "十百千":
            result += (pending or 1) * {"十": 10, "百": 100, "千": 1000}[char]
            pending = 0
        elif char.isdecimal():
            pending = pending * 10 + int(char)
        else:
            pending = "零一二三四五六七八九".index(char.replace("〇", "零").replace("两", "二"))
    return result + pending


_NUMBER = re.compile(
    r"第\s*([零〇一二两三四五六七八九十百千\d]{1,8})\s*章|\b(?:ch(?:apter)?\.?)[ #]*(\d{1,8})\b", re.I,
)
_BOOK_NUMBER = re.compile(
    r"第\s*([零〇一二两三四五六七八九十百千\d]{1,5})\s*(?:部|本)(?:作品|小说|书)?|"
    r"\b(?:book|novel)\s*#?(\d{1,5})\b|\b(first|second|third)\s+(?:book|novel)\b", re.I,
)
_LOOKUP = re.compile(
    r"^(?:请|帮我|给我|让我|我想|麻烦|please\s+|can you\s+)*"
    r"(看一下|看看|看下|读一下|读读|查一下|列一下|查看|显示|打开|列出|列举|展示|找出|查询|浏览|阅读|读|看|"
    r"show(?: me)?|view|read|open|list|display|what are)?\s*",
    re.I,
)
_BOOK_CUE = re.compile(
    r"归档|删除|删掉|续写|改写|重写|改名|更名|参照|参考|对比|比较|"
    r"\b(?:archive|unarchive|delete|rewrite|continue|revise|rename|compare|reference)\b"
)
_NEW_IDEA = re.compile(
    r"(?:写|构思|创作|设计)(?:新书|(?:一?[本部个篇]|新)[^。！？\n]{0,80}(?:小说|故事|作品|新书))|"
    r"\b(?:write|draft|create|plan|brainstorm) (?:a |an )?(?:new )?[^.!?\n]{0,80}\b(?:book|novel|story)\b"
)
_SINGULAR = re.compile(
    r"本书|本章|这(?:一)?(?:部作品|本书|本小说|章)|当前(?:作品|章节?)|"
    r"\b(?:this|current|primary) (?:book|novel|chapter)\b"
)
_CONTINUE = re.compile(
    r"续写|接着写|继续写|往下写|改写|重写|润色|"
    r"\b(?:continue|revise|rewrite|polish|append)\b"
)
_NEW_CHAPTER = re.compile(
    r"(?<![续改重])(?:写|创作|起草|新建|新增|生成|添加)\s*(?:一个)?(?:新)?第\s*"
    r"[零〇一二两三四五六七八九十百千\d]+\s*章|"
    r"\b(?:write|draft|create|add|generate) (?:a |the )?(?:new )?chapter\s*#?\d+"
)


@dataclass(frozen=True)
class Entry:
    id: int
    number: int
    title: str


@dataclass
class Book:
    novel: Novel
    entries: list[Entry]
    targets: list[Chapter]

    def label(self, chapter: Entry, en: bool) -> str:
        index = f"Chapter {chapter.number}" if en else f"第{chapter.number}章"
        return f"{index} {chapter.title}".strip()

    def link(self, entry: Entry | None = None, *, en: bool) -> dict:
        title = self.novel.title
        if entry:
            title += " · " + self.label(entry, en)
        return {"novel_id": self.novel.id, "chapter_id": entry.id if entry else None, "title": title}


def _strip_titles(text: str, novels: list[Novel], en: bool) -> tuple[str, list[Novel]]:
    """Longest titles first. A single-character title must be quoted."""
    named = []
    lookup = _LOOKUP.match(text).group(1)
    new_idea = _NEW_IDEA.search(text)
    for novel in sorted(novels, key=lambda n: -len(n.title)):
        title = novel.title.strip().casefold()
        if not title:
            continue
        for token in (f"《{title}》", f'"{title}"', f"“{title}”", f"「{title}」", title):
            if token == title and (len(title) < 2 or title in {"作品", "章节", "大纲", "人物", "小说"}):
                continue
            if token not in text:
                continue
            # A common noun in an unrelated idea should not send an existing
            # manuscript to the provider. Accept explicit, quoted titles anywhere.
            if token == title:
                suffix = text.removeprefix(title).strip()
                direct = text.startswith(title) and re.fullmatch(
                    r"(?:的)?(?:目录|章节目录|人物|角色|大纲|备忘录?|chapters|outline|characters)[?？。]?", suffix,
                )
                if not (lookup or direct or text == title or (
                    not new_idea and _BOOK_CUE.search(text.replace(title, ""))
                )):
                    continue
            if token == title and title.isascii():
                pattern = r"(?<![a-z0-9])" + re.escape(title) + r"(?![a-z0-9])"
                if not re.search(pattern, text):
                    continue
                text = re.sub(pattern, " ", text)
            else:
                text = text.replace(token, " ")
            if any(other.id != novel.id and other.title.strip().casefold() == title for other in novels):
                raise HTTPException(422, "Several books share this title. Select one book." if en
                                    else "有多部作品同名，请先选中其中一部。")
            named.append(novel)
            break
    return text, named


def _book_followup(text: str, library: list[Novel], history: list[dict]) -> tuple[str, list[Novel], int | None]:
    """Resolve 'the second book' against the last *displayed* order, never the current sort."""
    links = next((event.get("links", []) for event in reversed(history) if event["role"] == "assistant"), [])
    displayed = list(dict.fromkeys(link["novel_id"] for link in links))
    if not displayed:
        return text, [], None
    index = {n.id: n for n in library}
    ordinals = _BOOK_NUMBER.findall(text)
    if ordinals:
        positions = [("first", "second", "third").index(c) + 1 if c else _number(a or b)
                     for a, b, c in ordinals]
        if not all(1 <= n <= len(displayed) for n in positions):
            return text, [], None
        displayed = [displayed[i - 1] for i in dict.fromkeys(positions)]
        text = _BOOK_NUMBER.sub("", text)
    elif len(displayed) != 1 or not (_CONTINUE.search(text) or re.search(
        r"这本|那本|这部|那部|本书|章节|第.{1,12}章|本章|这章|写下一章|\b(?:that book|this book|chapter)\b", text,
    )):
        return text, [], None
    for link in links:
        book = index.get(link["novel_id"])
        if not book or not (link["title"] == book.title or link["title"].startswith(book.title + " · ")):
            return text, [], None
    chapter_id = links[0].get("chapter_id") if len(links) == 1 and not _NUMBER.search(text) else None
    return text, [index[i] for i in displayed], chapter_id


class StudioScope:
    """Only an explicitly selected or named book contributes prose to the model."""

    def __init__(
        self, db: Session, user_id: int, novel_ids: list[int], chapter_id: int | None,
        message: str, language: str, history: list[dict], *, has_selection: bool,
    ) -> None:
        self.db = db
        self.en = language == "en"
        self.current_id = chapter_id
        query = select(Novel).where(Novel.user_id == user_id)
        if novel_ids:
            query = query.where(Novel.id.in_(novel_ids))
        self.library = list(db.scalars(query.order_by(Novel.updated_at.desc(), Novel.id.desc())))
        if novel_ids:
            by_id = {n.id: n for n in self.library}
            if not set(novel_ids) <= by_id.keys():
                raise HTTPException(404, "Book not found." if self.en else "作品不存在")
            self.library = [by_id[i] for i in novel_ids]
        text, named = _strip_titles(message.strip().casefold(), self.library, self.en)
        if not named and chapter_id is None and not has_selection and not _NEW_IDEA.search(text):
            if not novel_ids:
                text, named, self.current_id = _book_followup(text, self.library, history)
            elif _CONTINUE.search(text) and not _NUMBER.search(text):
                # An explicit editor position always wins. In book-only chat,
                # "continue" after reading one chapter should follow that link.
                _, previous, position = _book_followup(text, self.library, history)
                if position and previous[0].id == novel_ids[0]:
                    self.current_id = position
        if len(named) > 20:
            raise HTTPException(422, "Choose up to 20 books." if self.en else "每次最多选择 20 部作品")
        self.named = bool(named)
        continuing = _CONTINUE.search(text) and not re.search(
            r"各自|分别|每一?[本部]|这些|\b(?:each|both|these|all)\b", text,
        )
        self.singular = bool(_SINGULAR.search(text) or continuing)
        # An included title may be a style reference. It must not steal the selection
        # or become the target of "continue this chapter in the style of …".
        self.focus_primary = has_selection or bool(
            novel_ids and continuing and re.search(r"参考|参照|借鉴|模仿|\b(?:style of|reference|inspired by)\b", text)
        )
        self.novels = self.library if novel_ids else named
        self.lookup_ids = {n.id for n in named}
        self.numbers = list(dict.fromkeys(_number(a or b) for a, b in _NUMBER.findall(text)))
        if self.numbers and not has_selection and not re.search(
            r"这[一段章]|本章|当前|这里|\b(?:here|current|this)\b", text,
        ):
            # Switching from the current editor position to an earlier chapter by
            # number must not pull later prose or unrevealed facts into the model.
            self.current_id = None
        self.request = _LOOKUP.sub("", _NUMBER.sub(" # ", text)).strip(" .?!。！？　")
        self.creating_chapter = bool(_NEW_CHAPTER.search(text) and not _CONTINUE.search(text))
        if self.current_id is not None and (not self.novels or not db.scalar(
            select(Chapter.id).filter_by(id=self.current_id, novel_id=self.novels[0].id)
        )):
            raise HTTPException(404, "Chapter not found." if self.en else "章节不存在")
        self.books: list[Book] = []
        for novel in self.novels:
            rows = db.execute(select(Chapter.id, Chapter.title).filter_by(novel_id=novel.id)
                              .order_by(Chapter.sort_order, Chapter.id))
            entries = [Entry(row.id, i, row.title) for i, row in enumerate(rows, start=1)]
            ids = [entries[n - 1].id for n in self.numbers if 0 < n <= len(entries)]
            if self.current_id and novel.id == self.novels[0].id and self.current_id not in ids:
                ids.append(self.current_id)
            if not ids and entries and (not self.numbers or self.creating_chapter):
                ids = [entries[-1].id]
            if len(ids) > 20:
                raise HTTPException(422, "Choose up to 20 chapters." if self.en else "每次最多引用 20 章")
            # The ID map is only for restoring the order requested by the author.
            targets = {c.id: c for c in db.scalars(select(Chapter).filter_by(novel_id=novel.id)
                                                  .where(Chapter.id.in_(ids)))}
            self.books.append(Book(novel, entries, [targets[i] for i in ids if i in targets]))

    def lookup(self) -> dict | None:
        """Entire-command matches only. Free-form writing requests always go to the model."""
        text = re.sub(r"^(?:我的|我有多少|我有|我写了|我写的|全部|所有|有多少|有几|"
                      r"how many |the |all |my |of |in |this book['’]s |this |当前作品的?|本书的?|[这那](?:本书|部作品)的?|本作品的?)*",
                      "", self.request.replace("this chapter", "current chapter"))
        text = re.sub(r" do i have$", "", text)
        text = re.sub(r"(?:的|和|与|、|及|\b(?:and|of|in|the|for|my)\b|,|，|\s)", "", text)
        if re.fullmatch(r"(?:有哪些|所有|全部|最近|我有几部|几部|几本|哪些)?(?:书|图书|书籍|作品|小说|书架|作品库|works?|novels?|books?|library)(?:列表|有哪些|清单|目录|list)?", text):
            return self._catalog()
        if re.fullmatch(r"(?:有哪些|所有|全部|最近)?(?:各章|章节|章|目录|章目|chapters?|contents|tablecontents)(?:目录|列表|标题|有哪些|清单|list)?", text):
            return self._contents()
        if re.fullmatch(r"(?:人物|角色|人物卡|角色卡|characters?)(?:列表|资料|小传|有哪些|清单|list)?", text):
            return self._notes(characters=True)
        if re.fullmatch(r"(?:大纲|故事大纲|备忘录?|笔记|outlines?|notes?|memos?)(?:列表|清单|list)?", text):
            return self._notes(characters=False, outline="纲" in text or "outline" in text)
        if re.fullmatch(r"(?:#+|这章|这一章|当前章(?:节)?|本章|最后一章|最新一章|currentchapter|latestchapter|lastchapter)(?:正文|原文|内容|全文|概要|摘要|summary|text)?|正文|原文", text):
            return self._read(text)
        if not text and self.named:
            return self._contents()
        return None

    def _reply(self, content: str, links: list[dict]) -> dict[str, Any]:
        return {"content": content, "links": links[:200], "sources": [], "actions": []}

    @property
    def requested(self) -> list[Book]:
        if self.focus_primary:
            return self.books[:1]
        if self.named:
            return [b for b in self.books if b.novel.id in self.lookup_ids]
        return self.books[:1] if self.singular else self.books

    def missing_chapter(self) -> dict | None:
        """An explicit number must never silently address the final chapter."""
        missing = [book for book in self.requested if any(
            n < 1 or n > len(book.entries) for n in self.numbers
        )]
        if not missing or self.creating_chapter:
            return None
        return self._reply(
            "That chapter does not exist. Select an existing chapter or ask me to write a new one."
            if self.en else "没有这一章。请指定已有章节，或告诉我要新写一章。",
            [book.link(en=self.en) for book in missing],
        )

    def _catalog(self) -> dict:
        novels = [b.novel for b in self.requested] or self.library
        if not novels:
            return self._reply("Your library is empty. Tell me an idea to start a book." if self.en
                               else "作品库还是空的。说说你的灵感，我们可以从一个开头开始。", [])
        counts = dict(self.db.execute(
            select(Chapter.novel_id, func.count(Chapter.id)).join(Novel, Novel.id == Chapter.novel_id)
            .where(Novel.user_id == novels[0].user_id).group_by(Chapter.novel_id)
        ).all())
        links = []
        for n in novels[:200]:
            count = counts.get(n.id, 0)
            label = (f"{count} chapter{'s' if count != 1 else ''}" if self.en else f"{count} 章")
            if n.is_archived:
                label += " · " + ("Archived" if self.en else "已归档")
            links.append({"novel_id": n.id, "title": f"{n.title} · {label}"})
        content = f"{len(novels)} book{'s' if len(novels) != 1 else ''}" if self.en else f"共 {len(novels)} 部作品"
        if self.books:
            content = ("In this conversation · " if self.en else "当前对话范围 · ") + content
        if len(links) < len(novels):
            content += " · First 200 shown" if self.en else " · 展示前 200 部"
        return self._reply(content, links)

    def _choose_book(self) -> dict:
        if not self.library:
            return self._catalog()
        return self._reply("Which book? Select one or include its title." if self.en
                           else "想看哪一部？选中作品，或在对话中写出书名。", self._catalog()["links"])

    def _contents(self) -> dict:
        if not self.books:
            return self._choose_book()
        lines, links = [], []
        for book in self.requested:
            total = len(book.entries)
            count = f"{total} chapter{'s' if total != 1 else ''}" if self.en else f"{total} 章"
            lines.append(f"{book.novel.title} · {count}")
            links.extend(book.link(e, en=self.en) for e in book.entries[:200])
            if total == 0:
                links.append(book.link(en=self.en))
        if sum(len(book.entries) or 1 for book in self.requested) > 200:
            lines.append("Showing the first 200. Ask by chapter number for others." if self.en
                         else "先展示前 200 项，其余章节可以按章号查看。")
        return self._reply("\n\n".join(lines), links)

    def _read(self, text: str) -> dict:
        if not self.books:
            return self._choose_book()
        lines, links = [], []
        limit = 90000 // (len(self.requested) * max(1, len(self.numbers)))
        for book in self.requested:
            entries = {e.id: e for e in book.entries}
            targets = book.targets[:1]
            if text.startswith(("最新", "最后", "latest", "last")) and book.entries:
                targets = [self.db.get(Chapter, book.entries[-1].id)]
            elif self.numbers:
                targets = [c for c in book.targets if entries[c.id].number in self.numbers]
            if not targets or len(targets) < len(self.numbers):
                lines.append(book.novel.title + (" · No such chapter" if self.en else " · 没有这一章"))
                links.append(book.link(en=self.en))
            for chapter in targets:
                link = book.link(entries[chapter.id], en=self.en)
                links.append(link)
                body = chapter.summary if text.endswith(("摘要", "概要", "summary")) else chapter.content
                shown = body[:limit] or ("(Empty)" if self.en else "（空）")
                if len(body) > limit:
                    shown += "\n\n…" + (" Open the chapter for the full text." if self.en else " 打开章节查看全文。")
                lines.append(link["title"] + "\n\n" + shown)
        return self._reply("\n\n".join(lines), links)

    def _notes(self, *, characters: bool, outline: bool = False) -> dict:
        if not self.books:
            return self._choose_book()
        lines, links = [], []
        for book in self.requested:
            links.append(book.link(en=self.en))
            lines.append(book.novel.title)
            if characters:
                entries = [f"{c.name} · {c.profile}" for c in self.db.scalars(
                    select(Character).filter_by(novel_id=book.novel.id).order_by(Character.id).limit(100))]
            else:
                query = select(NovelMemo).filter_by(novel_id=book.novel.id)
                if outline:
                    query = query.where(NovelMemo.title.contains("大纲") | NovelMemo.title.ilike("%outline%"))
                entries = [f"{m.title}\n\n{m.body}" for m in self.db.scalars(
                    query.order_by(NovelMemo.id.desc()).limit(100))]
            lines.append("\n\n".join(entries)[:90000 // len(self.books)] or ("(Empty)" if self.en else "（空）"))
        return self._reply("\n\n".join(lines), links)
