"""Turn model suggestions into reviewable, version-checked manuscript changes.

All mutations run inside the route's single, short write transaction. Nothing
returned by a model can invoke this module's apply or undo paths directly.
"""

from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from pydantic import Field, PositiveInt
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.models import (
    Chapter, ChapterReference, Character, Novel, NovelMemo,
    StudioAction, StudioMessage, StudioThread,
)
from app.schemas.studio import MAX_BOOKS, ActionKind, Request, StudioLink, StudioPayload
from app.services.chapter_version import save_version_before_change

_NOVEL = {"title", "genre", "background", "writing_style"}
_CHAPTER = {"title", "summary", "content"}
_CHAPTER_EDITS = {"append_chapter", "revise_chapter", "delete_chapter"}
_METADATA_EDITS = {"update_novel", "archive_novel", "unarchive_novel"}
_FIELDS = {
    "create_novel": _NOVEL | {"outline", "chapters", "characters"},
    "update_novel": _NOVEL | {"outline"},
    "create_chapter": _CHAPTER,
    "append_chapter": _CHAPTER,
    "revise_chapter": _CHAPTER,
    "create_character": {"name", "profile", "notes"},
    "create_memo": {"title", "body"},
}
_CHANGED = "原稿或作品资料已变化，请重新生成建议。"
_MISSING = "作品或章节不存在，请重新选择。"


class Proposal(Request):
    kind: ActionKind
    novel_id: PositiveInt | None = None
    chapter_id: PositiveInt | None = None
    payload: StudioPayload = Field(default_factory=StudioPayload)
    # Captured by the studio agent from the ORM when reading the context.
    snapshot: dict[str, Any] = Field(default_factory=dict, alias="_snapshot")


class StudioReply(Request):
    content: str
    actions: list[Proposal] = Field(default_factory=list, max_length=12)
    sources: list[str] = Field(default_factory=list, max_length=40)
    links: list[StudioLink] = Field(default_factory=list, max_length=200)


def _stamp(value: datetime) -> str:
    return value.replace(tzinfo=None).isoformat()


def _validate(kind: str, payload: dict[str, Any]) -> None:
    if payload.keys() - _FIELDS.get(kind, set()):
        raise ValueError("包含不适用于此操作的字段")
    if "title" in payload:
        payload["title"] = payload["title"].strip()
    if kind == "create_novel" or (kind == "update_novel" and "title" in payload):
        if not payload.get("title"):
            raise ValueError("作品名称不能为空")
    if kind == "update_novel" and not (_NOVEL.intersection(payload) or payload.get("outline", "").strip()):
        raise ValueError("缺少要更新的作品资料")
    if kind == "create_character":
        payload["name"] = payload.get("name", "").strip()
        if not payload["name"]:
            raise ValueError("人物姓名不能为空")
    if kind == "create_memo" and not payload.get("body", "").strip():
        raise ValueError("备忘正文不能为空")
    if kind == "append_chapter" and not payload.get("content", "").strip():
        raise ValueError("续写正文不能为空")
    if kind in {"create_chapter", "revise_chapter"} and not any(payload.values()):
        raise ValueError("修改内容不能为空")
    if kind == "revise_chapter" and "content" in payload and not payload["content"].strip():
        raise ValueError("不能清空章节正文")
    if kind != "revise_chapter" and len(payload.get("content", "")) > 200_000:
        raise ValueError("单次生成内容过长")


def _book(db: Session, user_id: int, novel_id: int | None) -> Novel:
    novel = db.scalar(select(Novel).where(
        Novel.id == novel_id, Novel.user_id == user_id,
    ).with_for_update().execution_options(populate_existing=True))
    if not novel:
        raise HTTPException(404, _MISSING)
    return novel


def _chapter(db: Session, novel_id: int, chapter_id: int | None, *, trash: bool = False) -> Chapter:
    row = db.scalar(select(Chapter).where(
        Chapter.id == chapter_id, Chapter.novel_id == novel_id,
    ).with_for_update().execution_options(include_deleted_chapters=trash, populate_existing=True))
    if not row:
        raise HTTPException(404, _MISSING)
    return row


def scope_identity(db: Session, user_id: int, ids: list[int], chapter_id: int | None) -> dict[str, str]:
    """Retain identities as well as IDs, which may be reused by SQLite after deletion."""
    rows = db.execute(select(Novel.id, Novel.created_at).where(
        Novel.id.in_(ids), Novel.user_id == user_id,
    )).all() if ids else []
    if len(rows) != len(ids):
        raise HTTPException(404, _MISSING)
    stamps = {str(row.id): _stamp(row.created_at) for row in rows}
    if chapter_id is not None:
        if not ids:
            raise HTTPException(422, "请先选择章节所属的作品。")
        stamps["chapter"] = _stamp(_chapter(db, ids[0], chapter_id).created_at)
    return stamps


