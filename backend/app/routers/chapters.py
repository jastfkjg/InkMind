import json
import re
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.language import Language
from app.llm.llm_errors import LLMRequestError
from app.prompts import get_prompt
from app.llm.metered_llm import llm_usage_session
from app.llm.ndjson_stream import filter_think_chunks, ndjson_line
from app.llm.sse_stream import SseEvent, SseStreamBuilder, convert_ndjson_chunk_to_sse, sse_agent_step
from app.llm.providers import has_generation_configuration, normalize_provider_name, resolve_llm_for_user
from app.models import Chapter, ChapterVersion, ChapterAnnotation, ChapterReference, Character, NovelMemo, Novel
from app.observability.otel_ai import ai_span
from app.routers.novels import _get_owned_novel
from app.schemas.generation_context import GenerationContextIn, GenerationContextResponse
from app.services.generation_context import (
    batch_continuation, editing_context, generation_context_preview, generation_memory, selected_context,
)
from app.schemas.chapter import (
    AnnotationAnchor, AnnotationCreate, AnnotationOut, AnnotationState, ChapterEntry, ChapterPlacement, PassageHit, PassageResults, ReferencePin, ReferenceState,
    ChapterBatchGenerateIn,
    ChapterConfirmIn,
    ChapterCreate,
    DeletedChapterOut,
    ChapterEvaluateIn,
    ChapterGenerateIn,
    ChapterOut,
    ChapterPreviewOut,
    ChapterReviseIn,
    ChapterRollbackIn,
    ChapterSelectionAiIn,
    ChapterSuggestTitleIn,
    ChapterUpdate,
    ChapterVersionDiffOut,
    ChapterVersionOut,
)
from app.services.chapter_eval import parse_evaluation_json, proofreading_references, stream_evaluate_tokens
from app.services.chapter_gen import (
    build_generation_prompt,
    parse_chapter_generation_json,
    plan_batch_chapters,
    run_direct_chapter_generation,
    run_flexible_chapter_generation,
    run_react_chapter_generation,
)
from app.services.chapter_llm import (
    ensure_unique_chapter_title,
    finalize_suggested_title,
    list_existing_chapter_titles,
    messages_append_chapter_body,
    messages_revise_chapter_body,
    messages_selection_ai,
    messages_suggest_chapter_title,
)
from app.services.chapter_version import (
    compare_versions,
    compare_version_with_current,
    create_chapter_version,
    get_chapter_version,
    get_chapter_versions,
    rollback_to_version,
    save_version_before_change,
)

from app.services.chapter_trash import move_to_trash

router = APIRouter(prefix="/novels/{novel_id}/chapters", tags=["chapters"])

_PROGRESS_PREFIX = "__PROGRESS__:"


def _try_parse_progress(chunk: str) -> dict[str, Any] | None:
    """尝试解析进度事件。
    
    格式: __PROGRESS__:{"type": "thinking", "message": "...", ...}
    
    返回:
        - 解析后的进度字典，如果是进度事件
        - None 如果不是进度事件
    """
    if not chunk.startswith(_PROGRESS_PREFIX):
        return None
    
    json_str = chunk[len(_PROGRESS_PREFIX):].strip()
    try:
        return json.loads(json_str)
    except json.JSONDecodeError:
        return None


def _process_chunk_for_output(item: str, body_parts: list[str]) -> bytes | None:
    """处理一个 chunk，返回应该输出的 NDJSON 行。
    
    如果是进度事件，返回 {"progress": ...} 格式。
    如果是正文内容，返回 {"t": ...} 格式。
    返回 None 如果不应该输出（如空字符串）。
    """
    if not item:
        return None
    
    progress = _try_parse_progress(item)
    if progress is not None:
        return ndjson_line({"progress": progress})
    
    body_parts.append(item)
    return ndjson_line({"t": item})


def _llm_http_exc(e: LLMRequestError) -> HTTPException:
    status_map = {
        400: status.HTTP_400_BAD_REQUEST,
        401: status.HTTP_502_BAD_GATEWAY,
        403: status.HTTP_502_BAD_GATEWAY,
        404: status.HTTP_502_BAD_GATEWAY,
        408: status.HTTP_504_GATEWAY_TIMEOUT,
        429: status.HTTP_503_SERVICE_UNAVAILABLE,
        500: status.HTTP_502_BAD_GATEWAY,
        502: status.HTTP_502_BAD_GATEWAY,
        503: status.HTTP_503_SERVICE_UNAVAILABLE,
    }
    http_status = status_map.get(e.upstream_status or 0, status.HTTP_502_BAD_GATEWAY)
    return HTTPException(status_code=http_status, detail=f"模型接口错误: {e.message}")


_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@router.post("/{chapter_id}/generation-context", response_model=GenerationContextResponse)
def preview_generation_context(
    novel_id: int,
    chapter_id: int,
    body: GenerationContextIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
) -> GenerationContextResponse:
    chapter = get_chapter(novel_id, chapter_id, user, db)
    return generation_context_preview(
        db, chapter.novel, chapter, body,
        word_count=body.word_count or user.default_chapter_word_count, language=language,
    )


