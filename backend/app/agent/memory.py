"""小说专项记忆管理：管理前文情节摘要、人物登场状态。"""

from __future__ import annotations

import re

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Query, Session

from app.models import Character, Chapter, ChapterReference, Novel, NovelMemo
from app.services.context_materials import ContextMaterials
from app.services.story_memory import context_memories
from app.generation_limits import PREVIOUS_CHAPTER_ENDING_CHARS

_BG_MAX = 2200
_WRITING_STYLE_MAX = 700
_SUMMARY_LINE_MAX = 320
_MEMORY_DEFAULT_CHARS = 6000
_PREV_CHAPTER_COUNT = 3


def _clip(s: str | None, n: int) -> str:
    t = (s or "").strip()
    if len(t) <= n:
        return t
    return t[: n - 1] + "…"


def _extract_keywords(text: str) -> set[str]:
    """从文本中提取关键词（2字及以上的中文词 + 英文单词）。"""
    chinese_words = re.findall(r"[\u4e00-\u9fff]{2,}", text)
    english_words = re.findall(r"[a-zA-Z]{2,}", text)
    return set(chinese_words + [word.casefold() for word in english_words])


def _mentions_name(text: str, name: str) -> bool:
    name = name.strip()
    if not name:
        return False
    if re.search(r"[\u4e00-\u9fff]", name):
        return name in text
    # English names are case-insensitive, but Ann must not match Joanne.
    return re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", text, re.IGNORECASE) is not None


