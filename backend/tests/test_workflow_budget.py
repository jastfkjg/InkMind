"""Workflow retries and phase transitions must not reset the task budget."""
import json

import pytest

from app.llm.metered_llm import MeteredLLM
from app.llm.task_budget import TaskTokenBudgetExceeded
from app.models import Novel
from app.routers import workflow
from app.workflow.base import WorkflowPhaseType, WorkflowStatus
from test_billing_metering import fixture, Vendor


def test_workflow_phases_and_retries_share_budget_but_new_workflow_is_independent(fixture, monkeypatch):
    db, user, _ = fixture
    user.max_tokens_per_task = 1040
    novel = Novel(user_id=user.id, title="预算测试")
    db.add(novel)
    db.commit()
    vendor = Vendor()

    def resolve(user, provider, *, db, action, budget=None):
        return MeteredLLM(vendor, db, user.id, provider="anthropic", action=action,
                          source="custom", budget=budget)

    monkeypatch.setattr(workflow, "resolve_llm_for_user", resolve)
    monkeypatch.setattr(workflow, "has_generation_configuration", lambda *args: True)
    monkeypatch.setattr(workflow, "_active_workflows", {})

    def create():
        result = workflow.create_workflow(
            novel.id, workflow.CreateWorkflowRequest(target_chapter=1), user, db, "zh"
        )
        return workflow._load_workflow_state(result["workflow_id"])

    state = create()
    first = workflow._get_workflow_engine(db, user, novel, "zh", state)
    assert first._llm.complete("s", "u", max_tokens=10) == "partial complete"
    state.current_phase = WorkflowPhaseType.CHAPTER_CONTENT

    # Changing settings or retrying a failed/completed workflow cannot refill it.
    user.max_tokens_per_task = 2000
    for status in (WorkflowStatus.PENDING, WorkflowStatus.FAILED, WorkflowStatus.COMPLETED):
        state.status = status
        next_engine = workflow._get_workflow_engine(db, user, novel, "zh", state)
        with pytest.raises(TaskTokenBudgetExceeded, match="预算不足"):
            next_engine._llm.complete("s", "u", max_tokens=10)
    assert vendor.calls == 1

    second_state = create()
    second = workflow._get_workflow_engine(db, user, novel, "zh", second_state)
    assert second._llm.complete("s", "u", max_tokens=10) == "partial complete"
    assert vendor.calls == 2
    assert workflow._get_workflow_budget(state, user).limit == 1040
    assert workflow._get_workflow_budget(second_state, user).limit == 2000

    # Runtime locks/budgets must never leak into model context or state JSON.
    serialized = json.dumps(state.to_dict(), ensure_ascii=False)
    assert "_token_budget" not in serialized
    assert "budget" not in state.context
