import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Literal

from sqlalchemy import (
    String,
    Text,
    Integer,
    ForeignKey,
    JSON,
    UniqueConstraint,
    DateTime,
    Boolean,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.generation_limits import DEFAULT_WORD_COUNT

VersionChangeType = Literal[
    "manual",
    "ai_generate",
    "ai_rewrite",
    "ai_append",
    "selection_rewrite",
    "selection_expand",
    "selection_polish",
    "selection_append",
    "rollback",
]

AgentMode = Literal["flexible", "react", "direct"]
TaskStatus = Literal["pending", "running", "paused", "completed", "failed", "cancelled"]
TaskType = Literal["single_chapter", "batch_chapters", "rewrite_chapter", "append_chapter"]


class UserCustomLLM(Base):
    __tablename__ = "user_custom_llms"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(64))
    protocol: Mapped[str | None] = mapped_column(String(32), nullable=True)
    claude_auth_mode: Mapped[str] = mapped_column(
        String(32), default="auto", server_default="auto"
    )
    default_model: Mapped[str | None] = mapped_column(String(256), nullable=True)

    api_key: Mapped[str] = mapped_column(String(512))
    base_url: Mapped[str | None] = mapped_column(String(512), nullable=True, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

    owner: Mapped["User"] = relationship("User", back_populates="custom_llms", foreign_keys=[user_id])

    @property
    def effective_protocol(self) -> str:
        return self.protocol or ("anthropic" if self.provider == "anthropic" else "openai")


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255))
    display_name: Mapped[str | None] = mapped_column(String(128), nullable=True)
    preferred_llm_provider: Mapped[str | None] = mapped_column(String(128), nullable=True)
    preferred_llm_model: Mapped[str | None] = mapped_column(String(128), nullable=True, default=None)
    llm_call_count: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

    agent_mode: Mapped[str] = mapped_column(String(32), default="flexible")
    max_llm_iterations: Mapped[int] = mapped_column(Integer, default=10)
    default_chapter_word_count: Mapped[int] = mapped_column(Integer, default=DEFAULT_WORD_COUNT, server_default=str(DEFAULT_WORD_COUNT))
    max_tokens_per_task: Mapped[int] = mapped_column(Integer, default=50000)
    enable_auto_audit: Mapped[bool] = mapped_column(Boolean, default=True)
    preview_before_save: Mapped[bool] = mapped_column(Boolean, default=True)
    auto_audit_min_score: Mapped[int] = mapped_column(Integer, default=60)
    ai_language: Mapped[str | None] = mapped_column(String(8), nullable=True, default=None)

    agent_api_key: Mapped[str | None] = mapped_column(String(512), nullable=True, default=None)
    agent_base_url: Mapped[str | None] = mapped_column(String(512), nullable=True, default=None)
    agent_model: Mapped[str | None] = mapped_column(String(128), nullable=True, default=None)
    agent_use_custom: Mapped[bool] = mapped_column(Boolean, default=False)
    agent_custom_llm_id: Mapped[int | None] = mapped_column(ForeignKey("user_custom_llms.id", ondelete="SET NULL"), nullable=True, default=None)

    generation_provider: Mapped[str | None] = mapped_column(String(64), nullable=True, default=None)
    generation_api_key: Mapped[str | None] = mapped_column(String(512), nullable=True, default=None)
    generation_base_url: Mapped[str | None] = mapped_column(String(512), nullable=True, default=None)
    generation_model: Mapped[str | None] = mapped_column(String(128), nullable=True, default=None)
    generation_use_custom: Mapped[bool] = mapped_column(Boolean, default=False)
    generation_custom_llm_id: Mapped[int | None] = mapped_column(ForeignKey("user_custom_llms.id", ondelete="SET NULL"), nullable=True, default=None)

    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    token_quota: Mapped[int | None] = mapped_column(Integer, nullable=True, default=1000000)
    token_quota_used: Mapped[int] = mapped_column(Integer, default=0)
    token_quota_reset_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True, default=None)
    token_quota_reserved: Mapped[int] = mapped_column(Integer, default=0)

    novels: Mapped[list["Novel"]] = relationship("Novel", back_populates="owner", cascade="all, delete-orphan")
    studio_threads: Mapped[list["StudioThread"]] = relationship(cascade="all, delete-orphan")
    studio_preference: Mapped["StudioPreference | None"] = relationship(cascade="all, delete-orphan")
    custom_llms: Mapped[list["UserCustomLLM"]] = relationship("UserCustomLLM", back_populates="owner", cascade="all, delete-orphan", foreign_keys="[UserCustomLLM.user_id]")
    llm_usage_events: Mapped[list["LLMUsageEvent"]] = relationship(
        "LLMUsageEvent", back_populates="user", cascade="all, delete-orphan"
    )


