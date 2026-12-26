"""One material list for the author's preview and the actual model input."""

import hashlib
import json
from datetime import datetime, timezone

from fastapi import HTTPException

from app.models import Chapter, Character, Novel, NovelMemo, StoryMemory
from app.schemas.generation_context import ContextKind, GenerationContextItem
from app.schemas.story_memory import Layer

_LABELS = {
    "style": ("文风说明", "Writing style"),
    "background": ("背景/世界观", "World building"),
    "summary": ("前文概要", "Chapter summary"),
    "ending": ("上章结尾原文（仅供衔接，不要重复）", "Previous ending (do not repeat)"),
    "character": ("人物", "Character"),
    "memo": ("备忘录", "Memo"),
    "book": ("全书记忆", "Book memory"),
    "volume": ("分卷记忆", "Volume memory"),
    "chapter": ("章节记忆", "Chapter memory"),
    "foreshadow": ("伏笔记忆", "Foreshadowing"),
}


def estimate_input_tokens(text: str) -> int:
    """Offline approximation. Preview must not fetch a tokenizer or affect usage."""
    ascii_count = len(text.encode("ascii", "ignore"))
    return len(text) - ascii_count + (ascii_count + 3) // 4


def _digest(*parts: object) -> str:
    data = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()[:16]


def _utc_key(value: datetime) -> str:
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value.isoformat()


def _format(item: GenerationContextItem, language: str) -> str:
    label = _LABELS[item.layer or item.kind][int(language == "en")]
    heading = label if item.kind in ("background", "style") else f"{label} · {item.title}"
    return f"【{heading}】\n{item.text}"


class ContextMaterials:
    def __init__(self, novel: Novel, chapter: Chapter | None, language: str) -> None:
        self.items: list[GenerationContextItem] = []
        self._language = language
        self._book = _digest(novel.id, _utc_key(novel.created_at))
        self._target = (chapter.id, _utc_key(chapter.created_at)) if chapter else None
        if language == "en":
            self.base = f"Title: {novel.title}\nGenre: {novel.genre or 'Unspecified'}"
        else:
            self.base = f"【作品标题】{novel.title}\n【类型】{novel.genre or '未指定'}"

    def add(
        self, kind: ContextKind, source: Chapter | Character | Novel | NovelMemo | StoryMemory,
        title: str, text: str, *, selected: bool = True, pinned: bool = False, layer: Layer | None = None,
    ) -> None:
        if not text.strip():
            return
        # Persist pin/exclusion preferences across edits, but reject a stale actual
        # request. IDs alone are not stable when SQLite deletes its last row.
        # StoryMemory has SQLite AUTOINCREMENT, unlike the older tables.
        created = None if isinstance(source, StoryMemory) else _utc_key(source.created_at)
        identity = _digest(self._book, created)
        rule_key = f"{kind}:{source.id}:{identity}"
        revision = _digest(self._target, layer, title, text)
        item = GenerationContextItem(
            key=f"{rule_key}:{revision}", rule_key=rule_key, kind=kind,
            title=title or _LABELS[layer or kind][int(self._language == "en")],
            text=text, selected=selected or pinned, pinned=pinned,
            source_id=source.id, layer=layer, tokens=0,
        )
        item.tokens = estimate_input_tokens("\n\n" + _format(item, self._language))
        self.items.append(item)

    def render(self, keys: list[str] | None = None) -> str:
        if keys is None:
            selected = {item.key for item in self.items if item.selected}
        else:
            selected = set(keys)
            if len(selected) != len(keys) or not selected.issubset({item.key for item in self.items}):
                raise HTTPException(409, "所选参考资料已变更或不可用，请刷新后重新确认")
        return "\n\n".join([
            self.base, *(_format(item, self._language) for item in self.items if item.key in selected)
        ])