@router.post("/generate")
def generate_chapter(
    novel_id: int,
    body: ChapterGenerateIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )

    target: Chapter | None = None
    if body.chapter_id is not None:
        target = db.get(Chapter, body.chapter_id)
        if target is None or target.novel_id != novel_id or target.deleted_at is not None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    req_title = (body.title or "").strip()
    fixed_title = req_title if body.lock_title and req_title else None
    word_count = body.word_count or user.default_chapter_word_count
    provider_name = normalize_provider_name(None, user)

    context = selected_context(db, novel, target, body.context_keys, language=language)
    agent_mode = "direct" if context is not None else getattr(user, "agent_mode", "flexible")
    max_iterations = getattr(user, "max_llm_iterations", 10)
    enable_auto_audit = getattr(user, "enable_auto_audit", True)
    preview_before_save = body.preview if body.preview is not None else getattr(user, "preview_before_save", True)
    auto_audit_min_score = getattr(user, "auto_audit_min_score", 60)

    save_to_db = not preview_before_save

    def gen():
        with llm_usage_session(db, user.id, provider_name, "AI生成") as accumulator:
            try:
                llm = resolve_llm_for_user(user, None, db=db, action="AI生成", accumulator=accumulator)
            except ValueError as e:
                yield ndjson_line({"error": str(e)})
                return
            
            if target is not None and target.content and save_to_db:
                save_version_before_change(db, target, "ai_generate")

            try:
                title_out = ""
                body_text = ""
                ch: Chapter | None = None

                if agent_mode == "direct":
                    yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_generating", language)}})
                    with ai_span("chapter.generate.direct", novel_id=novel_id):
                        result = run_direct_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            save_to_db=save_to_db, language=language, context=context,
                        )
                    ch = None
                    body_parts: list[str] = []
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out, body_text = ch.title, ch.content
                        else:
                            output = _process_chunk_for_output(item, body_parts)
                            if output:
                                yield output

                elif agent_mode == "react":
                    yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_generating", language)}})
                    with ai_span("chapter.generate.react_agent", novel_id=novel_id):
                        result = run_react_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            max_iterations=max_iterations, language=language, save_to_db=save_to_db
                        )
                    ch = None
                    body_parts: list[str] = []
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out = ch.title
                            body_text = ch.content
                        else:
                            output = _process_chunk_for_output(item, body_parts)
                            if output:
                                yield output
                    if not body_text and body_parts:
                        from app.services.chapter_gen import _sanitize_generated_body
                        body_text = _sanitize_generated_body("".join(body_parts))

                else:
                    yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_generating", language)}})
                    with ai_span("chapter.generate.flexible_agent", novel_id=novel_id):
                        result = run_flexible_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            max_iterations=max_iterations, language=language, save_to_db=save_to_db
                        )
                    ch = None
                    body_parts: list[str] = []
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out = ch.title
                            body_text = ch.content
                        else:
                            output = _process_chunk_for_output(item, body_parts)
                            if output:
                                yield output
                    if not body_text and body_parts:
                        from app.services.chapter_gen import _sanitize_generated_body
                        body_text = _sanitize_generated_body("".join(body_parts))

                evaluate_result = None
                needs_revision = False

                if enable_auto_audit and body_text.strip():
                    yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_auditing", language)}})
                    try:
                        eval_buf: list[str] = []
                        with ai_span("chapter.auto_evaluate", novel_id=novel_id):
                            for part in filter_think_chunks(stream_evaluate_tokens(
                                llm,
                                novel,
                                title=title_out or "",
                                summary=body.summary.strip(),
                                content=body_text,
                                language=language,
                            )):
                                eval_buf.append(part)
                                yield ndjson_line({"activity": True})
                        eval_raw = "".join(eval_buf)
                        evaluate_result = parse_evaluation_json(eval_raw, body_text)
                        yield ndjson_line({"evaluate": evaluate_result.model_dump(mode="json")})

                        if evaluate_result.de_ai_score < auto_audit_min_score:
                            needs_revision = True
                            yield ndjson_line({"progress": {"type": "info", "message": get_prompt("stream_score_warning", language, score=evaluate_result.de_ai_score, threshold=auto_audit_min_score)}})
                    except Exception as e:
                        yield ndjson_line({"progress": {"type": "info", "message": get_prompt("stream_audit_failed", language, error=str(e))}})

                if preview_before_save:
                    preview_out = ChapterPreviewOut(
                        title=title_out,
                        content=body_text,
                        summary=body.summary.strip(),
                        evaluate_result=evaluate_result,
                        needs_revision=needs_revision,
                    )
                    yield ndjson_line({"preview": preview_out.model_dump(mode="json")})
                elif ch is not None:
                    yield ndjson_line({"chapter": ChapterOut.model_validate(ch).model_dump(mode="json")})

            except LLMRequestError as e:
                yield ndjson_line({"error": e.message})
            except Exception as e:
                db.rollback()
                yield ndjson_line({"error": str(e) or "生成失败"})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