def set_scope(db: Session, thread: StudioThread, ids: list[int], chapter_id: int | None) -> None:
    if len(ids) > MAX_BOOKS:
        raise HTTPException(422, f"对话最多关联 {MAX_BOOKS} 部作品，请先移除一部再试。")
    thread.scope_identity = scope_identity(db, thread.user_id, ids, chapter_id)
    thread.novel_ids = ids
    thread.chapter_id = chapter_id


def _proposal(db: Session, thread: StudioThread, draft: Proposal, language: str) -> StudioAction:
    kind = draft.kind
    payload = draft.payload.model_dump(exclude_none=True)
    _validate(kind, payload)
    guard: dict[str, Any] = {"language": language}
    row = StudioAction(
        kind=kind, novel_id=draft.novel_id, chapter_id=draft.chapter_id, payload=payload,
        checkpoint=guard,
    )
    if kind == "create_novel":
        if draft.novel_id or draft.chapter_id:
            raise ValueError("新建作品不能指定已有目标")
        return row
    if thread.novel_ids and draft.novel_id not in thread.novel_ids:
        raise HTTPException(404, _MISSING)
    novel = _book(db, thread.user_id, draft.novel_id)
    stamp = draft.snapshot
    guard["book"] = _stamp(novel.created_at)
    if guard["book"] != _stamp(stamp["novel_created_at"]):
        raise HTTPException(409, _CHANGED)
    if kind in _CHAPTER_EDITS:
        ch = _chapter(db, novel.id, draft.chapter_id)
        if _stamp(ch.created_at) != _stamp(stamp["chapter_created_at"]):
            raise HTTPException(409, _CHANGED)
        # The author may have edited while the model was working. Keep the
        # generated text readable but bind confirmation to the *old* version.
        guard.update(chapter=_stamp(ch.created_at), revision=stamp["revision"])
        row.before = stamp["chapter_before"]
    elif draft.chapter_id:
        raise ValueError("不支持指定章节")
    if kind in _METADATA_EDITS:
        guard.update(updated=_stamp(stamp["novel_updated_at"]), archived=stamp.get("novel_archived", novel.is_archived))
        row.before = stamp["novel_before"]
    return row


def assistant_message(
    db: Session, thread: StudioThread, raw: dict[str, Any], language: str,
) -> StudioMessage:
    """Revalidate every link and proposed target before showing it to the author."""
    try:
        reply = StudioReply.model_validate(raw)
        if not (reply.content.strip() or reply.actions or reply.links):
            raise ValueError("模型未返回结果")
        if reply.links:
            ids = {link.novel_id for link in reply.links}
            if thread.novel_ids and not ids.issubset(thread.novel_ids):
                raise HTTPException(404, _MISSING)
            scope_identity(db, thread.user_id, list(ids), None)
            chapters = {link.chapter_id for link in reply.links if link.chapter_id is not None}
            owners = dict(db.execute(select(Chapter.id, Chapter.novel_id).where(
                Chapter.id.in_(chapters),
            )).all()) if chapters else {}
            if any(link.chapter_id and owners.get(link.chapter_id) != link.novel_id for link in reply.links):
                raise HTTPException(404, _MISSING)
        actions = [_proposal(db, thread, draft, language) for draft in reply.actions]
        targets = list(dict.fromkeys(a.novel_id for a in actions if a.novel_id is not None))
        if not thread.novel_ids and len(targets) > 1:
            # Named works in one request stay together even after accepting
            # a new chapter, which normally selects its book as the primary.
            set_scope(db, thread, targets, None)
        return StudioMessage(
            role="assistant", thread_id=thread.id, content=reply.content, sources=reply.sources,
            links=[link.model_dump() for link in reply.links],
            actions=actions,
        )
    except (ValueError, KeyError, AttributeError, TypeError):
        raise HTTPException(502, "未能生成有效的创作建议，请调整要求后重试。") from None


def _check_book(db: Session, thread: StudioThread, action: StudioAction) -> Novel:
    novel = _book(db, thread.user_id, action.novel_id)
    guard = action.checkpoint
    if guard["book"] != _stamp(novel.created_at):
        raise HTTPException(409, _CHANGED)
    if "updated" in guard and (
        guard["updated"] != _stamp(novel.updated_at) or guard["archived"] != novel.is_archived
    ):
        raise HTTPException(409, _CHANGED)
    return novel


