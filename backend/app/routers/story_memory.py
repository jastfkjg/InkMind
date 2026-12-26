from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, update
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.language import Language
from app.models import StoryMemory
from app.routers.novels import _get_owned_novel
from app.schemas.story_memory import (
    StoryMemoryCreate, StoryMemoryExtract, StoryMemoryResponse, StoryMemoryReview, StoryMemoryUpdate,
)
from app.services.memory_extraction import extract_memories
from app.services.story_memory import MemoryIndex, apply_memory_fields

router = APIRouter(prefix="/novels/{novel_id}/memories", tags=["memories"])
Database = Annotated[Session, Depends(get_db)]


def _read(db: Session, novel_id: int) -> list[StoryMemoryResponse]:
    index = MemoryIndex(db, novel_id)
    rows = db.query(StoryMemory).filter_by(novel_id=novel_id).order_by(
        StoryMemory.updated_at.desc(), StoryMemory.id.desc()
    )
    return [index.response(row) for row in rows]


def _memory(db: Session, novel_id: int, memory_id: int, language: str) -> StoryMemory:
    memory = db.get(StoryMemory, memory_id)
    if memory is None or memory.novel_id != novel_id:
        raise HTTPException(404, "Memory not found." if language == "en" else "找不到这条作品记忆")
    return memory


@router.get("")
def list_memories(novel_id: int, user: CurrentUser, db: Database) -> list[StoryMemoryResponse]:
    _get_owned_novel(db, user.id, novel_id)
    return _read(db, novel_id)


@router.post("", status_code=201)
def create_memory(
    novel_id: int, body: StoryMemoryCreate, user: CurrentUser, db: Database, language: Language,
) -> StoryMemoryResponse:
    _get_owned_novel(db, user.id, novel_id)
    memory = StoryMemory(novel_id=novel_id, status="confirmed")
    apply_memory_fields(db, memory, body.model_dump(), language)
    db.add(memory)
    db.commit()
    return MemoryIndex(db, novel_id).response(memory)


@router.post("/extract")
def extract(
    novel_id: int, body: StoryMemoryExtract, user: CurrentUser, db: Database, language: Language,
) -> list[StoryMemoryResponse]:
    _get_owned_novel(db, user.id, novel_id)
    proposals = extract_memories(db, user, novel_id, body, language)
    index = MemoryIndex(db, novel_id)
    return [index.response(row) for row in proposals]


@router.post("/review")
def review(
    novel_id: int, body: StoryMemoryReview, user: CurrentUser, db: Database, language: Language,
) -> list[StoryMemoryResponse]:
    _get_owned_novel(db, user.id, novel_id)
    ids = set(body.ids)
    pending = (
        StoryMemory.novel_id == novel_id, StoryMemory.id.in_(ids), StoryMemory.status == "pending",
    )
    rows = db.query(StoryMemory).filter(*pending).all()
    conflict = "The pending memories have changed. Refresh and retry." if language == "en" else "待确认记忆已变化，请刷新后再试"
    if len(rows) != len(ids):
        raise HTTPException(409, conflict)
    if body.action == "confirm":
        index = MemoryIndex(db, novel_id)
        if any(index.stale(row) for row in rows):
            raise HTTPException(409, "The source has changed. Ignore outdated suggestions and extract again."
                                if language == "en" else "来源章节已变化，请忽略过期建议并重新提取")
        statement = update(StoryMemory).where(*pending).values(status="confirmed")
    else:
        statement = delete(StoryMemory).where(*pending)
    if db.execute(statement).rowcount != len(ids):
        db.rollback()
        raise HTTPException(409, conflict)
    db.commit()
    return _read(db, novel_id)


@router.patch("/{memory_id}")
def update_memory(
    novel_id: int, memory_id: int, body: StoryMemoryUpdate, user: CurrentUser, db: Database, language: Language,
) -> StoryMemoryResponse:
    _get_owned_novel(db, user.id, novel_id)
    row = _memory(db, novel_id, memory_id, language)
    fields = body.model_dump(exclude_unset=True)
    source_changed = fields.get("source_chapter_id", row.source_chapter_id) != row.source_chapter_id
    if row.status == "pending" and source_changed:
        raise HTTPException(422, "You cannot change the source of a pending memory."
                            if language == "en" else "待确认记忆的来源章节不能更改")
    edited = any(key in fields and fields[key] != getattr(row, key) for key in ("title", "content"))
    apply_memory_fields(db, row, fields, language)
    if row.status == "confirmed" and (edited or source_changed):
        # An explicit author rewrite is now independent of the old AI proposal.
        # Toggling the secret flag alone must not revive a stale suggestion.
        row.source_revision = None
        row.source_updated_at = None
    db.commit()
    return MemoryIndex(db, novel_id).response(row)


@router.delete("/{memory_id}", status_code=204)
def delete_memory(novel_id: int, memory_id: int, user: CurrentUser, db: Database, language: Language) -> None:
    _get_owned_novel(db, user.id, novel_id)
    db.delete(_memory(db, novel_id, memory_id, language))
    db.commit()