@router.post("/generate-sse")
def generate_chapter_sse(
    novel_id: int,
    body: ChapterGenerateIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    """SSE 流式章节生成。

    与 /generate 类似，但使用 SSE 协议，支持：
    - agent_step 事件展示工具调用过程
    - delta 事件逐 token 更新
    - status 事件追踪状态变更
    - question 事件支持 AskUserQuestion
    """
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )

    target: Chapter | None = None
    if body.chapter_id is not None:
        target = db.get(Chapter, body.chapter_id)
        if target is None or target.novel_id != novel_id or target.deleted_at is not None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    req_title = (body.title or "").strip()
    fixed_title = req_title if body.lock_title and req_title else None
    word_count = body.word_count or user.default_chapter_word_count
    provider_name = normalize_provider_name(None, user)

    context = selected_context(db, novel, target, body.context_keys, language=language)
    agent_mode = "direct" if context is not None else getattr(user, "agent_mode", "flexible")
    max_iterations = getattr(user, "max_llm_iterations", 10)
    enable_auto_audit = getattr(user, "enable_auto_audit", True)
    preview_before_save = body.preview if body.preview is not None else getattr(user, "preview_before_save", True)
    auto_audit_min_score = getattr(user, "auto_audit_min_score", 60)

    save_to_db = not preview_before_save

    def gen():
        builder = SseStreamBuilder()
        with llm_usage_session(db, user.id, provider_name, "AI生成") as accumulator:
            try:
                llm = resolve_llm_for_user(user, None, db=db, action="AI生成", accumulator=accumulator)
            except ValueError as e:
                yield builder.build_error(str(e)).encode()
                return

            if target is not None and target.content and save_to_db:
                save_version_before_change(db, target, "ai_generate")

            try:
                yield builder.build_status("running").encode()

                title_out = ""
                body_text = ""
                ch: Chapter | None = None

                if agent_mode == "direct":
                    yield sse_agent_step(step_type="generating", tool_name="direct_generation").encode()
                    with ai_span("chapter.generate.direct", novel_id=novel_id):
                        result = run_direct_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            save_to_db=save_to_db, language=language, context=context,
                        )
                    ch = None
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out, body_text = ch.title, ch.content
                        else:
                            progress = _try_parse_progress(item)
                            if progress:
                                yield sse_agent_step(step_type="phase", phase_id=progress["type"],
                                                     phase_status="running", phase_title=progress["message"]).encode()
                            else:
                                yield builder.build_text_delta(item).encode()

                elif agent_mode == "react":
                    yield sse_agent_step(step_type="generating", tool_name="react_agent").encode()
                    with ai_span("chapter.generate.react_agent", novel_id=novel_id):
                        result = run_react_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            max_iterations=max_iterations, language=language, save_to_db=save_to_db
                        )
                    ch = None
                    body_parts: list[str] = []
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out = ch.title
                            body_text = ch.content
                        else:
                            progress = _try_parse_progress(item)
                            if progress is not None:
                                yield sse_agent_step(step_type="phase", phase_id=progress["type"],
                                                     phase_status="running", phase_title=progress["message"]).encode()
                            else:
                                for event in convert_ndjson_chunk_to_sse(item, builder):
                                    yield event.encode()
                                body_parts.append(item)
                    if not body_text and body_parts:
                        from app.services.chapter_gen import _sanitize_generated_body
                        body_text = _sanitize_generated_body("".join(body_parts))

                else:
                    yield sse_agent_step(step_type="generating", tool_name="flexible_agent").encode()
                    with ai_span("chapter.generate.flexible_agent", novel_id=novel_id):
                        result = run_flexible_chapter_generation(
                            db, novel, body.summary.strip(), target,
                            llm, fixed_title=fixed_title, word_count=word_count,
                            max_iterations=max_iterations, language=language, save_to_db=save_to_db
                        )
                    ch = None
                    body_parts: list[str] = []
                    for item in result:
                        if isinstance(item, Chapter):
                            ch = item
                            title_out = ch.title
                            body_text = ch.content
                        else:
                            progress = _try_parse_progress(item)
                            if progress is not None:
                                yield sse_agent_step(step_type="phase", phase_id=progress["type"],
                                                     phase_status="running", phase_title=progress["message"]).encode()
                            else:
                                for event in convert_ndjson_chunk_to_sse(item, builder):
                                    yield event.encode()
                                body_parts.append(item)
                    if not body_text and body_parts:
                        from app.services.chapter_gen import _sanitize_generated_body
                        body_text = _sanitize_generated_body("".join(body_parts))

                evaluate_result = None
                needs_revision = False

                if enable_auto_audit and body_text.strip():
                    yield sse_agent_step(step_type="evaluating", tool_name="auto_audit").encode()
                    try:
                        eval_buf: list[str] = []
                        with ai_span("chapter.auto_evaluate", novel_id=novel_id):
                            for part in filter_think_chunks(stream_evaluate_tokens(
                                llm,
                                novel,
                                title=title_out or "",
                                summary=body.summary.strip(),
                                content=body_text,
                                language=language,
                            )):
                                eval_buf.append(part)
                        eval_raw = "".join(eval_buf)
                        evaluate_result = parse_evaluation_json(eval_raw, body_text)

                        if evaluate_result.de_ai_score < auto_audit_min_score:
                            needs_revision = True

                    except Exception:
                        pass

                yield builder.build_status("completed").encode()

                result_data: dict[str, Any] = {"done": True}
                if preview_before_save:
                    result_data["preview"] = ChapterPreviewOut(
                        title=title_out,
                        content=body_text,
                        summary=body.summary.strip(),
                        evaluate_result=evaluate_result,
                        needs_revision=needs_revision,
                    ).model_dump(mode="json")
                elif ch is not None:
                    result_data["chapter"] = ChapterOut.model_validate(ch).model_dump(mode="json")
                if evaluate_result:
                    result_data["evaluate"] = evaluate_result.model_dump(mode="json")

                yield SseEvent(event_type="done", data=result_data).encode()

            except LLMRequestError as e:
                yield builder.build_error(e.message).encode()
            except Exception as e:
                db.rollback()
                yield builder.build_error(str(e) or "生成失败").encode()

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={**_STREAM_HEADERS, "Connection": "keep-alive"},
    )