class StudioPreference(Base):
    __tablename__ = "studio_preferences"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    instructions: Mapped[str] = mapped_column(Text, default="")


class StudioThread(Base):
    __tablename__ = "studio_threads"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    # A conversation can predate any book and outlive one of its sources.
    novel_ids: Mapped[list[int]] = mapped_column(JSON, default=list)
    chapter_id: Mapped[int | None] = mapped_column(Integer)
    scope_identity: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    running_id: Mapped[str | None] = mapped_column(String(36))
    started_at: Mapped[datetime | None] = mapped_column(DateTime)
    pending_message: Mapped[str | None] = mapped_column(Text)
    pending_request_id: Mapped[str | None] = mapped_column(String(36))
    messages: Mapped[list["StudioMessage"]] = relationship(
        order_by="StudioMessage.id", cascade="all, delete-orphan"
    )


class StudioMessage(Base):
    __tablename__ = "studio_messages"
    __table_args__ = (UniqueConstraint("thread_id", "request_id"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    thread_id: Mapped[int] = mapped_column(ForeignKey("studio_threads.id", ondelete="CASCADE"), index=True)
    request_id: Mapped[str | None] = mapped_column(String(36))
    role: Mapped[str] = mapped_column(String(16))
    content: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    sources: Mapped[list[str]] = mapped_column(JSON, default=list)
    links: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    actions: Mapped[list["StudioAction"]] = relationship(
        order_by="StudioAction.id", cascade="all, delete-orphan"
    )


class StudioAction(Base):
    __tablename__ = "studio_actions"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("studio_messages.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    novel_id: Mapped[int | None] = mapped_column(Integer)
    chapter_id: Mapped[int | None] = mapped_column(Integer)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    before: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    # Only the server writes these resource identities and revision guards.
    checkpoint: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class Novel(Base):
    __tablename__ = "novels"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(512), default="未命名作品")
    background: Mapped[str] = mapped_column(Text, default="")
    genre: Mapped[str] = mapped_column(String(128), default="")
    writing_style: Mapped[str] = mapped_column(Text, default="")
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )

    owner: Mapped["User"] = relationship("User", back_populates="novels")
    chapters: Mapped[list["Chapter"]] = relationship(
        "Chapter",
        back_populates="novel",
        cascade="all, delete-orphan",
        order_by="Chapter.sort_order",
    )
    import_receipts: Mapped[list["ManuscriptImport"]] = relationship(cascade="all, delete-orphan")
    memories: Mapped[list["StoryMemory"]] = relationship(cascade="all, delete-orphan")
    memory_extractions: Mapped[list["MemoryExtraction"]] = relationship(cascade="all, delete-orphan")
    characters: Mapped[list["Character"]] = relationship(
        "Character", back_populates="novel", cascade="all, delete-orphan"
    )
    memos: Mapped[list["NovelMemo"]] = relationship(
        "NovelMemo", back_populates="novel", cascade="all, delete-orphan"
    )


class ManuscriptImport(Base):
    __tablename__ = "manuscript_imports"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"))
    fingerprint: Mapped[str] = mapped_column(String(64))


class Chapter(Base):
    __tablename__ = "chapters"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(512), default="")
    summary: Mapped[str] = mapped_column(Text, default="")
    content: Mapped[str] = mapped_column(Text, default="")
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )

    novel: Mapped["Novel"] = relationship("Novel", back_populates="chapters")
    volume: Mapped[str] = mapped_column(String(120), default="", server_default="")
    needs_revision: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())

    @property
    def revision(self) -> str:
        data = json.dumps([self.title, self.summary, self.content], ensure_ascii=False).encode()
        return hashlib.sha256(data).hexdigest()

    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    references: Mapped[list["ChapterReference"]] = relationship(cascade="all, delete-orphan")
    versions: Mapped[list["ChapterVersion"]] = relationship(
        "ChapterVersion", back_populates="chapter", cascade="all, delete-orphan"
    )


