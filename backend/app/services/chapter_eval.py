"""当前章节正文的 AI 评估：弱点清单 + 去 AI 化分数。"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from typing import Any

from app.language import Language
from app.llm.base import LLMProvider
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models import Chapter, Character, Novel, NovelMemo
from app.prompts import get_prompt
from app.schemas.chapter import ChapterEvaluateIssue, ChapterEvaluateOut, ProofReference

_EVAL_BODY_MAX = 18000


def proofreading_references(db: Session, chapter: Chapter, content: str) -> list[ProofReference]:
    """Use bounded excerpts that an author can verify against this work."""
    previous = db.query(Chapter).filter(Chapter.novel_id == chapter.novel_id, or_(
        Chapter.sort_order < chapter.sort_order,
        (Chapter.sort_order == chapter.sort_order) & (Chapter.id < chapter.id),
    )).order_by(Chapter.sort_order.desc(), Chapter.id.desc()).limit(4)
    refs = [ProofReference(source=f"chapter-{row.id}", title=row.title, quote=row.content[-1400:]) for row in previous if row.content]
    people = db.query(Character).filter_by(novel_id=chapter.novel_id).order_by(Character.id)
    for person in people:
        if person.name and person.name in content:
            refs.append(ProofReference(source=f"person-{person.id}", title=person.name,
                                       quote="\n".join(filter(None, (person.profile, person.notes)))[:800]))
            if len(refs) >= 10:
                break
    notes = db.query(NovelMemo).filter_by(novel_id=chapter.novel_id).order_by(NovelMemo.updated_at.desc(), NovelMemo.id.desc()).limit(6)
    refs.extend(ProofReference(source=f"memo-{note.id}", title=note.title, quote=note.body[:800]) for note in notes if note.body)
    return refs


def _strip_code_fence(raw: str) -> str:
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.MULTILINE)
        s = re.sub(r"\s*```\s*$", "", s)
    return s.strip()


def build_evaluate_messages(
    novel: Novel,
    *,
    title: str,
    summary: str,
    content: str,
    language: Language = "zh",
) -> tuple[str, str]:
    body = (content or "").strip()
    clipped = body[:_EVAL_BODY_MAX] if len(body) > _EVAL_BODY_MAX else body
    
    system = get_prompt("evaluate_system", language)
    
    genre_display = novel.genre or get_prompt("common_unspecified", language)
    title_display = novel.title or get_prompt("common_none", language)
    chapter_title_display = title or get_prompt("common_none", language)
    summary_display = (summary or "").strip() or get_prompt("common_not_filled", language)
    content_display = clipped or get_prompt("common_none", language)
    
    user_msg = (
        get_prompt("evaluate_user_intro", language, genre=genre_display, title=title_display)
        + get_prompt("evaluate_user_chapter", language, chapter_title=chapter_title_display, chapter_summary=summary_display)
        + get_prompt("evaluate_user_content", language, content=content_display)
    )
    return system, user_msg


def stream_evaluate_tokens(
    llm: LLMProvider, novel: Novel, *, title: str, summary: str, content: str, language: Language = "zh",
    references: list[ProofReference] | None = None,
) -> Iterator[str]:
    system, user_msg = build_evaluate_messages(novel, title=title, summary=summary, content=content, language=language)
    if references:
        system += get_prompt("evaluate_references", language)
        user_msg += "\n" + json.dumps([ref.model_dump() for ref in references], ensure_ascii=False)
    yield from llm.stream_complete(system, user_msg)


def evaluate_chapter(
    llm: LLMProvider, novel: Novel, *, title: str, summary: str, content: str, language: Language = "zh"
) -> ChapterEvaluateOut:
    raw = "".join(stream_evaluate_tokens(llm, novel, title=title, summary=summary, content=content, language=language))
    return parse_evaluation_json(raw, content)


def parse_evaluation_json(raw: str, content: str = "", references: list[ProofReference] | None = None) -> ChapterEvaluateOut:
    text = _strip_code_fence(raw)
    data: Any
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError("模型返回内容无法解析为 JSON，请重试") from e

    if not isinstance(data, dict):
        raise ValueError("模型返回的评估格式不正确，请重试")

    raw_score = data.get("de_ai_score")
    if isinstance(raw_score, bool):
        score = 0
    elif isinstance(raw_score, (int, float)):
        score = int(round(float(raw_score)))
    else:
        try:
            score = int(float(str(raw_score).strip()))
        except (TypeError, ValueError):
            score = 0
    score = max(0, min(100, score))

    issues_out: list[ChapterEvaluateIssue] = []
    issues_raw = data.get("issues")
    if isinstance(issues_raw, list):
        for item in issues_raw:
            if not isinstance(item, dict):
                continue
            aspect = str(item.get("aspect") or item.get("point") or "").strip()
            detail = str(item.get("detail") or item.get("reason") or "").strip()
            if not aspect and not detail:
                continue
            if not aspect:
                aspect = "问题"
            if not detail:
                detail = "（未说明）"
            quote = item.get("quote")
            suggestion = item.get("suggestion")
            anchored = isinstance(quote, str) and bool(quote.strip()) and content.count(quote) == 1
            cited = item.get("reference")
            reference = None
            if isinstance(cited, dict):
                evidence = cited.get("quote")
                source = next((ref for ref in references or [] if ref.source == cited.get("source")), None)
                if not anchored or not source or not isinstance(evidence, str) or not evidence.strip() or evidence not in source.quote:
                    continue
                reference = source.model_copy(update={"quote": evidence})
            issues_out.append(ChapterEvaluateIssue(
                reference=reference,
                aspect=aspect[:800], detail=detail[:4000], quote=quote if anchored else "",
                suggestion=suggestion if anchored and isinstance(suggestion, str) and suggestion.strip() else "",
            ))

    return ChapterEvaluateOut(issues=issues_out, de_ai_score=score)


def partial_evaluation_issues(raw: str) -> list[dict[str, str]]:
    """Only publish complete issue objects from the root issues array."""
    text = _strip_code_fence(raw)
    decoder = json.JSONDecoder()
    pos = 0
    def whitespace(index: int) -> int:
        while index < len(text) and text[index].isspace():
            index += 1
        return index
    pos = whitespace(pos)
    if pos >= len(text) or text[pos] != '{':
        return []
    pos += 1
    try:
        while True:
            pos = whitespace(pos)
            key, pos = decoder.raw_decode(text, pos)
            pos = whitespace(pos)
            if text[pos] != ':':
                return []
            pos = whitespace(pos + 1)
            if key == 'issues' and text[pos] == '[':
                issues: list[dict[str, str]] = []
                pos += 1
                while True:
                    try:
                        item, pos = decoder.raw_decode(text, whitespace(pos))
                    except (ValueError, IndexError):
                        return issues
                    if isinstance(item, dict) and isinstance(item.get('aspect'), str) and isinstance(item.get('detail'), str):
                        issues.append({'aspect': item['aspect'], 'detail': item['detail']})
                    pos = whitespace(pos)
                    if pos >= len(text) or text[pos] != ',':
                        return issues
                    pos += 1
            _, pos = decoder.raw_decode(text, pos)
            pos = whitespace(pos)
            if text[pos] != ',':
                return []
            pos += 1
    except (ValueError, IndexError):
        return []
