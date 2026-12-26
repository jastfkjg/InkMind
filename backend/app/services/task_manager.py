import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor, Future
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Any

from sqlalchemy.orm import Session

from app.database import SessionLocal
from app.llm.metered_llm import LLMUsageAccumulator
from app.llm.task_budget import TaskTokenBudget
from app.llm.providers import normalize_provider_name, resolve_llm_for_user
from app.models import (
    BackgroundTask,
    Chapter,
    Novel,
    TaskItem,
    User,
)
from app.schemas.background_task import BatchPlanChapter
from app.services.generation_context import batch_continuation, generation_memory, selected_context
from app.services.chapter_gen import (
    plan_batch_chapters,
    run_direct_chapter_generation,
    run_flexible_chapter_generation,
    run_react_chapter_generation,
)

logger = logging.getLogger(__name__)


@dataclass
class RunningTask:
    task_id: int
    future: Future[Any]
    cancelled: bool = False


class TaskManager:
    _instance: "TaskManager | None" = None
    _lock = threading.Lock()

    def __new__(cls):
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = super().__new__(cls)
                    cls._instance._initialized = False
        return cls._instance

    def __init__(self):
        if self._initialized:
            return
        self._initialized = True
        self._executor = ThreadPoolExecutor(max_workers=4)
        self._running_tasks: dict[int, RunningTask] = {}
        self._running_lock = threading.Lock()

    def active_count(self) -> int:
        with self._running_lock:
            return sum(not task.future.done() for task in self._running_tasks.values())

    def submit_task(self, task_id: int, task_func: Callable, *args, **kwargs) -> None:
        """提交任务到线程池执行"""
        with self._running_lock:
            future = self._executor.submit(task_func, *args, **kwargs)
            self._running_tasks[task_id] = RunningTask(
                task_id=task_id,
                future=future,
            )

    def cancel_task(self, task_id: int) -> bool:
        """取消正在运行的任务"""
        with self._running_lock:
            if task_id not in self._running_tasks:
                return False
            running_task = self._running_tasks[task_id]
            running_task.cancelled = True
            running_task.future.cancel()
            return True

    def is_running(self, task_id: int) -> bool:
        """检查任务是否正在运行"""
        with self._running_lock:
            if task_id not in self._running_tasks:
                return False
            running_task = self._running_tasks[task_id]
            return not running_task.future.done()

    def remove_task(self, task_id: int) -> None:
        """移除已完成的任务"""
        with self._running_lock:
            if task_id in self._running_tasks:
                del self._running_tasks[task_id]


task_manager = TaskManager()


def _update_task_status(
    db: Session,
    task: BackgroundTask,
    status: str,
    progress_message: str | None = None,
    current_index: int | None = None,
    completed_count: int | None = None,
    error_message: str | None = None,
) -> None:
    """更新任务状态"""
    task.status = status
    if progress_message is not None:
        task.progress_message = progress_message
    if current_index is not None:
        task.current_index = current_index
    if completed_count is not None:
        task.completed_count = completed_count
    if error_message is not None:
        task.error_message = error_message
    if status == "running" and task.started_at is None:
        task.started_at = datetime.now(timezone.utc)
    if status in ("completed", "failed", "cancelled"):
        task.completed_at = datetime.now(timezone.utc)
    db.commit()


def _update_task_item_status(
    db: Session,
    task_item: TaskItem,
    status: str,
    generated_title: str | None = None,
    generated_content: str | None = None,
    chapter_id: int | None = None,
    error_message: str | None = None,
) -> None:
    """更新任务项状态"""
    task_item.status = status
    if generated_title is not None:
        task_item.generated_title = generated_title
    if generated_content is not None:
        task_item.generated_content = generated_content
    if chapter_id is not None:
        task_item.chapter_id = chapter_id
    if error_message is not None:
        task_item.error_message = error_message
    if status == "running" and task_item.started_at is None:
        task_item.started_at = datetime.now(timezone.utc)
    if status in ("completed", "failed", "cancelled"):
        task_item.completed_at = datetime.now(timezone.utc)
    db.commit()