class NovelMemory:
    """小说专项记忆：管理前文情节摘要、人物登场状态。

    提供上下文检索能力，支持：
    - 按时间顺序取最近 N 章概要（前文情节）
    - 按关键词召回相关人物（本章涉及的角色）
    - 统一构建生成上下文字符串

    before_chapter 排除当前章及后文（优先于 before_sort_order）；
    before_sort_order 用于在指定位置插入新章；through_chapter 包含续写锚点。
    不指定边界表示在全书末尾追加。
    """

    def __init__(
        self, db: Session, novel: Novel, *,
        before_chapter: Chapter | None = None,
        before_sort_order: int | None = None,
        through_chapter: Chapter | None = None,
    ) -> None:
        self._db = db
        self._novel = novel
        for chapter in (before_chapter, through_chapter):
            if chapter is not None and chapter.novel_id != novel.id:
                raise ValueError("上下文章节不属于当前作品")
        if through_chapter is not None and (before_chapter is not None or before_sort_order is not None):
            raise ValueError("不能同时指定前文与后文边界")
        self._before_chapter = before_chapter
        self._before_sort_order = before_sort_order
        self._through_chapter = through_chapter

    @property
    def novel(self) -> Novel:
        return self._novel

    def _preceding_chapters_query(self) -> Query[Chapter]:
        """Apply the same chronological boundary to summaries and prose endings."""
        query = self._db.query(Chapter).filter(Chapter.novel_id == self._novel.id)
        anchor = self._before_chapter or self._through_chapter
        if anchor is not None:
            # Match the editor's (sort_order, id) order, including ties.
            id_bound = Chapter.id <= anchor.id if self._through_chapter is not None else Chapter.id < anchor.id
            query = query.filter(or_(
                Chapter.sort_order < anchor.sort_order,
                and_(Chapter.sort_order == anchor.sort_order, id_bound),
            ))
        elif self._before_sort_order is not None:
            query = query.filter(Chapter.sort_order < self._before_sort_order)
        return query.order_by(Chapter.sort_order.desc(), Chapter.id.desc())

    def get_relevant_chapters(self, limit: int = _PREV_CHAPTER_COUNT) -> list[Chapter]:
        """Return recent nonempty summaries before the writing position."""
        if limit <= 0:
            return []
        return (self._preceding_chapters_query()
                .filter(func.trim(Chapter.summary, " \t\r\n") != "")
                .limit(limit).all())

    def _previous_chapter(self) -> Chapter | None:
        return self._preceding_chapters_query().first()

    def get_previous_chapter_ending(self) -> dict[str, str | int] | None:
        """Use the immediate preceding chapter even if its summary is missing."""
        chapter = self._previous_chapter()
        if chapter is None:
            return None
        return {
            "id": chapter.id,
            "title": chapter.title or "无标题",
            "content": (chapter.content or "").strip()[-PREVIOUS_CHAPTER_ENDING_CHARS:],
        }

    def get_relevant_characters(self, chapter_summary: str) -> list[Character]:
        """根据本章概要，通过关键词匹配召回可能登场的人物。

        优先直接匹配人物姓名，再以设定关键词补充召回。
        """
        return self._match_characters(self._characters(), chapter_summary)

    def _characters(self) -> list[Character]:
        return self._db.query(Character).filter_by(novel_id=self._novel.id).order_by(Character.id).all()

    @staticmethod
    def _match_characters(all_chars: list[Character], chapter_summary: str) -> list[Character]:
        keywords = _extract_keywords(chapter_summary)
        if not chapter_summary.strip():
            return []

        matched: list[tuple[bool, int, Character]] = []
        for char in all_chars:
            char_keywords = _extract_keywords(f"{char.name} {char.profile}")
            overlap = keywords & char_keywords
            mentioned = _mentions_name(chapter_summary, char.name)
            if mentioned or overlap:
                matched.append((mentioned, len(overlap), char))

        matched.sort(key=lambda x: (x[0], x[1]), reverse=True)
        return [char for _, _, char in matched]

    def build_lightweight_context(self) -> str:
        """构建轻量级上下文，仅包含作品元数据。

        用于 AI 对话等不需要完整上下文的场景，
        避免将大量内容注入主 Agent 上下文窗口。
        """
        genre = self._novel.genre or "未指定"
        bg_brief = _clip(self._novel.background, 200) or "（未填写）"

        chapter_count = (
            self._db.query(Chapter)
            .filter(Chapter.novel_id == self._novel.id)
            .count()
        )

        char_count = (
            self._db.query(Character)
            .filter(Character.novel_id == self._novel.id)
            .count()
        )

        return f"""【作品标题】{self._novel.title}
【类型】{genre}
【背景简介】{bg_brief}
【章节数】{chapter_count}
【人物数】{char_count}"""

    def materials(self, chapter_summary: str, *, language: str = "zh") -> ContextMaterials:
        """收集可供选择的资料。界面、默认生成、自定义生成共用时间边界和截断规则。"""
        db, novel = self._db, self._novel
        anchor = self._before_chapter or self._through_chapter
        materials = ContextMaterials(novel, anchor, language)
        materials.add("style", novel, "", _clip(novel.writing_style, _WRITING_STYLE_MAX))
        materials.add("background", novel, "", _clip(novel.background, _BG_MAX))

        summaries = self.get_relevant_chapters(limit=5)
        for index, chapter in reversed(list(enumerate(summaries))):
            materials.add(
                "summary", chapter, chapter.title, _clip(chapter.summary, _SUMMARY_LINE_MAX),
                selected=index < _PREV_CHAPTER_COUNT,
            )
        previous = self._previous_chapter()
        if previous:
            materials.add(
                "ending", previous, previous.title,
                (previous.content or "").strip()[-PREVIOUS_CHAPTER_ENDING_CHARS:],
            )

        pins = set()
        if anchor:
            pins = {(ref.kind, ref.source_id) for ref in db.query(ChapterReference).filter_by(chapter_id=anchor.id)}
        characters = self._characters()
        matched = {char.id for char in self._match_characters(characters, chapter_summary)}
        for char in characters:
            details = "\n".join(filter(None, [_clip(char.profile, 400), _clip(char.notes, 200)]))
            materials.add(
                "character", char, char.name, details or char.name,
                selected=char.id in matched, pinned=("person", char.id) in pins,
            )
        for memo in db.query(NovelMemo).filter_by(novel_id=novel.id).order_by(NovelMemo.id):
            materials.add(
                "memo", memo, memo.title, _clip(memo.body, 1200) or memo.title,
                selected=False, pinned=("memo", memo.id) in pins,
            )

        # Newest confirmed facts first. Keep opt-in access to older facts without
        # letting a long novel crowd the writing task out of the default prompt.
        remaining = _MEMORY_DEFAULT_CHARS
        for memory in context_memories(
            db, novel, before_chapter=self._before_chapter,
            through_chapter=self._through_chapter, before_sort_order=self._before_sort_order,
        ):
            size = len(memory.title) + len(memory.content)
            selected = size <= remaining
            if selected:
                remaining -= size
            materials.add(
                "memory", memory, memory.title, memory.content, layer=memory.layer, selected=selected,
            )
        return materials

    def build_context(self, chapter_summary: str, *, language: str = "zh") -> str:
        """本章概要由各任务模板发送，此处仅渲染作品元数据和默认勾选资料。"""
        return self.materials(chapter_summary, language=language).render()
