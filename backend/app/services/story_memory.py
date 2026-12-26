"""Author-confirmed story facts, anchored to the chapter order at request time."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import NamedTuple

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Chapter, Novel, StoryMemory
from app.schemas.story_memory import StoryMemoryResponse


def _utc(value: datetime | None) -> datetime | None:
    # SQLite returns naive UTC after a commit, even for aware input.
    if value is not None and value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


class ChapterInfo(NamedTuple):
    id: int
    sort_order: int
    volume: str
    created_at: datetime
    updated_at: datetime

    @property
    def position(self) -> tuple[int, int]:
        return self.sort_order, self.id


class MemoryIndex:
    def __init__(self, db: Session, novel_id: int) -> None:
        self.db = db
        self.novel_id = novel_id
        self.chapters = {
            row.id: ChapterInfo(*row)
            for row in db.query(
                Chapter.id, Chapter.sort_order, Chapter.volume, Chapter.created_at, Chapter.updated_at
            ).filter(Chapter.novel_id == novel_id, Chapter.deleted_at.is_(None))
        }
        self.revisions: dict[int, str | None] = {}

    def stale(self, memory: StoryMemory) -> bool:
        if memory.reveal_chapter_id is not None:
            reveal = self.chapters.get(memory.reveal_chapter_id)
            if not reveal or _utc(reveal.created_at) != _utc(memory.reveal_created_at):
                return True
        if memory.source_chapter_id is None:
            return False
        chapter = self.chapters.get(memory.source_chapter_id)
        if not chapter or _utc(chapter.created_at) != _utc(memory.source_created_at):
            return True
        if memory.source_revision and _utc(chapter.updated_at) != _utc(memory.source_updated_at):
            # Avoid loading an entire book on each generation. A changed timestamp
            # alone is inconclusive (for instance after a version restore).
            if chapter.id not in self.revisions:
                row = self.db.query(Chapter).filter_by(
                    novel_id=self.novel_id, id=chapter.id
                ).populate_existing().first()
                self.revisions[chapter.id] = row.revision if row else None
            return self.revisions[chapter.id] != memory.source_revision
        return False

    def response(self, memory: StoryMemory) -> StoryMemoryResponse:
        result = StoryMemoryResponse.model_validate(memory)
        result.stale = self.stale(memory)
        return result


def context_memories(
    db: Session, novel: Novel, *, before_chapter: Chapter | None = None,
    through_chapter: Chapter | None = None, before_sort_order: int | None = None,
) -> list[StoryMemory]:
    """Use the editor's (sort_order, id) position, including ties and volume changes."""
    anchor = before_chapter or through_chapter
    if through_chapter and (before_chapter or before_sort_order is not None):
        raise ValueError("不能同时指定前文与后文边界")
    if anchor and anchor.novel_id != novel.id:
        raise ValueError("上下文章节不属于当前作品")
    rows = db.query(StoryMemory).filter_by(novel_id=novel.id, status="confirmed").order_by(
        StoryMemory.updated_at.desc(), StoryMemory.id.desc()
    ).all()
    if not rows:
        return []
    index = MemoryIndex(db, novel.id)
    if anchor:
        target = index.chapters.get(anchor.id)
        if target is None:
            return []
        position = target.position
    else:
        # An insertion at sort_order S precedes all existing chapters with S.
        position = (before_sort_order, -1) if before_sort_order is not None else None
        target = max(
            (ch for ch in index.chapters.values() if position is None or ch.position < position),
            key=lambda ch: ch.position, default=None,
        )
    visible = []
    for row in rows:
        if row.secret and row.reveal_chapter_id is None:
            continue
        if row.layer == "volume" and (target is None or target.volume != row.volume):
            continue
        if index.stale(row):
            continue
        if position is not None:
            if row.reveal_chapter_id is not None and index.chapters[row.reveal_chapter_id].position > position:
                continue
            if row.source_chapter_id is not None:
                source = index.chapters[row.source_chapter_id].position
                if source > position or (source == position and through_chapter is None):
                    continue
        visible.append(row)
    return visible


def chapter_for_memory(db: Session, novel_id: int, chapter_id: int, language: str) -> Chapter:
    chapter = db.query(Chapter).filter_by(
        novel_id=novel_id, id=chapter_id, deleted_at=None,
    ).populate_existing().first()
    if chapter is None:
        raise HTTPException(404, "Restore the missing chapter or choose a different one."
                            if language == "en" else "找不到此作品的关联章节，请先恢复章节或更换关联")
    return chapter


def apply_memory_fields(
    db: Session, memory: StoryMemory, fields: dict[str, object], language: str = "zh",
) -> None:
    """Manual edits never publish a pending model suggestion implicitly."""
    old_source, old_reveal = memory.source_chapter_id, memory.reveal_chapter_id
    en = language == "en"
    for key, value in fields.items():
        if value is None and key not in {"source_chapter_id", "reveal_chapter_id"}:
            raise HTTPException(422, "Complete the required fields." if en else "请填写完整的记忆内容")
        setattr(memory, key, value)
    if memory.layer == "chapter" and memory.source_chapter_id is None:
        raise HTTPException(422, "Select a source chapter." if en else "章节记忆需要关联来源章节")
    if memory.source_chapter_id is not None:
        source = chapter_for_memory(db, memory.novel_id, memory.source_chapter_id, language)
        if source.id == old_source and _utc(memory.source_created_at) != _utc(source.created_at):
            raise HTTPException(409, "The original source was deleted. Choose a different chapter."
                                if en else "来源章节已删除，请重新关联其他章节")
        memory.source_created_at = source.created_at
        if not memory.volume and memory.layer == "volume":
            memory.volume = source.volume
    else:
        memory.source_created_at = None
    if memory.layer == "volume" and not memory.volume:
        raise HTTPException(422, "Enter a volume name." if en else "分卷记忆需要指定卷名")
    if not memory.secret:
        memory.reveal_chapter_id = None
    if memory.reveal_chapter_id is not None:
        reveal = chapter_for_memory(db, memory.novel_id, memory.reveal_chapter_id, language)
        if reveal.id == old_reveal and _utc(memory.reveal_created_at) != _utc(reveal.created_at):
            raise HTTPException(409, "The reveal chapter was deleted. Choose a different chapter."
                                if en else "解密章节已删除，请重新关联其他章节")
        memory.reveal_created_at = reveal.created_at
    else:
        memory.reveal_created_at = None