def _check_revision(db: Session, chapter: Chapter, expected: str | None) -> None:
    if expected is None:
        return
    # Compare and acquire a write lock in the same transaction as the version and save.
    if chapter.revision == expected:
        locked = db.execute(update(Chapter).where(
            Chapter.id == chapter.id, Chapter.deleted_at.is_(None), Chapter.title == chapter.title,
            Chapter.content == chapter.content, Chapter.summary == chapter.summary,
        ).values(updated_at=Chapter.updated_at))
        if locked.rowcount == 1:
            return
    db.rollback()
    db.refresh(chapter)
    if chapter.deleted_at is not None:
        raise HTTPException(404, "章节不存在")
    raise HTTPException(409, detail={"code": "chapter_changed", "chapter": ChapterOut.model_validate(chapter).model_dump(mode="json")})


@router.post("/confirm-generation", response_model=ChapterOut)
def confirm_generation(
    novel_id: int,
    body: ChapterConfirmIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
):
    """确认保存预览的生成内容。"""
    novel = _get_owned_novel(db, user.id, novel_id)

    target: Chapter | None = None
    if body.chapter_id is not None:
        target = db.get(Chapter, body.chapter_id)
        if target is None or target.novel_id != novel_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    if target is None:
        max_order = db.scalar(
            select(func.max(Chapter.sort_order)).where(Chapter.novel_id == novel.id)
        )
        next_order = (max_order or 0) + 1
        ch = Chapter(
            novel_id=novel.id,
            title=body.title,
            summary=body.summary.strip(),
            content=body.content,
            sort_order=next_order,
        )
        db.add(ch)
    else:
        _check_revision(db, target, body.expected_revision)
        if target.content:
            save_version_before_change(db, target, "ai_generate", commit=False)
        target.title = body.title
        target.summary = body.summary.strip()
        target.content = body.content
        db.add(target)
        ch = target

    db.commit()
    db.refresh(ch)
    return ch


@router.post("/generate-batch")
def generate_chapter_batch(
    novel_id: int,
    body: ChapterBatchGenerateIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )

    anchor: Chapter | None = None
    ordered = (
        db.query(Chapter)
        .filter(Chapter.novel_id == novel_id)
        .order_by(Chapter.sort_order, Chapter.id)
        .all()
    )
    if body.after_chapter_id is not None:
        anchor = next((c for c in ordered if c.id == body.after_chapter_id), None)
        if anchor is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
        latest = ordered[-1] if ordered else None
        if latest is not None and anchor.id != latest.id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="批量生成仅支持从最新章节开始")

    start_from_current = anchor is not None and not (anchor.content or "").strip()
    plan_anchor = None if start_from_current else anchor

    def resolve_context() -> str | None:
        return selected_context(
            db, novel, anchor, body.context_keys, include_anchor=plan_anchor is not None, language=language,
        )

    plan_context = resolve_context()
    start_memory = generation_memory(db, novel, anchor, include_anchor=plan_anchor is not None)
    word_count = body.word_count or user.default_chapter_word_count
    provider_name = normalize_provider_name(None, user)

    def gen():
        with llm_usage_session(db, user.id, provider_name, "AI批量生成") as accumulator:
            try:
                llm = resolve_llm_for_user(user, None, db=db, action="AI批量生成", accumulator=accumulator)
            except ValueError as e:
                yield ndjson_line({"error": str(e)})
                return

            generated: list[Chapter] = []
            try:
                yield ndjson_line({"t": get_prompt("stream_planning_chapters", language, count=body.chapter_count)})
                with ai_span("chapter.generate_batch.plan", novel_id=novel_id):
                    plan = plan_batch_chapters(
                        db,
                        novel,
                        llm,
                        total_summary=body.total_summary.strip(),
                        chapter_count=body.chapter_count,
                        after_chapter=plan_anchor,
                        memory=start_memory,
                        context=plan_context,
                        language=language,
                    )

                insert_order = (anchor.sort_order + (0 if start_from_current else 1)) if anchor is not None else (
                    (ordered[-1].sort_order + 1) if ordered else 0
                )
                shift_count = body.chapter_count - 1 if start_from_current else body.chapter_count
                if shift_count > 0 and anchor is not None:
                    for later in ordered:
                        if later.id == anchor.id:
                            continue
                        if later.sort_order >= insert_order + (1 if start_from_current else 0):
                            later.sort_order += shift_count
                            db.add(later)
                    db.commit()

                previous_title, previous_text = "", ""
                for idx, item in enumerate(plan, start=1):
                    yield ndjson_line({"t": get_prompt("stream_generating_chapter", language, current=idx, total=body.chapter_count, title=item['title'])})
                    target_chapter = anchor if start_from_current and idx == 1 else None
                    sort_order = None if target_chapter is not None else insert_order + idx - (1 if start_from_current else 0)
                    context = resolve_context()
                    generate = run_flexible_chapter_generation if context is None else run_direct_chapter_generation
                    if context is not None:
                        context = batch_continuation(context, previous_title, previous_text, language)
                    result = generate(
                        db,
                        novel,
                        item["summary"],
                        target_chapter,
                        llm,
                        fixed_title=item["title"],
                        new_sort_order=sort_order,
                        word_count=word_count,
                        language=language,
                        memory=start_memory if idx == 1 else None,
                        **({"context": context} if context is not None else {}),
                    )
                    created: Chapter | None = None
                    for piece in result:
                        if isinstance(piece, Chapter):
                            created = piece
                    if created is not None:
                        generated.append(created)
                        previous_title, previous_text = created.title, created.content
                        yield ndjson_line({"t": get_prompt("stream_chapter_done", language, current=idx, total=body.chapter_count, title=created.title)})

                yield ndjson_line(
                    {"chapters": [ChapterOut.model_validate(ch).model_dump(mode="json") for ch in generated]}
                )
            except ValueError as e:
                yield ndjson_line({"error": str(e)})
            except LLMRequestError as e:
                yield ndjson_line({"error": e.message})
            except Exception as e:
                yield ndjson_line({"error": str(e) or "批量生成失败"})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


