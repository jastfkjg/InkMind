from datetime import datetime, timezone
from uuid import UUID

from pydantic import BaseModel, Field, field_serializer


def _utc_dt(v: datetime) -> datetime:
    """Ensure datetime is treated as UTC in ISO format."""
    if v.tzinfo is None:
        return v.replace(tzinfo=timezone.utc)
    return v


class NovelCreate(BaseModel):
    title: str = Field(default="未命名作品", max_length=512)
    background: str = ""
    genre: str = Field(default="", max_length=128)
    writing_style: str = ""
    create_first_chapter: bool = False


class ImportedChapter(BaseModel):
    title: str = Field(max_length=512)
    volume: str = Field(default="", max_length=120)
    content: str


class ManuscriptIn(BaseModel):
    request_id: UUID
    title: str = Field(min_length=1, max_length=512)
    chapters: list[ImportedChapter] = Field(min_length=1)


class ImportedBook(BaseModel):
    novel_id: int
    first_chapter_id: int


class NovelUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=512)
    background: str | None = None
    genre: str | None = Field(default=None, max_length=128)
    writing_style: str | None = None
    is_pinned: bool = False
    is_archived: bool = False


class NovelOut(BaseModel):
    id: int
    user_id: int
    title: str
    background: str
    genre: str
    writing_style: str
    is_pinned: bool = False
    is_archived: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}

    @field_serializer("created_at", "updated_at")
    def serialize_dt(self, v: datetime) -> str:
        return _utc_dt(v).isoformat()


class NovelListResponse(NovelOut):
    chapter_count: int = 0
    total_words: int = 0
    last_chapter_id: int | None = None
    last_chapter_title: str | None = None
    last_edited_at: datetime

    @field_serializer("last_edited_at")
    def serialize_last_edited(self, v: datetime) -> str:
        return _utc_dt(v).isoformat()
