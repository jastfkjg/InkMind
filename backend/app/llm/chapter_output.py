"""One validation boundary for chapter drafts from every generation entry point."""

from __future__ import annotations

import json
import re

from app.llm.llm_errors import LLMRequestError


def parse_chapter_generation_json(raw: str, *, need_title: bool) -> tuple[str, str]:
    """Return a validated (title, body), retaining legacy plain-prose support.

    A broken structured response is never treated as prose. A missing title is
    allowed because callers can generate it separately or retain a fixed title.
    """
    text = raw.strip()
    fenced = text.startswith("```")
    if fenced:
        match = re.fullmatch(r"```(?:json)?\s*\n?([\s\S]*?)\n?```", text)
        if not match:
            raise ValueError("生成结果格式不完整，请重试")
        text = match.group(1).strip()
    if not text:
        raise ValueError("生成结果缺少正文，请重试")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        if fenced or text.startswith(("{", "[", "`", '"')):
            raise ValueError("生成结果格式不完整，请重试") from exc
        return "", text
    if not isinstance(data, dict) or set(data) - {"body", "title"}:
        raise ValueError("生成结果格式不正确，请重试")
    if not isinstance(data.get("body"), str) or not data["body"].strip():
        raise ValueError("生成结果缺少正文，请重试")
    if "title" in data and not isinstance(data["title"], str):
        raise ValueError("生成结果标题格式不正确，请重试")
    return (data.get("title", "").strip() if need_title else "", data["body"].strip())


def check_completion_reason(reason: str | None, *, provider: str) -> None:
    """Require a normal terminal event before a streamed result can be saved."""
    if reason in {"length", "max_tokens", "model_context_window_exceeded"}:
        raise LLMRequestError("模型输出达到 Token 上限，内容可能被截断。请降低目标字数或调整生成预算后重试。")
    if reason in {"content_filter", "refusal"}:
        raise LLMRequestError("模型未能完成本次生成，请调整创作要求后重试。")
    expected = "end_turn" if provider == "anthropic" else "stop"
    if reason != expected:
        raise LLMRequestError("模型未返回完整的生成结束标记，请重试；本次内容未作为完整章节保存。")
