"""References are selected by server-issued, revision-bound keys, never by raw text."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.generation_limits import TargetWordCount
from app.schemas.story_memory import Layer

ContextKeys = Annotated[list[Annotated[str, Field(min_length=1, max_length=100)]], Field(max_length=256)]
ContextKind = Literal["background", "style", "summary", "ending", "character", "memo", "memory"]


class GenerationContextIn(BaseModel):
    mode: Literal["generate", "batch", "rewrite", "append", "selection"] = "generate"
    summary: str | None = None
    title: str | None = None
    word_count: TargetWordCount | None = None
    chapter_count: int = Field(default=1, ge=1, le=20)
    instruction: str = ""
    content: str | None = None


class GenerationContextItem(BaseModel):
    key: str
    rule_key: str
    kind: ContextKind
    title: str
    text: str
    tokens: int
    selected: bool
    pinned: bool
    layer: Layer | None = None
    source_id: int


class GenerationContextResponse(BaseModel):
    items: list[GenerationContextItem]
    base_tokens: int
    estimated_tokens: int
