"""Account-scoped creative conversations and explicit manuscript approvals."""

import asyncio
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from threading import Event
from time import monotonic
from typing import Annotated, Callable, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import Engine, or_, select, update
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.deps import CurrentUser
from app.language import Language, get_effective_language
from app.llm.ndjson_stream import ndjson_line
from app.models import Chapter, StudioAction, StudioMessage, StudioPreference, StudioThread, User
from app.schemas.studio import (
    ActionApply, GenerationCancel, MessageCreate, MessageResponse, StudioPreferenceResponse,
    StudioPreferenceUpdate, ThreadCreate, ThreadResponse, ThreadScope, ThreadSummary, ThreadUpdate,
)
from app.services import studio_agent
from app.services.studio_actions import (
    apply_action, assistant_message, matches_applied, scope_identity, set_scope, undo_action,
)

router = APIRouter(prefix="/studio", tags=["studio"])
Database = Annotated[Session, Depends(get_db)]
# A crashed worker cannot leave a conversation permanently locked.
_LEASE = timedelta(minutes=20)
_IDLE = dict(running_id=None, started_at=None, pending_message=None, pending_request_id=None)
_NDJSON = "application/x-ndjson"
_UNAVAILABLE = "创作对话暂时不可用，请检查模型设置后重试。"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _thread(db: Session, user_id: int, thread_id: int, *, full: bool = False) -> StudioThread:
    query = select(StudioThread).filter_by(user_id=user_id, id=thread_id)
    if full:
        query = query.options(selectinload(StudioThread.messages).selectinload(StudioMessage.actions))
    result = db.scalar(query.execution_options(populate_existing=True))
    if result is None:
        raise HTTPException(404, "找不到这条创作对话。")
    return result


def _published(row: StudioThread) -> dict:
    # An expired lease is available for a new request, even after an abrupt restart.
    if row.started_at and row.started_at.replace(tzinfo=timezone.utc) < _now() - _LEASE:
        return {"pending_message": None, "pending_request_id": None}
    return {}


def _detail(db: Session, user_id: int, thread_id: int) -> ThreadResponse:
    row = _thread(db, user_id, thread_id, full=True)
    return ThreadResponse.model_validate(row).model_copy(update=_published(row))


def _claim(db: Session, user_id: int, thread_id: int, **fields: object) -> StudioThread:
    # The write also serializes action transitions on SQLite (no SELECT FOR UPDATE).
    result = db.execute(update(StudioThread).where(
        StudioThread.id == thread_id, StudioThread.user_id == user_id,
        or_(StudioThread.running_id.is_(None), StudioThread.started_at < _now() - _LEASE),
    ).values({**_IDLE, "updated_at": _now(), **fields}).execution_options(synchronize_session=False))
    row = _thread(db, user_id, thread_id)
    if result.rowcount != 1:
        raise HTTPException(409, "对话仍在生成中，请稍后再试。")
    return row


def _check_scope(thread: StudioThread, expected: ThreadScope | None, language: str) -> None:
    # Compare after claiming the row. Order matters because the first book is primary.
    if expected is not None and (
        thread.novel_ids != expected.novel_ids or thread.chapter_id != expected.chapter_id
    ):
        raise HTTPException(409, "The selected books or chapter changed. Refresh and try again."
                            if language == "en" else "对话所选作品或章节已变化，请刷新后重新发送。")


@router.get("/preferences")
def preferences(user: CurrentUser, db: Database) -> StudioPreferenceResponse:
    row = db.get(StudioPreference, user.id)
    return StudioPreferenceResponse(instructions=row.instructions if row else "")


@router.put("/preferences")
def update_preferences(
    body: StudioPreferenceUpdate, user: CurrentUser, db: Database,
) -> StudioPreferenceResponse:
    db.merge(StudioPreference(user_id=user.id, instructions=body.instructions))
    db.commit()
    return StudioPreferenceResponse(instructions=body.instructions)


@router.get("/threads")
def list_threads(user: CurrentUser, db: Database) -> list[ThreadSummary]:
    rows = db.scalars(select(StudioThread).filter_by(user_id=user.id).order_by(
        StudioThread.updated_at.desc(), StudioThread.id.desc(),
    ))
    return [ThreadSummary.model_validate(row).model_copy(update=_published(row)) for row in rows]


@router.post("/threads", response_model_exclude_unset=True)
def create_thread(body: ThreadCreate, user: CurrentUser, db: Database, language: Language) -> ThreadResponse:
    user_id = user.id
    title = body.title or ("New chat" if language == "en" else "新对话")
    thread = StudioThread(user_id=user_id, title=title)
    set_scope(db, thread, body.novel_ids, body.chapter_id)
    db.add(thread)
    db.flush()
    thread_id = thread.id
    db.commit()
    return _detail(db, user_id, thread_id)