def _update_task_status_safe(
    db: Session,
    task: BackgroundTask,
    status: str,
    progress_message: str | None = None,
    current_index: int | None = None,
    completed_count: int | None = None,
    error_message: str | None = None,
) -> None:
    """安全地更新任务状态（处理数据库异常）"""
    try:
        _update_task_status(
            db, task, status, progress_message, 
            current_index, completed_count, error_message
        )
    except Exception as e:
        logger.exception(f"Failed to update task status for task {task.id}")
        try:
            db.rollback()
        except Exception:
            pass


def _update_task_item_status_safe(
    db: Session,
    task_item: TaskItem,
    status: str,
    generated_title: str | None = None,
    generated_content: str | None = None,
    chapter_id: int | None = None,
    error_message: str | None = None,
) -> None:
    """安全地更新任务项状态（处理数据库异常）"""
    try:
        _update_task_item_status(
            db, task_item, status, generated_title,
            generated_content, chapter_id, error_message
        )
    except Exception as e:
        logger.exception(f"Failed to update task item status for task_item {task_item.id}")
        try:
            db.rollback()
        except Exception:
            pass


def _restore_background_task_budget(db: Session, task: BackgroundTask, user: User) -> TaskTokenBudget:
    """Keep the same budget across retries and process restarts of a task ID.

    Persist reservations before model calls. If a process stops before final
    usage is recorded, count the outstanding reservation as consumed on retry.
    """
    try:
        request = json.loads(task.request_json or "{}")
        if not isinstance(request, dict):
            raise ValueError
        stored = request.get("_token_budget")
        if stored is None:
            limit = user.max_tokens_per_task or 50000
            used = max(0, task.total_tokens or 0)
        else:
            if not isinstance(stored, dict):
                raise ValueError
            limit, used, reserved = (stored[key] for key in ("limit", "used", "reserved"))
            if any(type(value) is not int or value < 0 for value in (limit, used, reserved)) or limit == 0:
                raise ValueError
            used += reserved
    except (ValueError, TypeError, KeyError) as exc:
        raise ValueError("无法读取本次后台任务的 Token 预算，请重新创建任务。") from exc

    def persist(current_used: int, current_reserved: int) -> None:
        # The request itself remains unchanged so retry can replay its arguments.
        request["_token_budget"] = {
            "limit": limit, "used": current_used, "reserved": current_reserved,
        }
        task.request_json = json.dumps(request, ensure_ascii=False)
        db.commit()

    # Legacy tasks have no replayable request. Do not make their retry button
    # appear by creating a metadata-only request; they keep a runtime budget.
    if not task.request_json:
        return TaskTokenBudget(limit=limit, used=used)
    budget = TaskTokenBudget(limit=limit, used=used, on_change=persist)
    persist(used, 0)
    return budget