class ChapterReference(Base):
    __tablename__ = "chapter_references"
    chapter_id: Mapped[int] = mapped_column(ForeignKey("chapters.id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8), primary_key=True)
    source_id: Mapped[int] = mapped_column(Integer, primary_key=True)


class ChapterAnnotation(Base):
    __tablename__ = "chapter_annotations"

    id: Mapped[int] = mapped_column(primary_key=True)
    chapter_id: Mapped[int] = mapped_column(ForeignKey("chapters.id", ondelete="CASCADE"), index=True)
    quote: Mapped[str] = mapped_column(Text)
    start: Mapped[int] = mapped_column(Integer)
    prefix: Mapped[str] = mapped_column(Text, default="")
    suffix: Mapped[str] = mapped_column(Text, default="")
    note: Mapped[str] = mapped_column(Text)
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)


class ChapterVersion(Base):
    __tablename__ = "chapter_versions"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    chapter_id: Mapped[int] = mapped_column(ForeignKey("chapters.id", ondelete="CASCADE"), index=True)
    version_number: Mapped[int] = mapped_column(Integer, default=1)
    title: Mapped[str] = mapped_column(String(512), default="")
    summary: Mapped[str] = mapped_column(Text, default="")
    content: Mapped[str] = mapped_column(Text, default="")
    change_type: Mapped[str] = mapped_column(String(32), default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

    chapter: Mapped["Chapter"] = relationship("Chapter", back_populates="versions")


class Character(Base):
    __tablename__ = "characters"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(256))
    profile: Mapped[str] = mapped_column(Text, default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )

    novel: Mapped["Novel"] = relationship("Novel", back_populates="characters")


class NovelMemo(Base):
    __tablename__ = "novel_memos"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(512), default="")
    body: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )

    novel: Mapped["Novel"] = relationship("Novel", back_populates="memos")


class StoryMemory(Base):
    __tablename__ = "story_memories"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"), index=True)
    layer: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(120))
    content: Mapped[str] = mapped_column(Text)
    volume: Mapped[str] = mapped_column(String(120), default="")
    status: Mapped[str] = mapped_column(String(16), default="pending")
    # Keep missing chapter IDs and their identities as tombstones. A cascade would
    # lose author notes, and SET NULL could make a restricted note public.
    source_chapter_id: Mapped[int | None] = mapped_column(Integer)
    source_created_at: Mapped[datetime | None] = mapped_column(DateTime)
    source_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    source_revision: Mapped[str | None] = mapped_column(String(64))
    secret: Mapped[bool] = mapped_column(Boolean, default=False)
    reveal_chapter_id: Mapped[int | None] = mapped_column(Integer)
    reveal_created_at: Mapped[datetime | None] = mapped_column(DateTime)
    extraction_key: Mapped[str | None] = mapped_column(String(64), index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )


class MemoryExtraction(Base):
    """One short-lived claim or completed receipt per chapter version, even for empty results."""
    __tablename__ = "memory_extractions"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"), index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime)
    completed: Mapped[bool] = mapped_column(Boolean, default=False)


