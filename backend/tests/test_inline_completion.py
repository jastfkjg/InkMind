"""Inline suggestions exercise the HTTP route and usage metering without external calls."""

import json
from datetime import datetime, timezone
from typing import Iterator
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.llm.metered_llm import TokenQuotaExceededError
from app.models import ChapterVersion, LLMUsageEvent, User
from app.routers.inline_completion import router
from test_context_and_chapters import DatabaseCase, RecordingLLM


class SuggestionModel(RecordingLLM):
    def stream_complete(self, system: str, user: str, *, max_tokens: int | None = None) -> Iterator[str]:
        self.prompts.append(user)
        self.system = system
        self.limit = max_tokens
        yield "<thi"
        yield "nk>隐藏推理</think>\n"
        yield "风停了。\n额外输出。"
        self.last_usage = (34, 12)


class InlineCompletionTest(DatabaseCase):
    def setUp(self) -> None:
        super().setUp()
        app = FastAPI()
        app.include_router(router)

        def open_session() -> Iterator[Session]:
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_db] = open_session
        self.identity = self.user
        app.dependency_overrides[get_current_user] = lambda: self.identity
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.path = f"/novels/{self.novel.id}/chapters/{self.chapters[0].id}/inline-completion"
        self.model = SuggestionModel()
        self.config = self.enterContext(patch("app.routers.inline_completion.has_generation_configuration", return_value=True))
        self.llm = self.enterContext(patch("app.llm.providers.get_llm", return_value=self.model))
        self.enterContext(patch("app.services.billing.enabled", return_value=False))
        self.enterContext(patch("app.llm.metered_llm.count_tokens", return_value=20))

    def test_only_unsaved_cursor_excerpts_are_sent_and_metered(self) -> None:
        excerpts = {"prefix": "未保存的文字\n“天亮了。”", "suffix": "他回头看。"}
        response = self.client.post(self.path, json={**excerpts, "llm_provider": "openai", "variation": 2})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"text": "风停了。"})
        self.assertEqual(json.loads(self.model.prompts[0]), excerpts)
        self.assertIn("感官", self.model.system)
        self.assertEqual(self.model.limit, 128)
        self.db.expire_all()
        self.assertEqual(self.chapters[0].content, "正文1")
        self.assertEqual(self.db.query(ChapterVersion).count(), 0)
        usage = self.db.query(LLMUsageEvent).one()
        self.assertEqual((usage.user_id, usage.provider, usage.action), (self.user.id, "openai", "AI行内续写"))
        self.assertEqual(self.user.token_quota_used, usage.total_tokens)
        self.assertEqual(self.user.llm_call_count, 1)

    def test_author_language_preference_wins_over_ui_language(self) -> None:
        self.user.ai_language = "en"
        self.db.commit()
        response = self.client.post(self.path, json={"prefix": "At dusk"}, headers={"Accept-Language": "zh"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("English", self.model.system)

    def test_other_authors_mismatched_novels_and_trash_block_generation(self) -> None:
        self.identity = User(id=self.user.id + 1)
        payload = {"prefix": "测试"}
        self.assertEqual(self.client.post(self.path, json=payload).status_code, 404)
        self.identity = self.user
        wrong = f"/novels/{self.other.id}/chapters/{self.chapters[0].id}/inline-completion"
        self.assertEqual(self.client.post(wrong, json=payload).status_code, 404)
        self.chapters[0].deleted_at = datetime.now(timezone.utc)
        self.db.commit()
        self.assertEqual(self.client.post(self.path, json=payload).status_code, 404)
        self.llm.assert_not_called()

    def test_rejects_unbounded_or_unexpected_inputs(self) -> None:
        for fields in ({"prefix": "  "}, {"prefix": "字" * 1001}, {"suffix": "字" * 201},
                       {"variation": 4}, {"context": "不应传递资料"}):
            self.assertEqual(self.client.post(self.path, json={"prefix": "天", **fields}).status_code, 422)
        self.llm.assert_not_called()

    def test_configuration_budget_and_sanitized_provider_errors(self) -> None:
        payload = {"prefix": "测试"}
        self.config.return_value = False
        self.assertEqual(self.client.post(self.path, json=payload).status_code, 503)
        self.llm.assert_not_called()
        self.config.return_value = True
        self.llm.side_effect = TokenQuotaExceededError()
        self.assertEqual(self.client.post(self.path, json=payload).status_code, 429)
        self.llm.side_effect = RuntimeError("private provider response")
        response = self.client.post(self.path, json=payload)
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private", response.text)

    def test_exhausted_builtin_quota_never_contacts_the_provider(self) -> None:
        self.user.token_quota = 0
        self.db.commit()
        self.assertEqual(self.client.post(self.path, json={"prefix": "测试"}).status_code, 429)
        self.llm.assert_not_called()