@router.get("/threads/{thread_id}", response_model_exclude_unset=True)
def get_thread(thread_id: int, user: CurrentUser, db: Database) -> ThreadResponse:
    return _detail(db, user.id, thread_id)


@router.patch("/threads/{thread_id}", response_model_exclude_unset=True)
def update_thread(
    thread_id: int, body: ThreadUpdate, user: CurrentUser, db: Database, language: Language,
) -> ThreadResponse:
    user_id = user.id
    thread = _claim(db, user_id, thread_id)
    _check_scope(thread, body.expected_scope, language)
    if body.title is not None:
        thread.title = body.title
    if body.novel_ids is not None or "chapter_id" in body.model_fields_set:
        ids = thread.novel_ids if body.novel_ids is None else body.novel_ids
        chapter_id = body.chapter_id
        if "chapter_id" not in body.model_fields_set and ids[:1] == thread.novel_ids[:1]:
            chapter_id = thread.chapter_id
        set_scope(db, thread, ids, chapter_id)
    db.commit()
    return _detail(db, user_id, thread_id)


@router.delete("/threads/{thread_id}", status_code=204)
def delete_thread(thread_id: int, user: CurrentUser, db: Database) -> None:
    db.delete(_claim(db, user.id, thread_id))
    db.commit()


def _history(db: Session, thread_id: int) -> list[dict]:
    rows = list(db.scalars(select(StudioMessage).filter_by(thread_id=thread_id)
                           .order_by(StudioMessage.id.desc()).limit(20)
                           .options(selectinload(StudioMessage.actions))))
    return [MessageResponse.model_validate(row).model_dump(
        mode="json", exclude_unset=True, exclude={"actions": {"__all__": {"before"}}},
    ) for row in reversed(rows)]


def _cancellation_check(db: Session, thread_id: int, run_id: str) -> Callable[[], bool]:
    last = 0.0
    cancelled = False

    def should_cancel() -> bool:
        nonlocal last, cancelled
        if not cancelled and monotonic() - last > 0.4:
            last = monotonic()
            # The prompt is already frozen. Release this read transaction so
            # even a one-connection pool can serve a refresh or explicit stop.
            current = db.scalar(select(StudioThread.running_id).where(StudioThread.id == thread_id))
            db.rollback()
            cancelled = current != run_id
        return cancelled

    return should_cancel


def _release(db: Session, user_id: int, thread_id: int, run_id: str) -> bool:
    result = db.execute(update(StudioThread).filter_by(
        id=thread_id, user_id=user_id, running_id=run_id,
    ).values(**_IDLE, updated_at=_now()).execution_options(synchronize_session=False))
    return result.rowcount == 1


def _completed(db: Session, thread_id: int, request_id: str, text: str) -> bool:
    previous = db.scalar(select(StudioMessage.content).filter_by(thread_id=thread_id, request_id=request_id))
    if previous is not None and previous != text:
        raise HTTPException(409, "这条消息的请求编号已使用。")
    return previous is not None


def _send_message(
    thread_id: int, body: MessageCreate, user: User, db: Session, language: str,
    on_text: Callable[[str], None] | None = None,
) -> ThreadResponse:
    user_id = user.id
    request_id, run_id = str(body.request_id or uuid4()), str(uuid4())
    _thread(db, user_id, thread_id)
    if _completed(db, thread_id, request_id, body.message):
        return _detail(db, user_id, thread_id)
    started_at = _now()
    thread = _claim(db, user_id, thread_id, running_id=run_id, started_at=started_at,
                    pending_request_id=request_id, pending_message=body.message)
    if _completed(db, thread_id, request_id, body.message):
        db.rollback()
        return _detail(db, user_id, thread_id)
    _check_scope(thread, body.expected_scope, language)
    ids, chapter_id = thread.novel_ids, thread.chapter_id
    if scope_identity(db, user_id, ids, chapter_id) != thread.scope_identity:
        raise HTTPException(409, "当前资料已变化，请重新选择作品。")
    if body.selection or body.expected_revision:
        if not chapter_id:
            raise HTTPException(422, "请先选择原文章节。")
        chapter = db.get(Chapter, chapter_id)
        if body.expected_revision and chapter.revision != body.expected_revision:
            raise HTTPException(409, "章节已更新，请重新选择原文。")
    if thread.title in {"新对话", "New chat"}:
        thread.title = " ".join(body.message.split())[:36]
    db.commit()  # Release the write lock before any model or network call.
    try:
        output_language = get_effective_language(user.ai_language, language)
        reply = studio_agent.generate_reply(
            db, user, novel_ids=ids, chapter_id=chapter_id, message=body.message,
            history=_history(db, thread_id), instructions=preferences(user, db).instructions,
            language=output_language, selection=body.selection, selection_start=body.selection_start,
            should_cancel=_cancellation_check(db, thread_id, run_id), on_text=on_text,
        )
        if not _release(db, user_id, thread_id, run_id):
            raise HTTPException(409, "对话已停止。")
        thread = _thread(db, user_id, thread_id)
        answer = assistant_message(db, thread, reply, output_language)
        db.add_all([
            StudioMessage(thread_id=thread_id, role="user", content=body.message, created_at=started_at,
                          request_id=request_id),
            answer,
        ])
        db.commit()
    except Exception as exc:
        db.rollback()
        _release(db, user_id, thread_id, run_id)
        db.commit()
        if isinstance(exc, HTTPException):
            raise
        # Provider exceptions may include credentials or manuscript text.
        raise HTTPException(502, _UNAVAILABLE) from exc
    return _detail(db, user_id, thread_id)