class LLMUsageEvent(Base):
    __tablename__ = "llm_usage_events"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(64), default="")
    source: Mapped[str] = mapped_column(String(16), default="builtin")
    action: Mapped[str] = mapped_column(String(128), default="")
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0)
    billing_credits: Mapped[int | None] = mapped_column(Integer, nullable=True)
    model: Mapped[str | None] = mapped_column(String(256), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    user: Mapped["User"] = relationship("User", back_populates="llm_usage_events")


class BackgroundTask(Base):
    __tablename__ = "background_tasks"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    novel_id: Mapped[int] = mapped_column(ForeignKey("novels.id", ondelete="CASCADE"), index=True)
    
    task_type: Mapped[str] = mapped_column(String(32), default="single_chapter")
    status: Mapped[str] = mapped_column(String(32), default="pending")
    
    title: Mapped[str | None] = mapped_column(String(512), nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    
    request_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    batch_plan_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    batch_count: Mapped[int] = mapped_column(Integer, default=1)
    current_index: Mapped[int] = mapped_column(Integer, default=0)
    completed_count: Mapped[int] = mapped_column(Integer, default=0)
    
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    progress_message: Mapped[str | None] = mapped_column(String(512), nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    
    total_tokens: Mapped[int] = mapped_column(Integer, default=0)
    
    novel: Mapped["Novel"] = relationship("Novel")
    task_items: Mapped[list["TaskItem"]] = relationship(
        "TaskItem", 
        back_populates="background_task", 
        cascade="all, delete-orphan",
        order_by="TaskItem.sort_order"
    )


    @property
    def novel_title(self) -> str:
        return self.novel.title if self.novel else ""

    @property
    def preview_only(self) -> bool:
        try:
            request = json.loads(self.request_json or "{}")
        except (ValueError, TypeError):
            return False
        return isinstance(request, dict) and request.get("preview_only") is True

    @property
    def retryable(self) -> bool:
        return bool(self.request_json) and self.status in ("failed", "cancelled")


class TaskItem(Base):
    __tablename__ = "task_items"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    background_task_id: Mapped[int] = mapped_column(ForeignKey("background_tasks.id", ondelete="CASCADE"), index=True)
    chapter_id: Mapped[int | None] = mapped_column(ForeignKey("chapters.id", ondelete="SET NULL"), nullable=True, index=True)
    
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(32), default="pending")
    
    title: Mapped[str | None] = mapped_column(String(512), nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    generated_title: Mapped[str | None] = mapped_column(String(512), nullable=True)
    generated_content: Mapped[str | None] = mapped_column(Text, nullable=True)
    
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    
    background_task: Mapped["BackgroundTask"] = relationship("BackgroundTask", back_populates="task_items")
    chapter: Mapped["Chapter | None"] = relationship("Chapter")


class TokenQuotaChange(Base):
    __tablename__ = "token_quota_changes"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    admin_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    
    old_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    new_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class AdminLog(Base):
    __tablename__ = "admin_logs"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    admin_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    target_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    
    action: Mapped[str] = mapped_column(String(64))
    resource_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    resource_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    details: Mapped[str | None] = mapped_column(Text, nullable=True)
    
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(512), nullable=True)
    
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class PaymentOrder(Base):
    __tablename__ = "payment_orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    out_trade_no: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    request_key: Mapped[str] = mapped_column(String(100), unique=True)
    package_id: Mapped[str] = mapped_column(String(64))
    subject: Mapped[str] = mapped_column(String(128))
    amount_cents: Mapped[int] = mapped_column(Integer)
    credits: Mapped[int] = mapped_column(Integer)
    remaining_credits: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(32), default="pending", index=True)
    trade_no: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    refund_no: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    refund_requested_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    app_id: Mapped[str] = mapped_column(String(64))
    seller_id: Mapped[str] = mapped_column(String(64))
    sandbox: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    refunded_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class CreditLedger(Base):
    __tablename__ = "credit_ledger"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    event_key: Mapped[str] = mapped_column(String(100), unique=True)
    kind: Mapped[str] = mapped_column(String(32))
    amount: Mapped[int] = mapped_column(Integer)
    order_id: Mapped[int | None] = mapped_column(ForeignKey("payment_orders.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))


class PaymentNotification(Base):
    __tablename__ = "payment_notifications"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("payment_orders.id"), index=True)
    notify_id: Mapped[str] = mapped_column(String(128))
    trade_no: Mapped[str] = mapped_column(String(64))
    trade_status: Mapped[str] = mapped_column(String(32))
    event_type: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))


class TokenReservation(Base):
    __tablename__ = "token_reservations"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(32), default="active", index=True)
    provider: Mapped[str] = mapped_column(String(64))
    model: Mapped[str] = mapped_column(String(256))
    action: Mapped[str] = mapped_column(String(128))
    input_rate: Mapped[str] = mapped_column(String(32))
    output_rate: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