def _run_single_chapter_task(
    task_id: int,
    user_id: int,
    novel_id: int,
    chapter_id: int | None,
    title: str | None,
    summary: str,
    fixed_title: str | None,
    word_count: int | None,
    agent_mode: str,
    max_iterations: int,
) -> None:
    """执行单章节生成任务"""
    db = SessionLocal()
    task: BackgroundTask | None = None
    try:
        task = db.query(BackgroundTask).filter(BackgroundTask.id == task_id).first()
        if not task:
            logger.error(f"Task {task_id} not found")
            return

        user = db.query(User).filter(User.id == user_id).first()
        novel = db.query(Novel).filter_by(id=novel_id, user_id=user_id).first()
        
        if not user or not novel:
            _update_task_status_safe(db, task, "failed", error_message="用户或作品不存在")
            return

        target_chapter: Chapter | None = None
        if chapter_id:
            target_chapter = db.query(Chapter).filter(Chapter.id == chapter_id, Chapter.novel_id == novel_id).first()
            if not target_chapter:
                _update_task_status_safe(db, task, "failed", error_message="目标章节已不存在，请返回作品重新生成。")
                return

        keys = json.loads(task.request_json or "{}").get("context_keys")
        context = selected_context(db, novel, target_chapter, keys)
        if context is not None:
            agent_mode = "direct"
        _update_task_status_safe(db, task, "running", progress_message="准备生成章节...")

        provider_name = normalize_provider_name(None, user)
        action = "后台章节生成"
        accumulator = LLMUsageAccumulator(db, user.id, provider_name, action)
        accumulator.budget = _restore_background_task_budget(db, task, user)
        llm = resolve_llm_for_user(
            user,
            None,
            db=db,
            action=action,
            accumulator=accumulator,
        )

        preview_only = task.preview_only
        chapter_out: Chapter | None = None
        
        try:
            logger.info(f"Starting chapter generation for task {task_id}, agent_mode={agent_mode}")
            
            if agent_mode == "react":
                for result in run_react_chapter_generation(
                    db=db,
                    novel=novel,
                    chapter_summary=summary,
                    target_chapter=target_chapter,
                    llm=llm,
                    fixed_title=fixed_title,
                    max_iterations=max_iterations,
                    save_to_db=not preview_only,
                    word_count=word_count,
                ):
                    if isinstance(result, Chapter):
                        chapter_out = result
            elif agent_mode == "direct":
                for item in run_direct_chapter_generation(
                    db=db,
                    novel=novel,
                    chapter_summary=summary,
                    target_chapter=target_chapter,
                    llm=llm,
                    fixed_title=fixed_title,
                    word_count=word_count,
                    context=context,
                    save_to_db=not preview_only,
                ):
                    if isinstance(item, Chapter):
                        chapter_out = item
            else:
                for result in run_flexible_chapter_generation(
                    db=db,
                    novel=novel,
                    chapter_summary=summary,
                    target_chapter=target_chapter,
                    llm=llm,
                    fixed_title=fixed_title,
                    max_iterations=max_iterations,
                    save_to_db=not preview_only,
                    word_count=word_count,
                ):
                    if isinstance(result, Chapter):
                        chapter_out = result

            try:
                accumulator.flush()
            except Exception as e:
                logger.warning(f"Failed to flush accumulator for task {task_id}: {e}")

            if chapter_out:
                task.total_tokens = (task.total_tokens or 0) + accumulator.total_tokens
                if not task.task_items:
                    raise ValueError("章节任务缺少结果记录")
                task_item = task.task_items[0]
                task_item.status = "completed"
                task_item.completed_at = datetime.now(timezone.utc)
                task_item.generated_title = chapter_out.title
                task_item.generated_content = chapter_out.content
                task_item.chapter_id = chapter_id if preview_only else chapter_out.id
                _update_task_status(db, task, "completed", progress_message=f"章节「{chapter_out.title}」生成完成", completed_count=1)
                logger.info(f"Task {task_id} completed successfully")
            else:
                _update_task_status_safe(db, task, "failed", error_message="章节生成失败，未返回章节对象")
                logger.error(f"Task {task_id} failed: no chapter returned")

        except Exception as e:
            logger.exception(f"Task {task_id} execution error")
            _update_task_status_safe(db, task, "failed", error_message=str(e))

    except Exception as e:
        logger.exception(f"Task {task_id} fatal error")
        if task:
            _update_task_status_safe(db, task, "failed", error_message=f"系统错误: {str(e)}")
    finally:
        try:
            db.close()
        except Exception:
            pass
        try:
            task_manager.remove_task(task_id)
        except Exception:
            pass


def _reserve_batch_chapter_order(db: Session, task: BackgroundTask, index: int, anchor: Chapter | None) -> int:
    """Insert retries among completed siblings rather than appending out of order."""
    completed = []
    for item in task.task_items:
        if item.status == "completed" and item.chapter_id:
            chapter = db.query(Chapter).filter_by(id=item.chapter_id, novel_id=task.novel_id).first()
            if chapter:
                completed.append((item.sort_order, chapter))
    following = sorted((pair for pair in completed if pair[0] > index), key=lambda pair: pair[0])
    preceding = sorted((pair for pair in completed if pair[0] < index), key=lambda pair: pair[0])
    chapters = db.query(Chapter).filter_by(novel_id=task.novel_id).all()
    if following:
        order = following[0][1].sort_order
    elif preceding:
        order = preceding[-1][1].sort_order + 1
    elif anchor:
        order = anchor.sort_order + 1
    else:
        order = max((chapter.sort_order for chapter in chapters), default=-1) + 1
    for chapter in chapters:
        if chapter.sort_order >= order:
            chapter.sort_order += 1
    db.commit()
    return order


