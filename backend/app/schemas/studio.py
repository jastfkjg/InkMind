"""Public API for creative conversations. Targets never come from a confirmation body."""

from datetime import datetime, timezone
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator, BaseModel, ConfigDict, Field, PositiveInt, StringConstraints,
    field_serializer, model_validator,
)

from app.schemas.character import CharacterCreate

ActionKind = Literal[
    "create_novel", "update_novel", "archive_novel", "unarchive_novel",
    "create_chapter", "append_chapter", "revise_chapter", "delete_chapter",
    "create_character", "create_memo",
]
ThreadTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Text = Annotated[str, StringConstraints(max_length=200_000)]
MessageText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30_000)]


def _unique(ids: list[int]) -> list[int]:
    if len(set(ids)) != len(ids):
        raise ValueError("作品不能重复选择")
    return ids


MAX_BOOKS = 20
NovelIds = Annotated[list[PositiveInt], Field(max_length=MAX_BOOKS), AfterValidator(_unique)]


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ThreadCreate(Request):
    title: ThreadTitle | None = None
    novel_ids: NovelIds = Field(default_factory=list)
    chapter_id: PositiveInt | None = None


class ThreadScope(Request):
    novel_ids: NovelIds
    chapter_id: PositiveInt | None


class ThreadUpdate(Request):
    title: ThreadTitle | None = None
    novel_ids: NovelIds | None = None
    chapter_id: PositiveInt | None = None
    expected_scope: ThreadScope | None = None


class MessageCreate(Request):
    request_id: UUID | None = None
    message: MessageText
    expected_scope: ThreadScope | None = None
    selection: str = Field(default="", max_length=12_000)
    selection_start: int | None = Field(default=None, ge=0)
    expected_revision: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def check_start(self) -> Self:
        if self.selection_start is not None and not self.selection:
            raise ValueError("请选择原文")
        return self


class GenerationCancel(Request):
    request_id: UUID | None = None


class StudioPreferenceUpdate(Request):
    instructions: str = Field(max_length=4000)


class StudioPreferenceResponse(BaseModel):
    instructions: str


class DraftChapter(Request):
    title: str = Field(default="", max_length=512)
    summary: Text = ""
    content: Text = ""


class DraftCharacter(CharacterCreate):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
    profile: Text = ""
    notes: Text = ""


class StudioPayload(Request):
    title: str | None = Field(default=None, max_length=512)
    genre: str | None = Field(default=None, max_length=128)
    background: Text | None = None
    writing_style: Text | None = None
    outline: Text | None = None
    characters: list[DraftCharacter] | None = Field(default=None, max_length=100)
    chapters: list[DraftChapter] | None = Field(default=None, max_length=50)
    summary: Text | None = None
    content: str | None = None  # A selection edit can span an arbitrarily long existing chapter.
    name: str | None = Field(default=None, max_length=256)
    profile: Text | None = None
    notes: Text | None = None
    body: Text | None = None


class ActionApply(Request):
    payload: StudioPayload | None = None


class StudioLink(Request):
    novel_id: PositiveInt
    chapter_id: PositiveInt | None = None
    title: str = Field(min_length=1, max_length=1200)


class FromDatabase(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    @field_serializer("created_at", "updated_at", check_fields=False)
    def _utc(self, value: datetime) -> str:
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()


class ActionResponse(FromDatabase):
    id: int
    kind: ActionKind
    status: Literal["pending", "applied", "undone", "dismissed"]
    novel_id: int | None
    chapter_id: int | None
    payload: StudioPayload
    before: dict[str, str] | None  # Existing manuscript data may predate today's input limits.


class MessageResponse(FromDatabase):
    id: int
    role: Literal["user", "assistant"]
    content: str
    created_at: datetime
    sources: list[str]
    links: list[StudioLink]
    actions: list[ActionResponse]


class ThreadSummary(FromDatabase):
    id: int
    title: str
    novel_ids: list[int]
    chapter_id: int | None
    updated_at: datetime
    pending_message: str | None
    pending_request_id: str | None


class ThreadResponse(ThreadSummary):
    messages: list[MessageResponse]
