"""Background-task identity, not a worker attempt, owns its durable token budget."""
import json

from sqlalchemy.orm import Session

from app.llm.metered_llm import LLMUsageAccumulator
from app.llm.task_budget import TaskTokenBudgetExceeded
from app.models import BackgroundTask, User
from app.services.task_manager import _restore_background_task_budget
from test_context_and_chapters import DatabaseCase


class BackgroundBudgetTests(DatabaseCase):
    def create_task(self):
        self.user.max_tokens_per_task = 1000
        task = BackgroundTask(
            user_id=self.user.id, novel_id=self.novel.id, task_type='batch_chapters',
            request_json=json.dumps({'total_summary': '概要', 'chapter_count': 3, 'word_count': 4000}),
        )
        self.db.add(task)
        self.db.commit()
        return task

    def test_retry_recreates_accumulator_without_resetting_budget(self):
        task = self.create_task()
        accumulator = LLMUsageAccumulator(self.db, self.user.id, 'custom', 'batch')
        accumulator.budget = _restore_background_task_budget(self.db, task, self.user)
        reservation, _ = accumulator.budget.reserve(100, 700)
        accumulator.budget.settle(reservation, (100, 600))
        task_id, user_id = task.id, self.user.id
        self.user.max_tokens_per_task = 50000
        self.db.commit()

        with Session(self.engine) as retry_db:
            retry_task = retry_db.get(BackgroundTask, task_id)
            retry_user = retry_db.get(User, user_id)
            retry = LLMUsageAccumulator(retry_db, user_id, 'custom', 'batch')
            retry.budget = _restore_background_task_budget(retry_db, retry_task, retry_user)
            self.assertEqual((retry.budget.limit, retry.budget.used), (1000, 700))
            with self.assertRaises(TaskTokenBudgetExceeded):
                retry.budget.reserve(100, 201)
            request = json.loads(retry_task.request_json)
            self.assertEqual(request['chapter_count'], 3)
            self.assertEqual(request['word_count'], 4000)

        other = self.create_task()
        self.assertEqual(_restore_background_task_budget(self.db, other, self.user).used, 0)

    def test_inflight_reservation_survives_process_restart(self):
        task = self.create_task()
        budget = _restore_background_task_budget(self.db, task, self.user)
        budget.reserve(100, 700)  # Simulate termination before settle.
        task_id, user_id = task.id, self.user.id
        with Session(self.engine) as restarted_db:
            restored = _restore_background_task_budget(
                restarted_db, restarted_db.get(BackgroundTask, task_id), restarted_db.get(User, user_id),
            )
            self.assertEqual((restored.used, restored.reserved), (800, 0))
            with self.assertRaises(TaskTokenBudgetExceeded):
                restored.reserve(100, 101)
            stored = json.loads(restarted_db.get(BackgroundTask, task_id).request_json)['_token_budget']
            self.assertEqual(stored, {'limit': 1000, 'used': 800, 'reserved': 0})

    def test_invalid_budget_cannot_silently_reset(self):
        task = self.create_task()
        task.request_json = json.dumps({'_token_budget': {'limit': 1000, 'used': -1, 'reserved': 0}})
        self.db.commit()
        with self.assertRaisesRegex(ValueError, '无法读取'):
            _restore_background_task_budget(self.db, task, self.user)

    def test_preexisting_recorded_usage_is_preserved(self):
        task = self.create_task()
        task.total_tokens = 900
        self.db.commit()
        budget = _restore_background_task_budget(self.db, task, self.user)
        self.assertEqual(budget.used, 900)
        with self.assertRaises(TaskTokenBudgetExceeded):
            budget.reserve(100, 1)

    def test_legacy_task_remains_non_retryable(self):
        task = self.create_task()
        task.request_json = None
        task.status = 'failed'
        self.db.commit()
        budget = _restore_background_task_budget(self.db, task, self.user)
        reservation, _ = budget.reserve(100, 200)
        budget.settle(reservation, (100, 100))
        self.assertIsNone(task.request_json)
        self.assertFalse(task.retryable)