async def _stream_message(
    engine: Engine, user_id: int, thread_id: int, body: MessageCreate, language: str,
) -> AsyncIterator[bytes]:
    loop = asyncio.get_running_loop()
    frames: asyncio.Queue[dict] = asyncio.Queue()
    disconnected = Event()

    def publish(frame: dict) -> None:
        if not disconnected.is_set() and not loop.is_closed():
            loop.call_soon_threadsafe(frames.put_nowait, frame)

    def generate() -> None:
        try:
            with Session(engine, autoflush=False) as db:
                user = db.get(User, user_id)
                if user is None:
                    raise HTTPException(401, "用户不存在。")
                result = _send_message(thread_id, body, user, db, language, lambda text: publish({"t": text}))
            if not disconnected.is_set():
                publish({"thread": result.model_dump(mode="json", exclude_unset=True)})
        except HTTPException as exc:
            message = exc.detail if isinstance(exc.detail, str) else _UNAVAILABLE
            publish({"error": message, "status": exc.status_code})
        except Exception:
            publish({"error": _UNAVAILABLE, "status": 502})

    # The worker owns its session. Dropping the HTTP consumer must not cancel
    # generation: a refreshed tab can follow the persisted request via GET.
    loop.run_in_executor(None, generate)
    try:
        while True:
            frame = await frames.get()
            yield ndjson_line(frame)
            if "t" not in frame:
                return
    finally:
        disconnected.set()


@router.post("/threads/{thread_id}/messages", response_model=ThreadResponse, response_model_exclude_unset=True)
def send_message(
    thread_id: int, body: MessageCreate, user: CurrentUser, db: Database, language: Language,
    accept: Annotated[str, Header()] = "",
) -> ThreadResponse | StreamingResponse:
    if _NDJSON not in accept.lower():
        return _send_message(thread_id, body, user, db, language)
    user_id = user.id
    _thread(db, user_id, thread_id)
    engine = db.get_bind().engine
    db.rollback()  # Do not hold the authentication connection open while streaming.
    return StreamingResponse(
        _stream_message(engine, user_id, thread_id, body, language),
        media_type=_NDJSON, headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.post("/threads/{thread_id}/cancel", response_model_exclude_unset=True)
def cancel(thread_id: int, body: GenerationCancel, user: CurrentUser, db: Database) -> ThreadResponse:
    user_id = user.id
    row = _thread(db, user_id, thread_id)
    if row.running_id and (not body.request_id or str(body.request_id) == row.pending_request_id):
        _release(db, user_id, thread_id, row.running_id)
        db.commit()
    return _detail(db, user_id, thread_id)


@router.post("/threads/{thread_id}/actions/{action_id}/{operation}", response_model_exclude_unset=True)
def decide(
    thread_id: int, action_id: int, operation: Literal["apply", "undo", "dismiss"],
    user: CurrentUser, db: Database, language: Language, body: ActionApply | None = None,
) -> ThreadResponse:
    user_id = user.id
    thread = _claim(db, user_id, thread_id)
    action = db.scalar(select(StudioAction).join(StudioMessage).where(
        StudioMessage.thread_id == thread_id, StudioAction.id == action_id,
    ).with_for_update())
    if action is None:
        raise HTTPException(404, "找不到这条建议。")
    expected = "applied" if operation == "undo" else "pending"
    target = {"apply": "applied", "undo": "undone", "dismiss": "dismissed"}[operation]
    if action.status == target:
        if operation == "apply" and body and body.payload and not matches_applied(action, body.payload):
            raise HTTPException(409, "Another draft was applied. Copy your edits before refreshing."
                                if language == "en" else "已采纳其他版本，请先复制当前修改再刷新。")
        db.rollback()
        return _detail(db, user_id, thread_id)
    if action.status != expected:
        raise HTTPException(409, "这条建议已处理。")
    if operation == "apply":
        if thread.novel_ids and action.novel_id and action.novel_id not in thread.novel_ids:
            raise HTTPException(409, "请切回这条建议所属的作品。")
        apply_action(db, thread, action, body.payload if body else None)
    elif operation == "undo":
        undo_action(db, thread, action)
    else:
        action.status = "dismissed"
    db.commit()
    return _detail(db, user_id, thread_id)