def _check_chapter(db: Session, action: StudioAction, novel: Novel, *, trash: bool = False) -> Chapter:
    ch = _chapter(db, novel.id, action.chapter_id, trash=trash)
    guard = action.checkpoint
    if _stamp(ch.created_at) != guard["chapter"] or ch.revision != guard["revision"]:
        raise HTTPException(409, _CHANGED)
    if trash and (not ch.deleted_at or _stamp(ch.deleted_at) != guard["deleted"]):
        raise HTTPException(409, _CHANGED)
    return ch


def _file(db: Session, row: Novel | Chapter, **changes: Any) -> None:
    # Archiving or filing in the trash should not reorder recently edited books.
    model = type(row)
    db.execute(update(model).where(model.id == row.id).values(**changes, updated_at=row.updated_at))
    db.refresh(row)


def _scope(thread: StudioThread) -> dict[str, Any]:
    return dict(ids=thread.novel_ids, chapter_id=thread.chapter_id, identity=thread.scope_identity)


def _attach(db: Session, thread: StudioThread, guard: dict[str, Any], novel: Novel, chapter: Chapter | None) -> None:
    guard["previous"] = _scope(thread)
    ids = [novel.id, *(n for n in thread.novel_ids if n != novel.id)]
    set_scope(db, thread, ids, chapter.id if chapter else None)
    guard["attached"] = _scope(thread)


def _restore_scope(db: Session, thread: StudioThread, previous: dict[str, Any]) -> None:
    # The previous chapter might itself have been undone, trashed, or permanently
    # removed since the change. Never restore a stale ID or block the actual undo.
    identity = previous["identity"]
    books = {str(i): _stamp(created) for i, created in db.execute(
        select(Novel.id, Novel.created_at).filter(Novel.id.in_(previous["ids"]), Novel.user_id == thread.user_id)
    )}
    ids = [i for i in previous["ids"] if books.get(str(i)) == identity[str(i)]]
    chapter_id = previous["chapter_id"]
    if chapter_id:
        ch = db.scalar(select(Chapter).filter_by(id=chapter_id, novel_id=previous["ids"][0]))
        if not ch or not ids or ch.novel_id != ids[0] or _stamp(ch.created_at) != identity["chapter"]:
            chapter_id = None
    set_scope(db, thread, ids, chapter_id)


def _add_resource(db: Session, guard: dict[str, Any], resource: Character | NovelMemo) -> None:
    db.add(resource)
    db.flush()
    guard.update(
        resource_id=resource.id,
        resource_created=_stamp(resource.created_at),
        resource_updated=_stamp(resource.updated_at),
    )


def _create_book(db: Session, user_id: int, data: dict[str, Any]) -> tuple[Novel, Chapter]:
    novel = Novel(user_id=user_id, **{k: data[k] for k in _NOVEL.intersection(data)})
    db.add(novel)
    db.flush()
    chapters = [
        Chapter(novel_id=novel.id, sort_order=i, **seed)
        for i, seed in enumerate(data.get("chapters") or [{}])
    ]
    db.add_all(chapters)
    db.add_all([Character(novel_id=novel.id, **seed) for seed in data.get("characters", [])])
    db.flush()
    return novel, chapters[0]


def _merged_payload(action: StudioAction, edits: StudioPayload | None) -> dict[str, Any]:
    data = {**action.payload, **(edits.model_dump(exclude_none=True) if edits else {})}
    _validate(action.kind, data)
    return data


def matches_applied(action: StudioAction, edits: StudioPayload) -> bool:
    # A retry may contain only the edited fields, with untrimmed names or titles.
    try:
        return _merged_payload(action, edits) == action.payload
    except ValueError:
        return False


