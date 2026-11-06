"""Budgets span model calls, SDK orchestration and queued generation tasks."""
import asyncio
import json
from unittest.mock import patch

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agent.task_queue import AgentTaskQueue
from app.llm import agent_billing_proxy as proxy
from app.llm.metered_llm import LLMUsageAccumulator
from app.llm.task_budget import (
    TaskTokenBudget, TaskTokenBudgetExceeded, get_session_budget,
    start_session_budget, remove_session_budget,
)
from test_billing_metering import fixture, metered, Vendor


def test_budget_preflights_before_model_and_shares_across_calls(fixture):
    db, user, _ = fixture
    user.max_tokens_per_task = 1040
    db.commit()
    accumulator = LLMUsageAccumulator(db, user.id, 'anthropic', 'task')
    vendor = Vendor()
    llm = metered(db, user, vendor, accumulator=accumulator)
    assert llm.complete('s', 'u', max_tokens=10) == 'partial complete'
    assert accumulator.budget.used == 12
    with pytest.raises(TaskTokenBudgetExceeded, match='预算不足'):
        metered(db, user, vendor, accumulator=accumulator).complete('s', 'u', max_tokens=10)
    assert vendor.calls == 1


def test_unknown_usage_and_cancellation_do_not_refund_task_budget(fixture):
    db, user, _ = fixture
    accumulator = LLMUsageAccumulator(db, user.id, 'anthropic', 'task')
    stream = metered(db, user, accumulator=accumulator).stream_complete('s', 'u', max_tokens=10)
    next(stream)
    stream.close()
    assert accumulator.budget.used == 1037
    assert accumulator.budget.reserved == 0


def test_known_truncated_usage_is_accounted_and_charged(fixture):
    db, user, _ = fixture
    class Truncated(Vendor):
        def stream_complete(self, *args, **kwargs):
            yield 'partial'
            self.last_usage = (5, 7)
            raise ValueError('truncated')
    accumulator = LLMUsageAccumulator(db, user.id, 'anthropic', 'task')
    with pytest.raises(ValueError, match='truncated'):
        metered(db, user, Truncated(), accumulator=accumulator).complete('s', 'u', max_tokens=10)
    db.refresh(user)
    assert user.token_quota_reserved == 0
    assert user.token_quota_used == 31
    assert accumulator.budget.used == 12


def test_reservations_prevent_parallel_overspend():
    budget = TaskTokenBudget(100)
    first, _ = budget.reserve(10, 60)
    with pytest.raises(TaskTokenBudgetExceeded):
        budget.reserve(10, 30)
    budget.settle(first, (10, 20))
    second, limit = budget.reserve(10, 80, cap_output=True)
    assert limit == 60
    budget.settle(second, None)
    assert budget.used == 100 and budget.reserved == 0


def test_sdk_and_prose_share_budget_with_custom_keys(fixture, monkeypatch):
    db, user, _ = fixture
    budget = start_session_budget('budget-sdk', 5000)
    config = proxy.register('budget-sdk', user.id, {
        'api_key': 'test-key', 'base_url': 'https://vendor.invalid',
        'model': 'custom-model', 'source': 'custom',
    })
    calls = []
    real_client = httpx.AsyncClient
    def upstream(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert 0 < payload['max_tokens'] < 5000
        return httpx.Response(200, json={'usage': {'input_tokens': 20, 'output_tokens': 30}, 'content': []})
    monkeypatch.setattr(proxy.httpx, 'AsyncClient', lambda **kw: real_client(transport=httpx.MockTransport(upstream), **kw))
    app = FastAPI(); app.include_router(proxy.router)
    try:
        with TestClient(app) as client:
            payload = {'model': 'custom-model', 'max_tokens': 32000, 'stream': False, 'messages': []}
            response = client.post('/billing/agent-proxy/v1/messages', json=payload, headers={'x-api-key': config['api_key']})
            assert response.status_code == 200
            assert budget.used == 50
            reservation, _ = budget.reserve(100, 4800)
            response = client.post('/billing/agent-proxy/v1/messages', json=payload, headers={'x-api-key': config['api_key']})
            assert response.status_code == 400 and len(calls) == 1
            budget.settle(reservation, (100, 200))
        db.refresh(user)
        assert user.token_quota_used == 0  # A task budget never charges custom-key credits.
    finally:
        proxy.unregister('budget-sdk')
        remove_session_budget('budget-sdk')


def test_queued_task_keeps_its_caller_handler_and_budget():
    async def exercise():
        queue = AgentTaskQueue()
        async def first(task): return {'owner': 'first'}
        async def second(task): return {'owner': 'second'}
        queue.register_handler('generate_chapter', first, caller_id='a')
        queue.register_handler('generate_chapter', second, caller_id='b')
        original = start_session_budget('a', 1000)
        task_id = await queue.submit('generate_chapter', {}, caller_id='a')
        queue.register_handler('generate_chapter', second, caller_id='a')
        start_session_budget('a', 2000)
        task = await queue.poll(task_id)
        assert task.budget is original
        assert await task.handler(task) == {'owner': 'first'}
        queue.unregister_caller('a')
        with pytest.raises(ValueError, match='未注册'):
            await queue.submit('generate_chapter', {}, caller_id='a')
        remove_session_budget('a')
    asyncio.run(exercise())