@router.post("/{chapter_id}/suggest-title")
def suggest_title_for_chapter(
    novel_id: int,
    chapter_id: int,
    body: ChapterSuggestTitleIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    existing_titles = list_existing_chapter_titles(db, novel_id, exclude_chapter_id=chapter_id)
    system, user_msg = messages_suggest_chapter_title(
        novel,
        ch,
        body.hint or "",
        existing_titles=existing_titles,
        language=language,
    )

    def gen():
        try:
            llm = resolve_llm_for_user(user, None, db=db, action="AI标题")
        except ValueError as e:
            yield ndjson_line({"error": str(e)})
            return
        buf: list[str] = []
        try:
            with ai_span("chapter.suggest_title.stream_complete", novel_id=novel_id, chapter_id=chapter_id):
                for part in filter_think_chunks(llm.stream_complete(system, user_msg)):
                    buf.append(part)
                    yield ndjson_line({"t": part})
        except LLMRequestError as e:
            yield ndjson_line({"error": e.message})
            return
        except Exception as e:
            yield ndjson_line({"error": str(e) or "请求失败"})
            return
        raw = "".join(buf).strip()
        title = ensure_unique_chapter_title(finalize_suggested_title(raw), existing_titles)
        yield ndjson_line({"title": title})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


@router.post("/{chapter_id}/ai-evaluate")
def ai_evaluate_chapter(
    novel_id: int,
    chapter_id: int,
    body: ChapterEvaluateIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    """根据当前章节（可选用编辑器未保存内容）给出弱点与去 AI 化分数。"""
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db, body.llm_provider):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    title_eff = ch.title if body.title is None else body.title
    summary_eff = ch.summary if body.summary is None else body.summary
    content_eff = ch.content if body.content is None else body.content
    if not (content_eff or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="正文为空，无法评估；请先撰写正文或保存后再试",
        )

    try:
        llm = resolve_llm_for_user(user, body.llm_provider, db=db, action="AI评估")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e

    references = proofreading_references(db, ch, content_eff or "")

    def gen():
        buf: list[str] = []
        reported = 0
        yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_auditing", language)}})
        try:
            with ai_span("chapter.ai_evaluate.stream", novel_id=novel_id, chapter_id=chapter_id):
                for part in filter_think_chunks(stream_evaluate_tokens(
                    llm,
                    novel,
                    title=title_eff or "",
                    summary=summary_eff or "",
                    content=content_eff or "",
                    language=language, references=references,
                )):
                    buf.append(part)
                    from app.services.chapter_eval import partial_evaluation_issues
                    issues = partial_evaluation_issues("".join(buf))
                    for issue in issues[reported:]:
                        yield ndjson_line({"t": f"{issue['aspect']}\n{issue['detail']}\n\n"})
                    reported = len(issues)
                    yield ndjson_line({"activity": True})
            raw = "".join(buf)
            with ai_span("chapter.ai_evaluate.parse", novel_id=novel_id, chapter_id=chapter_id):
                out = parse_evaluation_json(raw, content_eff or "", references)
            yield ndjson_line({"evaluate": out.model_dump(mode="json")})
        except ValueError as e:
            yield ndjson_line({"error": str(e)})
        except LLMRequestError as e:
            yield ndjson_line({"error": e.message})
        except Exception as e:
            yield ndjson_line({"error": str(e) or "评估失败"})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


def _verify_unique_selection(chapter_content: str, selected_text: str) -> None:
    if selected_text not in chapter_content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="选区与当前正文不一致，请重试或重新选中",
        )
    if chapter_content.count(selected_text) > 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="选中片段在正文中出现多次，请扩大选区或改选唯一片段",
        )


@router.post("/{chapter_id}/selection-ai")
def selection_ai(
    novel_id: int,
    chapter_id: int,
    body: ChapterSelectionAiIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    """正文选区：改写、扩写、润色或续写（NDJSON 流 + 最终 text）。"""
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db, body.llm_provider):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    if not (body.chapter_content or "").strip():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="章节正文为空")
    _verify_unique_selection(body.chapter_content, body.selected_text)
    context = editing_context(db, novel, ch, body.context_keys, body.selected_text, language)

    change_type_map = {
        "rewrite": "selection_rewrite",
        "expand": "selection_expand",
        "polish": "selection_polish",
        "append": "selection_append",
    }
    change_type = change_type_map[body.mode]

    def gen():
        try:
            action_map = {
                "rewrite": "AI改写",
                "expand": "AI扩写",
                "polish": "AI润色",
                "append": "AI续写",
            }
            llm = resolve_llm_for_user(user, body.llm_provider, db=db, action=action_map[body.mode])
        except ValueError as e:
            yield ndjson_line({"error": str(e)})
            return
        
        if ch.content:
            save_version_before_change(db, ch, change_type)
        
        sys_m, usr_m = messages_selection_ai(
            novel,
            ch,
            chapter_content_full=body.chapter_content,
            selected_text=body.selected_text, context=context,
            mode=body.mode,
            language=language,
        )
        buf: list[str] = []
        try:
            with ai_span(
                "chapter.selection_ai.stream",
                novel_id=novel_id,
                chapter_id=chapter_id,
                mode=body.mode,
            ):
                for part in filter_think_chunks(llm.stream_complete(sys_m, usr_m)):
                    buf.append(part)
                    yield ndjson_line({"t": part})
            raw = "".join(buf).strip()
            yield ndjson_line({"text": raw})
        except LLMRequestError as e:
            yield ndjson_line({"error": e.message})
        except Exception as e:
            yield ndjson_line({"error": str(e) or "请求失败"})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