def _run_batch_chapters_task(
    task_id: int,
    user_id: int,
    novel_id: int,
    after_chapter_id: int | None,
    total_summary: str,
    chapter_count: int,
    word_count: int | None,
    agent_mode: str,
    max_iterations: int,
) -> None:
    """执行批量章节生成任务"""
    db = SessionLocal()
    task: BackgroundTask | None = None
    try:
        task = db.query(BackgroundTask).filter(BackgroundTask.id == task_id).first()
        if not task:
            logger.error(f"Task {task_id} not found")
            return

        user = db.query(User).filter(User.id == user_id).first()
        novel = db.query(Novel).filter_by(id=novel_id, user_id=user_id).first()
        
        if not user or not novel:
            _update_task_status_safe(db, task, "failed", error_message="用户或作品不存在")
            return

        after_chapter: Chapter | None = None
        if after_chapter_id:
            after_chapter = db.query(Chapter).filter_by(id=after_chapter_id, novel_id=novel_id).first()

            if after_chapter is None:
                _update_task_status_safe(db, task, "failed", error_message="起始章节已不存在，请返回作品重新生成。")
                return

        keys = json.loads(task.request_json or "{}").get("context_keys")
        include_anchor = bool(after_chapter and (after_chapter.content or "").strip())

        def resolve_context() -> str | None:
            return selected_context(db, novel, after_chapter, keys, include_anchor=include_anchor)

        plan_context = resolve_context()
        start_memory = generation_memory(db, novel, after_chapter, include_anchor=include_anchor)
        if plan_context is not None:
            agent_mode = "direct"
        _update_task_status_safe(db, task, "running", progress_message="正在规划批量章节...")

        provider_name = normalize_provider_name(None, user)
        action = "后台批量章节规划"
        accumulator = LLMUsageAccumulator(db, user.id, provider_name, action)
        accumulator.budget = _restore_background_task_budget(db, task, user)
        llm = resolve_llm_for_user(
            user,
            None,
            db=db,
            action=action,
            accumulator=accumulator,
        )

        plan = None
        try:
            logger.info(f"Starting batch chapter planning for task {task_id}, chapter_count={chapter_count}")
            
            if task.batch_plan_json:
                plan = json.loads(task.batch_plan_json)
            else:
                plan = plan_batch_chapters(
                    db=db, novel=novel, llm=llm, total_summary=total_summary,
                    chapter_count=chapter_count,
                    after_chapter=after_chapter if include_anchor else None,
                    memory=start_memory,
                    context=plan_context,
                )
                task.batch_plan_json = json.dumps(plan, ensure_ascii=False)
                for idx, chapter_plan in enumerate(plan):
                    task_item = next((ti for ti in task.task_items if ti.sort_order == idx), None)
                    if task_item:
                        task_item.title = chapter_plan.get("title")
                        task_item.summary = chapter_plan.get("summary", "")
                db.commit()

            _update_task_status_safe(db, task, "running", progress_message="章节规划完成，开始逐章生成...")

            completed_count = sum(item.status == "completed" for item in task.task_items)
            for idx, chapter_plan in enumerate(plan):
                task_item = next((ti for ti in task.task_items if ti.sort_order == idx), None)
                if task_item and task_item.status == "completed":
                    continue
                if task_manager.is_running(task_id):
                    with task_manager._running_lock:
                        if task_manager._running_tasks.get(task_id) and task_manager._running_tasks[task_id].cancelled:
                            _update_task_status_safe(
                                db, task, "cancelled",
                                progress_message=f"任务已取消，已完成 {completed_count} 章",
                                current_index=idx,
                                completed_count=completed_count,
                            )
                            logger.info(f"Task {task_id} cancelled, completed {completed_count} chapters")
                            return

                _update_task_status_safe(
                    db, task, "running",
                    progress_message=f"正在生成第 {idx + 1}/{chapter_count} 章：{chapter_plan.get('title', '未知')}",
                    current_index=idx,
                    completed_count=completed_count,
                )

                task_item = next((ti for ti in task.task_items if ti.sort_order == idx), None)
                if task_item:
                    _update_task_item_status_safe(db, task_item, "running")

                try:
                    chapter_llm = resolve_llm_for_user(
                        user,
                        None,
                        db=db,
                        action=f"后台批量章节生成-{idx+1}",
                        accumulator=accumulator,
                    )

                    chapter_out: Chapter | None = None
                    chapter_title = chapter_plan.get("title")
                    chapter_summary = chapter_plan.get("summary", "")
                    # Recheck author permissions on every chapter and retry. A
                    # completed item's draft is the only additional source.
                    context = resolve_context()
                    if context is not None:
                        previous = next((ti for ti in task.task_items
                                         if ti.sort_order == idx - 1 and ti.status == "completed"), None)
                        if previous is not None:
                            context = batch_continuation(
                                context, previous.generated_title or "", previous.generated_content or "",
                            )
                    new_sort_order = _reserve_batch_chapter_order(db, task, idx, after_chapter)

                    logger.info(f"Generating chapter {idx + 1}/{chapter_count} for task {task_id}")

                    if agent_mode == "react":
                        for result in run_react_chapter_generation(
                            db=db,
                            novel=novel,
                            chapter_summary=chapter_summary,
                            target_chapter=None,
                            new_sort_order=new_sort_order,
                            memory=start_memory if idx == 0 else None,
                            llm=chapter_llm,
                            fixed_title=chapter_title,
                            max_iterations=max_iterations,
                            word_count=word_count,
                        ):
                            if isinstance(result, Chapter):
                                chapter_out = result
                    elif agent_mode == "direct":
                        for item in run_direct_chapter_generation(
                            db=db,
                            novel=novel,
                            chapter_summary=chapter_summary,
                            target_chapter=None,
                            new_sort_order=new_sort_order,
                            memory=start_memory if idx == 0 else None,
                            llm=chapter_llm,
                            fixed_title=chapter_title,
                            word_count=word_count,
                            save_to_db=True,
                            context=context,
                        ):
                            if isinstance(item, Chapter):
                                chapter_out = item
                    else:
                        for result in run_flexible_chapter_generation(
                            db=db,
                            novel=novel,
                            chapter_summary=chapter_summary,
                            target_chapter=None,
                            new_sort_order=new_sort_order,
                            memory=start_memory if idx == 0 else None,
                            llm=chapter_llm,
                            fixed_title=chapter_title,
                            max_iterations=max_iterations,
                            word_count=word_count,
                        ):
                            if isinstance(result, Chapter):
                                chapter_out = result

                    if chapter_out:
                        completed_count += 1
                        if task_item:
                            _update_task_item_status_safe(
                                db, task_item, "completed",
                                generated_title=chapter_out.title,
                                generated_content=chapter_out.content,
                                chapter_id=chapter_out.id,
                            )
                        logger.info(f"Chapter {idx + 1} generated successfully for task {task_id}")
                    else:
                        if task_item:
                            _update_task_item_status_safe(
                                db, task_item, "failed",
                                error_message="章节生成失败"
                            )
                        logger.warning(f"Chapter {idx + 1} generation failed for task {task_id}: no chapter returned")

                except Exception as e:
                    logger.exception(f"Error generating chapter {idx + 1} for task {task_id}")
                    if task_item:
                        _update_task_item_status_safe(
                            db, task_item, "failed",
                            error_message=str(e)
                        )

            try:
                accumulator.flush()
            except Exception as e:
                logger.warning(f"Failed to flush accumulator for batch task {task_id}: {e}")
            
            task.total_tokens = (task.total_tokens or 0) + accumulator.total_tokens

            _update_task_status_safe(
                db, task, "completed" if completed_count == chapter_count else "failed",
                error_message=None if completed_count == chapter_count else "部分章节生成失败，可重试未完成章节。",
                progress_message=f"批量生成完成！成功生成 {completed_count}/{chapter_count} 章",
                current_index=chapter_count,
                completed_count=completed_count,
            )
            logger.info(f"Batch task {task_id} completed successfully: {completed_count}/{chapter_count} chapters")

        except Exception as e:
            logger.exception(f"Batch task {task_id} execution error")
            _update_task_status_safe(db, task, "failed", error_message=str(e))

    except Exception as e:
        logger.exception(f"Batch task {task_id} fatal error")
        if task:
            _update_task_status_safe(db, task, "failed", error_message=f"系统错误: {str(e)}")
    finally:
        try:
            db.close()
        except Exception:
            pass
        try:
            task_manager.remove_task(task_id)
        except Exception:
            pass


