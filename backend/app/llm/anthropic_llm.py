import anthropic
from collections.abc import Iterator

from app.config import settings
from app.llm.anthropic_auth import resolve_claude_auth_mode
from app.llm.base import LLMProvider
from app.llm.chapter_output import check_completion_reason
from app.llm.llm_errors import LLMRequestError, wrap_anthropic_error


class AnthropicLLM(LLMProvider):
    supports_authoritative_usage = True
    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        auth_mode: str | None = None,
    ) -> None:
        credential = api_key or settings.anthropic_api_key
        effective_base_url = base_url or settings.anthropic_base_url
        client_kwargs: dict = {}
        if resolve_claude_auth_mode(effective_base_url, auth_mode) == "auth_token":
            client_kwargs["auth_token"] = credential
        else:
            client_kwargs["api_key"] = credential
        if effective_base_url:
            client_kwargs["base_url"] = effective_base_url
        self._client = anthropic.Anthropic(**client_kwargs)
        self._model = model or settings.anthropic_model

    def list_models(self) -> list[str]:
        page = self._client.with_options(timeout=15.0, max_retries=0).models.list()
        return sorted({item.id for item in page.data})

    def test_model(self) -> tuple[int, int]:
        response = self._client.with_options(timeout=30.0, max_retries=0).messages.create(
            model=self._model, max_tokens=32, messages=[{"role": "user", "content": "Reply OK."}],
        )
        usage = response.usage
        self.last_usage = (usage.input_tokens + (getattr(usage, "cache_read_input_tokens", 0) or 0)
                           + (getattr(usage, "cache_creation_input_tokens", 0) or 0), usage.output_tokens)
        return response.usage.input_tokens, response.usage.output_tokens

    def check_connection(self) -> None:
        self._client.with_options(timeout=15.0, max_retries=0).models.list()

    def stream_complete(self, system: str, user: str, *, max_tokens: int | None = None) -> Iterator[str]:
        self.last_usage = None
        effective_max = max_tokens or 8192
        try:
            with self._client.messages.stream(
                model=self._model,
                max_tokens=effective_max,
                system=system,
                messages=[{"role": "user", "content": user}],
            ) as stream:
                for text in stream.text_stream:
                    if text:
                        yield text
                message = stream.get_final_message()
                usage = message.usage
                self.last_usage = (usage.input_tokens + (getattr(usage, "cache_read_input_tokens", 0) or 0)
                                   + (getattr(usage, "cache_creation_input_tokens", 0) or 0), usage.output_tokens)
                check_completion_reason(message.stop_reason, provider="anthropic")
        except LLMRequestError:
            raise
        except anthropic.APIError as e:
            raise wrap_anthropic_error(e) from e
        except Exception as e:
            raise LLMRequestError(str(e) or "Anthropic 请求失败") from e
