"""Offline checks for complete drafts and terminal provider stream events."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.llm.anthropic_llm import AnthropicLLM
from app.llm.base import calc_max_tokens_from_word_count
from app.llm.chapter_output import parse_chapter_generation_json
from app.llm.llm_errors import LLMRequestError
from app.llm.openai_llm import OpenAICompatibleLLM


@pytest.mark.parametrize("raw", [
    "", "  \n", '{"body":"未完成', '```json\n{"body":"完整正文"}',
    '```json\n{"body":"未完成\n```', '{"body":null}', '{"body":123}',
    '{"body":"  "}', '{"title":"无正文"}', '[]', '"正文"',
    '{"body":"正文","title":123}', '{"body":"正文","reasoning":"额外推理"}',
])
def test_invalid_draft_is_never_accepted_as_prose(raw: str) -> None:
    with pytest.raises(ValueError):
        parse_chapter_generation_json(raw, need_title=True)


def test_complete_drafts_and_legacy_prose() -> None:
    assert parse_chapter_generation_json('```json\n{"body":" 正文 ","title":" 标题 "}\n```', need_title=True) == ("标题", "正文")
    assert parse_chapter_generation_json('{"body":"正文"}', need_title=True) == ("", "正文")
    assert parse_chapter_generation_json('{"body":"正文","title":"标题"}', need_title=False) == ("", "正文")
    assert parse_chapter_generation_json("正常正文。", need_title=False) == ("", "正常正文。")


def _openai_provider(reason: str | None) -> tuple[OpenAICompatibleLLM, MagicMock]:
    provider = object.__new__(OpenAICompatibleLLM)
    provider._model = "fixture-model"
    provider._send_temperature = False
    provider._budget_require_usage = True
    provider._client = MagicMock()
    stream = MagicMock()
    stream.__iter__.return_value = iter([
        SimpleNamespace(usage=None, choices=[SimpleNamespace(
            finish_reason=None, delta=SimpleNamespace(content='{"body":"正文"}'))]),
        SimpleNamespace(usage=None, choices=[SimpleNamespace(
            finish_reason=reason, delta=SimpleNamespace(content=None))]),
        SimpleNamespace(usage=SimpleNamespace(prompt_tokens=12, completion_tokens=18), choices=[]),
    ])
    provider._client.chat.completions.create.return_value = stream
    return provider, stream


@pytest.mark.parametrize("reason", ["length", "content_filter", "tool_calls", None])
def test_openai_rejects_incomplete_output_but_retains_usage_and_closes(reason: str | None) -> None:
    provider, stream = _openai_provider(reason)
    with pytest.raises(LLMRequestError):
        provider.complete("system", "task", max_tokens=100)
    assert provider.last_usage == (12, 18)
    stream.close.assert_called_once()


def test_openai_normal_finish_and_usage_request() -> None:
    provider, stream = _openai_provider("stop")
    assert provider.complete("system", "task", max_tokens=100) == '{"body":"正文"}'
    assert provider.last_usage == (12, 18)
    assert provider._client.chat.completions.create.call_args.kwargs["stream_options"] == {"include_usage": True}
    stream.close.assert_called_once()


def test_cancelled_openai_stream_closes_connection() -> None:
    provider, stream = _openai_provider("stop")
    iterator = provider.stream_complete("system", "task", max_tokens=100)
    next(iterator)
    iterator.close()
    stream.close.assert_called_once()


def _anthropic_provider(reason: str | None) -> tuple[AnthropicLLM, MagicMock]:
    provider = object.__new__(AnthropicLLM)
    provider._model = "fixture-model"
    provider._client = MagicMock()
    manager = provider._client.messages.stream.return_value
    stream = manager.__enter__.return_value
    stream.text_stream = iter(['{"body":"正文"}'])
    stream.get_final_message.return_value = SimpleNamespace(
        stop_reason=reason,
        usage=SimpleNamespace(input_tokens=12, output_tokens=18,
                              cache_read_input_tokens=3, cache_creation_input_tokens=2),
    )
    return provider, manager


@pytest.mark.parametrize("reason", ["max_tokens", "model_context_window_exceeded", "refusal", "pause_turn", None])
def test_anthropic_rejects_incomplete_output_and_retains_usage(reason: str | None) -> None:
    provider, manager = _anthropic_provider(reason)
    with pytest.raises(LLMRequestError):
        provider.complete("system", "task", max_tokens=100)
    assert provider.last_usage == (17, 18)
    manager.__exit__.assert_called_once()


def test_anthropic_normal_finish() -> None:
    provider, manager = _anthropic_provider("end_turn")
    assert provider.complete("system", "task", max_tokens=100) == '{"body":"正文"}'
    assert provider.last_usage == (17, 18)
    manager.__exit__.assert_called_once()


def test_output_allowance_includes_tolerance_and_json_space() -> None:
    assert calc_max_tokens_from_word_count(None) == calc_max_tokens_from_word_count(4000)
    for target in (1000, 3000, 4000, 5000):
        assert calc_max_tokens_from_word_count(target) >= target * 1.8 * 1.1
    assert calc_max_tokens_from_word_count(100000) == 32768