def start_single_chapter_task(
    db: Session,
    user_id: int,
    novel_id: int,
    chapter_id: int | None,
    title: str | None,
    summary: str,
    fixed_title: str | None,
    word_count: int | None,
    agent_mode: str = "flexible",
    max_iterations: int = 10,
    preview_only: bool = False,
    context_keys: list[str] | None = None,
) -> BackgroundTask:
    """启动单章节后台生成任务"""
    task = BackgroundTask(
        user_id=user_id,
        novel_id=novel_id,
        task_type="single_chapter",
        request_json=json.dumps({"chapter_id": chapter_id, "preview_only": preview_only, "title": title, "summary": summary,
                                 "fixed_title": fixed_title, "word_count": word_count,
                                 "context_keys": context_keys,
                                 "agent_mode": agent_mode, "max_iterations": max_iterations}, ensure_ascii=False),
        status="pending",
        title=title,
        summary=summary,
        batch_count=1,
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    task_item = TaskItem(
        background_task_id=task.id,
        chapter_id=chapter_id,
        sort_order=0,
        status="pending",
        title=title,
        summary=summary,
    )
    db.add(task_item)
    db.commit()
    db.refresh(task)

    task_manager.submit_task(
        task.id,
        _run_single_chapter_task,
        task.id,
        user_id,
        novel_id,
        chapter_id,
        title,
        summary,
        fixed_title,
        word_count,
        agent_mode,
        max_iterations,
    )

    return task


def start_batch_chapters_task(
    db: Session,
    user_id: int,
    novel_id: int,
    after_chapter_id: int | None,
    total_summary: str,
    chapter_count: int,
    word_count: int | None,
    agent_mode: str = "flexible",
    max_iterations: int = 10,
    context_keys: list[str] | None = None,
) -> BackgroundTask:
    """启动批量章节后台生成任务"""
    task = BackgroundTask(
        user_id=user_id,
        novel_id=novel_id,
        task_type="batch_chapters",
        request_json=json.dumps({"after_chapter_id": after_chapter_id, "total_summary": total_summary,
                                 "chapter_count": chapter_count, "word_count": word_count,
                                 "context_keys": context_keys,
                                 "agent_mode": agent_mode, "max_iterations": max_iterations}, ensure_ascii=False),
        status="pending",
        summary=total_summary,
        batch_count=chapter_count,
    )
    db.add(task)
    db.commit()
    db.refresh(task)

    for i in range(chapter_count):
        task_item = TaskItem(
            background_task_id=task.id,
            sort_order=i,
            status="pending",
            summary=f"第{i+1}章（待规划）",
        )
        db.add(task_item)
    db.commit()
    db.refresh(task)

    task_manager.submit_task(
        task.id,
        _run_batch_chapters_task,
        task.id,
        user_id,
        novel_id,
        after_chapter_id,
        total_summary,
        chapter_count,
        word_count,
        agent_mode,
        max_iterations,
    )

    return task
