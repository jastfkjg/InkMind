"""Per-operation Token budget, independent of billable credits.

Reserve before contacting a model. Unknown/cancelled requests retain their
reservation so retries cannot spend the same budget twice.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from threading import Lock
from collections.abc import Callable


class TaskTokenBudgetExceeded(ValueError):
    pass


@dataclass
class TaskTokenBudget:
    limit: int = 50000
    used: int = 0
    reserved: int = 0
    on_change: Callable[[int, int], None] | None = field(default=None, repr=False)
    _lock: Lock = field(default_factory=Lock, repr=False)

    def reserve(self, input_tokens: int, output_tokens: int, *, cap_output: bool = False) -> tuple[int, int]:
        with self._lock:
            available = self.limit - self.used - self.reserved - input_tokens
            if cap_output:
                output_tokens = min(output_tokens, available)
            if output_tokens <= 0 or available < output_tokens:
                raise TaskTokenBudgetExceeded(
                    f"本次任务 Token 预算不足（上限 {self.limit}，已用/预留 {self.used + self.reserved}）。"
                    "请缩短上下文、减少批量章节数，或在 AI 设置中提高单次任务 Token 上限后重新提交。"
                )
            amount = input_tokens + output_tokens
            self.reserved += amount
            if self.on_change is not None:
                self.on_change(self.used, self.reserved)
            return amount, output_tokens

    def settle(self, reservation: int, usage: tuple[int, int] | None) -> None:
        with self._lock:
            self.reserved -= reservation
            # Missing usage is conservatively charged at its full reservation.
            self.used += sum(usage) if usage is not None else reservation
            if self.on_change is not None:
                self.on_change(self.used, self.reserved)


def input_token_upper_bound(text: str) -> int:
    # Byte count is a conservative ordinary-text bound; include protocol framing.
    return len(text.encode("utf-8")) + 1024


_session_budgets: dict[str, TaskTokenBudget] = {}


def get_session_budget(session_id: str | None) -> TaskTokenBudget | None:
    return _session_budgets.get(session_id or "")


def start_session_budget(session_id: str, limit: int) -> TaskTokenBudget:
    budget = TaskTokenBudget(limit)
    _session_budgets[session_id] = budget
    return budget


def remove_session_budget(session_id: str) -> None:
    _session_budgets.pop(session_id, None)