@router.post("/{chapter_id}/revise")
def revise_chapter(
    novel_id: int,
    chapter_id: int,
    body: ChapterReviseIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    language: Language,
):
    novel = _get_owned_novel(db, user.id, novel_id)
    if not has_generation_configuration(user, db, body.llm_provider):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="请在 AI 设置中配置并选择可用的正文生成模型",
        )
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    mode = body.mode or "rewrite"
    if mode == "rewrite" and not (ch.content or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="整体修改需要已有正文；正文为空请使用「增加」模式或先生成正文",
        )

    context = editing_context(db, novel, ch, body.context_keys, body.instruction, language)
    mode_eff = mode
    change_type = "ai_append" if mode_eff == "append" else "ai_rewrite"

    def gen():
        try:
            llm = resolve_llm_for_user(user, body.llm_provider, db=db, action=("AI续写" if mode_eff == "append" else "AI改写"))
        except ValueError as e:
            yield ndjson_line({"error": str(e)})
            return
        
        if not body.preview:
            save_version_before_change(db, ch, change_type)
        
        yield ndjson_line({"progress": {"type": "generating", "message": get_prompt("agent_progress_" + mode_eff, language)}})
        try:
            if mode_eff == "append":
                sys_a, usr_a = messages_append_chapter_body(novel, ch, body.instruction, language=language, context=context)
                buf: list[str] = []
                with ai_span("chapter.revise.append_stream_complete", novel_id=novel_id, chapter_id=chapter_id):
                    for part in filter_think_chunks(llm.stream_complete(sys_a, usr_a)):
                        buf.append(part)
                        yield ndjson_line({"t": part})
                addition = "".join(buf).strip()
                existing = (ch.content or "").strip()
                new_content = addition if not existing else existing.rstrip() + "\n\n" + addition
            else:
                sys_r, usr_r = messages_revise_chapter_body(novel, ch, body.instruction, language=language, context=context)
                buf2: list[str] = []
                with ai_span("chapter.revise.rewrite_stream_complete", novel_id=novel_id, chapter_id=chapter_id):
                    for part in filter_think_chunks(llm.stream_complete(sys_r, usr_r)):
                        buf2.append(part)
                        yield ndjson_line({"t": part})
                new_content = "".join(buf2).strip()

            if not new_content.strip():
                raise ValueError("模型未返回正文，请重试")
            if body.preview:
                yield ndjson_line({"preview": ChapterPreviewOut(
                    title=ch.title, summary=ch.summary, content=new_content,
                    needs_revision=False,
                ).model_dump(mode="json")})
                return
            ch.content = new_content
            db.add(ch)
            db.commit()
            db.refresh(ch)
            yield ndjson_line({"chapter": ChapterOut.model_validate(ch).model_dump(mode="json")})
        except LLMRequestError as e:
            db.rollback()
            yield ndjson_line({"error": e.message})
        except Exception as e:
            db.rollback()
            yield ndjson_line({"error": str(e) or "修改失败"})

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers=_STREAM_HEADERS,
    )