def apply_action(
    db: Session, thread: StudioThread, action: StudioAction, edits: StudioPayload | None,
) -> None:
    kind = action.kind
    try:
        data = _merged_payload(action, edits)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    guard = dict(action.checkpoint)
    if kind == "create_novel":
        novel, first = _create_book(db, thread.user_id, data)
        action.novel_id, action.chapter_id = novel.id, first.id
        guard["book"] = _stamp(novel.created_at)
        _attach(db, thread, guard, novel, first)
    else:
        novel = _check_book(db, thread, action)

    if kind == "update_novel":
        for key in _NOVEL.intersection(data):
            setattr(novel, key, data[key])
    if data.get("outline", "").strip():
        _add_resource(db, guard, NovelMemo(
            novel_id=novel.id, title="Story outline" if guard["language"] == "en" else "故事大纲",
            body=data["outline"],
        ))
    if kind in {"archive_novel", "unarchive_novel"}:
        archive = kind == "archive_novel"
        if novel.is_archived == archive:
            raise HTTPException(409, _CHANGED)
        _file(db, novel, is_archived=archive)
    if kind in _METADATA_EDITS:
        db.flush()
        guard.update(updated=_stamp(novel.updated_at), archived=novel.is_archived)
    if kind == "create_character":
        _add_resource(db, guard, Character(novel_id=novel.id, **data))
    if kind == "create_memo":
        _add_resource(db, guard, NovelMemo(novel_id=novel.id, **data))
    if kind == "create_chapter":
        last = db.scalar(select(func.max(Chapter.sort_order)).where(Chapter.novel_id == novel.id))
        ch = Chapter(novel_id=novel.id, sort_order=last + 1 if last is not None else 0, **data)
        db.add(ch)
        db.flush()
        action.chapter_id = ch.id
        guard.update(chapter=_stamp(ch.created_at), revision=ch.revision)
        _attach(db, thread, guard, novel, ch)
    if kind in _CHAPTER_EDITS:
        ch = _check_chapter(db, action, novel)
        if kind == "delete_chapter":
            deleted = datetime.now(timezone.utc)
            _file(db, ch, deleted_at=deleted)
            guard["deleted"] = _stamp(deleted)
            if thread.chapter_id == ch.id:
                guard["previous"] = _scope(thread)
                set_scope(db, thread, thread.novel_ids, None)
                guard["attached"] = _scope(thread)
        else:
            append = kind == "append_chapter"
            save_version_before_change(db, ch, "ai_append" if append else "ai_rewrite", commit=False)
            if append:
                text = data["content"]
                separator = "" if not ch.content or ch.content.endswith("\n") or text.startswith("\n") else "\n\n"
                ch.content += separator + text
            elif "content" in data:
                ch.content = data["content"]
            ch.title = data.get("title", ch.title)
            ch.summary = data.get("summary", ch.summary)
            guard["revision"] = ch.revision
    action.payload = data
    action.checkpoint = guard
    action.status = "applied"


def _remove_resource(db: Session, action: StudioAction, novel: Novel) -> None:
    model = Character if action.kind == "create_character" else NovelMemo
    kind = "person" if model is Character else "memo"
    guard = action.checkpoint
    resource = db.scalar(select(model).where(
        model.id == guard["resource_id"], model.novel_id == novel.id,
    ).with_for_update())
    if not resource or _stamp(resource.created_at) != guard["resource_created"] or (
        _stamp(resource.updated_at) != guard["resource_updated"]
    ) or db.scalar(select(ChapterReference.source_id).where(
        ChapterReference.kind == kind, ChapterReference.source_id == resource.id,
    )):
        raise HTTPException(409, "这条资料已变更或已被章节引用，不能直接撤销。")
    db.delete(resource)


def undo_action(db: Session, thread: StudioThread, action: StudioAction) -> None:
    kind, guard = action.kind, action.checkpoint
    novel = _check_book(db, thread, action)
    if kind in {"create_novel", "archive_novel", "unarchive_novel"}:
        # Keep the whole manuscript recoverable, including any subsequent edits.
        _file(db, novel, is_archived=kind != "archive_novel")
    elif kind == "update_novel":
        if "resource_id" in guard:
            _remove_resource(db, action, novel)
        for key in _NOVEL.intersection(action.payload):
            setattr(novel, key, action.before[key])
    elif kind in {"create_character", "create_memo"}:
        _remove_resource(db, action, novel)
    else:
        chapter = _check_chapter(db, action, novel, trash=kind == "delete_chapter")
        if kind == "create_chapter":
            _file(db, chapter, deleted_at=datetime.now(timezone.utc))
            if thread.chapter_id == chapter.id and _scope(thread) != guard.get("attached"):
                set_scope(db, thread, thread.novel_ids, None)
        elif kind == "delete_chapter":
            _file(db, chapter, deleted_at=None)
        else:
            save_version_before_change(db, chapter, "rollback", commit=False)
            for key, value in action.before.items():
                setattr(chapter, key, value)
    if "attached" in guard and _scope(thread) == guard["attached"]:
        _restore_scope(db, thread, guard["previous"])
    action.status = "undone"
