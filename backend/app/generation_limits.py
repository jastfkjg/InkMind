"""Shared chapter length contract for every generation entry point."""
from __future__ import annotations

import re
from typing import Annotated, Any

from pydantic import BeforeValidator, Field

DEFAULT_WORD_COUNT = 4000
MIN_WORD_COUNT = 1000
MAX_WORD_COUNT = 5000
PREVIOUS_CHAPTER_ENDING_CHARS = 1200


def normalize_word_count(value: Any = None) -> int:
    """Default omitted targets; reject invalid targets instead of silently ignoring them."""
    if value is None:
        return DEFAULT_WORD_COUNT
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int) or not MIN_WORD_COUNT <= value <= MAX_WORD_COUNT:
        raise ValueError(f"目标字数须为 {MIN_WORD_COUNT}–{MAX_WORD_COUNT} 之间的整数")
    return value


def count_characters(text: str | None) -> int:
    """Match the editor: Unicode characters excluding whitespace, including punctuation."""
    return len(re.sub(r"\s", "", text or ""))


TargetWordCount = Annotated[
    int,
    Field(ge=MIN_WORD_COUNT, le=MAX_WORD_COUNT),
    BeforeValidator(normalize_word_count),
]