@router.get("", response_model=list[ChapterOut])
def list_chapters(
    novel_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> list[Chapter]:
    _get_owned_novel(db, user.id, novel_id)
    return (
        db.query(Chapter)
        .filter(Chapter.novel_id == novel_id)
        .order_by(Chapter.sort_order, Chapter.id)
        .all()
    )


@router.post("", response_model=ChapterOut, status_code=status.HTTP_201_CREATED)
def create_chapter(
    novel_id: int,
    body: ChapterCreate,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> Chapter:
    _get_owned_novel(db, user.id, novel_id)
    ch = Chapter(
        novel_id=novel_id,
        title=body.title,
        summary=body.summary,
        content=body.content,
        sort_order=body.sort_order,
    )
    db.add(ch)
    db.commit()
    db.refresh(ch)
    return ch


@router.get("/search", response_model=PassageResults)
def search_passages(
    novel_id: int, user: CurrentUser, db: Annotated[Session, Depends(get_db)],
    q: Annotated[str, Query(min_length=1, max_length=256)], offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 40, exclude: int | None = None,
) -> PassageResults:
    _get_owned_novel(db, user.id, novel_id)
    term = q.strip()
    if not term:
        return PassageResults(hits=[], more=False)
    pattern = re.compile(re.escape(term), re.IGNORECASE)
    rows = db.query(Chapter.id, Chapter.content).filter(Chapter.novel_id == novel_id)
    if exclude is not None:
        rows = rows.filter(Chapter.id != exclude)
    # SQLite's REGEXP uses Python re, including literal Unicode case matching.
    rows = rows.filter(Chapter.content.regexp_match("(?i)" + re.escape(term)))
    hits: list[PassageHit] = []
    skipped = 0
    for chapter_id, body in rows.order_by(Chapter.sort_order, Chapter.id).yield_per(16):
        for occurrence, match in enumerate(pattern.finditer(body)):
            if skipped < offset:
                skipped += 1
                continue
            if len(hits) == limit:
                return PassageResults(hits=hits, more=True)
            start, end = match.span()
            hits.append(PassageHit(chapter_id=chapter_id, occurrence=occurrence,
                                   before=body[max(0, start - 32):start], match=match.group(),
                                   after=body[end:end + 55]))
    return PassageResults(hits=hits, more=False)


@router.get("/directory", response_model=list[ChapterEntry])
def chapter_directory(novel_id: int, user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> list:
    _get_owned_novel(db, user.id, novel_id)
    return db.query(Chapter.id, Chapter.title, Chapter.sort_order, Chapter.volume, Chapter.needs_revision).filter(
        Chapter.novel_id == novel_id).order_by(Chapter.sort_order, Chapter.id).all()


@router.put("/{chapter_id}/placement", response_model=list[ChapterEntry])
def organize_chapter(novel_id: int, chapter_id: int, body: ChapterPlacement, user: CurrentUser,
                     db: Annotated[Session, Depends(get_db)]) -> list:
    db.execute(update(Novel).where(Novel.id == novel_id, Novel.user_id == user.id).values(updated_at=Novel.updated_at))
    entries = chapter_directory(novel_id, user, db)
    current = next((row for row in entries if row.id == chapter_id), None)
    if current is None:
        raise HTTPException(404, "章节不存在")
    volume = body.volume.strip()
    others = [row for row in entries if row.id != chapter_id]
    if body.relative_to is not None:
        target = next((i for i, row in enumerate(others) if row.id == body.relative_to and row.volume == volume), None)
        if target is None:
            raise HTTPException(422, "目标章节不属于所选卷")
        index = target + int(body.side == "after")
    elif volume != current.volume:
        index = next((i + 1 for i in reversed(range(len(others))) if others[i].volume == volume), len(others))
    else:
        index = entries.index(current)
    ordered = others[:index] + [current] + others[index:]
    moved = [row.id for row in ordered] != [row.id for row in entries]
    slots = [row.sort_order for row in entries]
    # Retain gaps belonging to trashed chapters. Older imports can contain tied positions.
    if len(set(slots)) != len(slots):
        slots = list(range(len(entries)))
    for row, slot in zip(ordered, slots):
        changes = {}
        if moved and row.sort_order != slot:
            changes["sort_order"] = slot
        if row.id == chapter_id and (row.volume != volume or row.needs_revision != body.needs_revision):
            changes.update(volume=volume, needs_revision=body.needs_revision)
        if changes:
            db.execute(update(Chapter).where(Chapter.id == row.id).values(**changes, updated_at=Chapter.updated_at))
    db.commit()
    return chapter_directory(novel_id, user, db)


@router.get("/{chapter_id}/references", response_model=list[ReferencePin])
def chapter_references(novel_id: int, chapter_id: int, user: CurrentUser,
                       db: Annotated[Session, Depends(get_db)]) -> list[ChapterReference]:
    get_chapter(novel_id, chapter_id, user, db)
    return db.query(ChapterReference).filter_by(chapter_id=chapter_id).all()


@router.put("/{chapter_id}/references/{kind}/{source_id}", status_code=204)
def set_reference(novel_id: int, chapter_id: int, kind: Literal["person", "memo"], source_id: int,
                  body: ReferenceState, user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> None:
    get_chapter(novel_id, chapter_id, user, db)
    source = db.get(Character if kind == "person" else NovelMemo, source_id)
    if source is None or source.novel_id != novel_id:
        raise HTTPException(404, "资料不存在")
    values = dict(chapter_id=chapter_id, kind=kind, source_id=source_id)
    if body.pinned:
        db.execute(sqlite_insert(ChapterReference).values(**values).on_conflict_do_nothing())
    else:
        db.query(ChapterReference).filter_by(**values).delete()
    db.commit()


@router.get("/{chapter_id}/previous-mention", response_model=PassageHit | None)
def previous_mention(novel_id: int, chapter_id: int, q: Annotated[str, Query(min_length=1, max_length=512)],
                     user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> PassageHit | None:
    chapter = get_chapter(novel_id, chapter_id, user, db)
    pattern = re.compile(re.escape(q), re.IGNORECASE)
    row = db.query(Chapter.id, Chapter.content).filter(
        Chapter.novel_id == novel_id, Chapter.content.regexp_match("(?i)" + re.escape(q)),
        or_(Chapter.sort_order < chapter.sort_order, and_(Chapter.sort_order == chapter.sort_order, Chapter.id < chapter.id))
    ).order_by(Chapter.sort_order.desc(), Chapter.id.desc()).first()
    if row:
        last = None
        for index, match in enumerate(pattern.finditer(row.content)):
            last = PassageHit(chapter_id=row.id, occurrence=index, before=row.content[max(0, match.start()-32):match.start()],
                              match=match.group(), after=row.content[match.end():match.end()+55])
        return last
    return None


@router.get("/annotations", response_model=list[AnnotationOut])
def list_annotations(novel_id: int, user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> list[ChapterAnnotation]:
    _get_owned_novel(db, user.id, novel_id)
    return db.query(ChapterAnnotation).join(Chapter).filter(Chapter.novel_id == novel_id).order_by(
        Chapter.sort_order, Chapter.id, ChapterAnnotation.start, ChapterAnnotation.id).all()


@router.post("/{chapter_id}/annotations", response_model=AnnotationOut, status_code=201)
def add_annotation(novel_id: int, chapter_id: int, body: AnnotationCreate, user: CurrentUser,
                   db: Annotated[Session, Depends(get_db)]) -> ChapterAnnotation:
    get_chapter(novel_id, chapter_id, user, db)
    if not body.note.strip() or not body.quote.strip():
        raise HTTPException(422, "批注和原句不能为空")
    annotation = ChapterAnnotation(chapter_id=chapter_id, **body.model_dump())
    db.add(annotation)
    db.commit()
    db.refresh(annotation)
    return annotation


@router.put("/{chapter_id}/annotations/{annotation_id}/anchor", response_model=AnnotationOut)
def reanchor_annotation(novel_id: int, chapter_id: int, annotation_id: int, body: AnnotationAnchor,
                        user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> ChapterAnnotation:
    get_chapter(novel_id, chapter_id, user, db)
    note = db.get(ChapterAnnotation, annotation_id)
    if note is None or note.chapter_id != chapter_id:
        raise HTTPException(404, "批注不存在")
    if not body.quote.strip():
        raise HTTPException(422, "请选择正文")
    note.quote, note.start, note.prefix, note.suffix = body.quote, body.start, body.prefix, body.suffix
    db.commit()
    return note


@router.patch("/{chapter_id}/annotations/{annotation_id}", response_model=AnnotationOut)
def resolve_annotation(novel_id: int, chapter_id: int, annotation_id: int, body: AnnotationState, user: CurrentUser,
                       db: Annotated[Session, Depends(get_db)]) -> ChapterAnnotation:
    get_chapter(novel_id, chapter_id, user, db)
    annotation = db.get(ChapterAnnotation, annotation_id)
    if annotation is None or annotation.chapter_id != chapter_id:
        raise HTTPException(404, "批注不存在")
    annotation.resolved = body.resolved
    db.commit()
    return annotation


@router.get("/trash", response_model=list[DeletedChapterOut])
def list_deleted_chapters(novel_id: int, user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> list[Chapter]:
    _get_owned_novel(db, user.id, novel_id)
    return db.query(Chapter).execution_options(include_deleted_chapters=True).filter(
        Chapter.novel_id == novel_id, Chapter.deleted_at.is_not(None),
    ).order_by(Chapter.deleted_at.desc(), Chapter.id.desc()).all()


@router.post("/{chapter_id}/restore", response_model=ChapterOut)
def restore_chapter(novel_id: int, chapter_id: int, user: CurrentUser, db: Annotated[Session, Depends(get_db)]) -> Chapter:
    _get_owned_novel(db, user.id, novel_id)
    db.execute(update(Chapter).where(
        Chapter.novel_id == novel_id, Chapter.id == chapter_id, Chapter.deleted_at.is_not(None),
    ).values(deleted_at=None, updated_at=Chapter.updated_at))
    db.commit()
    return get_chapter(novel_id, chapter_id, user, db)


@router.get("/{chapter_id}", response_model=ChapterOut)
def get_chapter(
    novel_id: int,
    chapter_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> Chapter:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    return ch


@router.patch("/{chapter_id}", response_model=ChapterOut)
def update_chapter(
    novel_id: int,
    chapter_id: int,
    body: ChapterUpdate,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> Chapter:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    _check_revision(db, ch, body.expected_revision)
    data = body.model_dump(exclude_unset=True, exclude={"expected_revision"})
    skip_version = data.pop("skip_version", False)
    
    has_changes = False
    for k, v in data.items():
        if getattr(ch, k) != v:
            has_changes = True
            break
    
    if has_changes and not skip_version:
        save_version_before_change(db, ch, "manual", commit=False)
    
    for k, v in data.items():
        setattr(ch, k, v)
    db.add(ch)
    db.commit()
    db.refresh(ch)
    return ch


@router.delete("/{chapter_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_chapter(
    novel_id: int,
    chapter_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> None:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    move_to_trash(db, ch)


@router.get("/{chapter_id}/versions", response_model=list[ChapterVersionOut])
def list_chapter_versions(
    novel_id: int,
    chapter_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    limit: int = Query(default=50, ge=1, le=200),
) -> list[ChapterVersion]:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    return get_chapter_versions(db, chapter_id, limit=limit)


@router.get("/{chapter_id}/versions/compare", response_model=ChapterVersionDiffOut)
def compare_two_versions(
    novel_id: int,
    chapter_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    version_id_1: int = Query(..., description="第一个版本ID"),
    version_id_2: int = Query(..., description="第二个版本ID"),
) -> ChapterVersionDiffOut:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    
    result = compare_versions(db, chapter_id, version_id_1, version_id_2)
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="版本不存在")
    return ChapterVersionDiffOut(**result)


@router.get("/{chapter_id}/versions/{version_id}", response_model=ChapterVersionOut)
def get_chapter_version_detail(
    novel_id: int,
    chapter_id: int,
    version_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> ChapterVersion:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")

    version = get_chapter_version(db, chapter_id, version_id)
    if version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="版本不存在")
    return version


@router.get("/{chapter_id}/versions/{version_id}/compare-current", response_model=ChapterVersionDiffOut)
def compare_version_with_current_chapter(
    novel_id: int,
    chapter_id: int,
    version_id: int,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> ChapterVersionDiffOut:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    
    result = compare_version_with_current(db, ch, version_id)
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="版本不存在")
    return ChapterVersionDiffOut(**result)


@router.post("/{chapter_id}/rollback", response_model=ChapterOut)
def rollback_chapter_to_version(
    novel_id: int,
    chapter_id: int,
    body: ChapterRollbackIn,
    user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> Chapter:
    _get_owned_novel(db, user.id, novel_id)
    ch = db.get(Chapter, chapter_id)
    if ch is None or ch.novel_id != novel_id or ch.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="章节不存在")
    
    _check_revision(db, ch, body.expected_revision)
    updated_ch = rollback_to_version(
        db, ch, body.version_id, save_current=body.save_current
    )
    if updated_ch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="版本不存在")
    return updated_ch
