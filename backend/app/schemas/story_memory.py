from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveInt, StringConstraints, field_serializer

Layer = Literal["book", "volume", "chapter", "character", "foreshadow"]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Content = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Volume = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]


class MemoryFact(BaseModel):
    layer: Layer
    title: Title
    content: Content


class StoryMemoryCreate(MemoryFact):
    model_config = ConfigDict(extra="forbid")
    source_chapter_id: PositiveInt | None = None
    volume: Volume = ""
    secret: bool = False
    reveal_chapter_id: PositiveInt | None = None


class StoryMemoryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    layer: Layer | None = None
    title: Title | None = None
    content: Content | None = None
    source_chapter_id: PositiveInt | None = None
    volume: Volume | None = None
    secret: bool | None = None
    reveal_chapter_id: PositiveInt | None = None


class StoryMemoryResponse(StoryMemoryCreate):
    model_config = ConfigDict(from_attributes=True)
    id: int
    novel_id: int
    status: Literal["pending", "confirmed"]
    stale: bool = False
    updated_at: datetime

    @field_serializer("updated_at")
    def serialize_updated_at(self, value: datetime) -> str:
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()


class StoryMemoryReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[PositiveInt] = Field(min_length=1, max_length=500)
    action: Literal["confirm", "ignore"]


class StoryMemoryExtract(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapter_id: PositiveInt
    expected_revision: str | None = Field(default=None, max_length=64)
    llm_provider: str | None = Field(default=None, max_length=128)
