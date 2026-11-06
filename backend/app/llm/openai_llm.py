from collections.abc import Iterator

from openai import APIConnectionError, APIError, APITimeoutError, OpenAI, RateLimitError

from app.config import settings
from app.llm.base import LLMProvider
from app.llm.chapter_output import check_completion_reason
from app.llm.llm_errors import LLMRequestError, wrap_openai_error


class OpenAICompatibleLLM(LLMProvider):
    """任意 OpenAI 兼容 Chat Completions API（官方 OpenAI、Azure、DeepSeek、DashScope 等）。"""
    supports_authoritative_usage = True

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str | None,
        model: str,
        send_temperature: bool = True,
        timeout: float = 120.0,
    ) -> None:
        kwargs: dict = {"api_key": api_key, "timeout": timeout}
        if base_url:
            kwargs["base_url"] = base_url
        self._client = OpenAI(**kwargs)
        self._model = model
        self._send_temperature = send_temperature

    def list_models(self) -> list[str]:
        page = self._client.with_options(timeout=15.0, max_retries=0).models.list()
        return sorted({item.id for item in page.data})

    def test_model(self) -> tuple[int, int]:
        limit = "max_completion_tokens" if self._model.lower().startswith(("o1", "o3", "o4", "gpt-5")) else "max_tokens"
        response = self._client.with_options(timeout=30.0, max_retries=0).chat.completions.create(
            model=self._model, messages=[{"role": "user", "content": "Reply OK."}], **{limit: 32},
        )
        usage = response.usage
        self.last_usage = (usage.prompt_tokens, usage.completion_tokens) if usage else None
        if usage:
            return usage.prompt_tokens, usage.completion_tokens
        from app.llm.token_counter import count_tokens
        output = "".join(choice.message.content or "" for choice in response.choices)
        return count_tokens("Reply OK.", "openai"), count_tokens(output, "openai")

    def check_connection(self) -> None:
        self._client.with_options(timeout=15.0, max_retries=0).models.list()

    def _chat_temperature(self) -> float | None:
        if not self._send_temperature:
            return None
        return 0.85

    def stream_complete(self, system: str, user: str, *, max_tokens: int | None = None) -> Iterator[str]:
        self.last_usage = None
        payload: dict = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "stream": True,
        }
        t = self._chat_temperature()
        if t is not None:
            payload["temperature"] = t
        if getattr(self, "_billing_require_usage", False) or getattr(self, "_budget_require_usage", False):
            payload["stream_options"] = {"include_usage": True}
        if max_tokens is not None:
            if self._model.lower().startswith(("o1", "o3", "o4", "gpt-5")):
                payload["max_completion_tokens"] = max_tokens
            else:
                payload["max_tokens"] = max_tokens
        try:
            stream = self._client.chat.completions.create(**payload)
        except (APIError, APIConnectionError, APITimeoutError, RateLimitError) as e:
            raise wrap_openai_error(e) from e
        except Exception as e:
            raise LLMRequestError(str(e) or "OpenAI 兼容接口请求失败") from e

        finish_reason: str | None = None
        try:
            for chunk in stream:
                if chunk.usage:
                    self.last_usage = (chunk.usage.prompt_tokens, chunk.usage.completion_tokens)
                choice = chunk.choices[0] if chunk.choices else None
                if choice and choice.finish_reason is not None:
                    finish_reason = choice.finish_reason
                if choice and choice.delta.content:
                    yield choice.delta.content
            # Usage may arrive after the terminal choice, so validate only once
            # the stream has drained. Failed drafts still have measurable usage.
            check_completion_reason(finish_reason, provider="openai")
        finally:
            stream.close()


class OpenAILLM(OpenAICompatibleLLM):
    def __init__(self, model: str | None = None) -> None:
        super().__init__(
            api_key=settings.openai_api_key or "",
            base_url=settings.openai_base_url,
            model=model or settings.openai_model,
            send_temperature=settings.openai_send_temperature,
            timeout=settings.openai_timeout,
        )


class QwenLLM(OpenAICompatibleLLM):
    def __init__(self, model: str | None = None) -> None:
        super().__init__(
            api_key=settings.qwen_api_key or "",
            base_url=settings.qwen_base_url,
            model=model or settings.qwen_model,
            send_temperature=settings.qwen_send_temperature,
            timeout=settings.qwen_timeout,
        )


class DeepSeekLLM(OpenAICompatibleLLM):
    def __init__(self, model: str | None = None) -> None:
        super().__init__(
            api_key=settings.deepseek_api_key or "",
            base_url=settings.deepseek_base_url,
            model=model or settings.deepseek_model,
            send_temperature=settings.deepseek_send_temperature,
            timeout=settings.deepseek_timeout,
        )


class MiniMaxLLM(OpenAICompatibleLLM):
    def __init__(self, model: str | None = None) -> None:
        super().__init__(
            api_key=settings.minimax_api_key or "",
            base_url=settings.minimax_base_url,
            model=model or settings.minimax_model,
            send_temperature=settings.minimax_send_temperature,
            timeout=settings.minimax_timeout,
        )


class KimiLLM(OpenAICompatibleLLM):
    def __init__(self, model: str | None = None) -> None:
        super().__init__(
            api_key=settings.moonshot_api_key or "",
            base_url=settings.moonshot_base_url,
            model=model or settings.moonshot_model,
            send_temperature=settings.moonshot_send_temperature,
            timeout=settings.moonshot_timeout,
        )

    def _chat_temperature(self) -> float | None:
        if not self._send_temperature:
            return None
        if self._model.lower().startswith("kimi-k2"):
            return 1.0
        return 0.85
