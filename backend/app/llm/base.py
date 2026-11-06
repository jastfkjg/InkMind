from abc import ABC, abstractmethod
from collections.abc import Iterator

from app.generation_limits import DEFAULT_WORD_COUNT


def calc_max_tokens_from_word_count(word_count: int | None, *, language: str = "zh") -> int:
    # Generation entry points validate the target. This estimator also serves
    # revisions of existing longer chapters, so retain its generic output cap.
    target = word_count if word_count and word_count > 0 else DEFAULT_WORD_COUNT
    ratio = 1.8 if language == "zh" else 1.5
    # Allow the requested +/-10% prose tolerance and reserve JSON/title space.
    tokens = int(target * ratio * 1.1) + 512
    tokens = max(tokens, 2048)
    tokens = min(tokens, 32768)
    return tokens


class LLMProvider(ABC):
    def check_connection(self) -> None:
        """Read provider metadata without generating text or recording token usage."""
        raise NotImplementedError

    def list_models(self) -> list[str]:
        raise NotImplementedError

    def test_model(self) -> tuple[int, int]:
        """Make one bounded request; return input/output usage without exposing output."""
        raise NotImplementedError

    @abstractmethod
    def stream_complete(
        self, system: str, user: str, *, max_tokens: int | None = None
    ) -> Iterator[str]:
        pass

    def complete(
        self, system: str, user: str, *, max_tokens: int | None = None
    ) -> str:
        return "".join(self.stream_complete(system, user, max_tokens=max_tokens)).strip()
