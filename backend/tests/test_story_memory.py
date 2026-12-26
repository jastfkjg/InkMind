"""Memory proposals, author decisions and visibility with the real SQLite routes."""
import json
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import Chapter, LLMUsageEvent, MemoryExtraction, Novel, StoryMemory, User
from app.routers.story_memory import router
from app.services.memory_extraction import _claim
from app.services.story_memory import context_memories
from test_context_and_chapters import DatabaseCase, RecordingLLM

FACT = {"title": "北门", "content": "桥已封锁", "layer": "foreshadow"}


class MemoryTests(DatabaseCase):
    def setUp(self) -> None:
        super().setUp()
        app = FastAPI()
        app.include_router(router)

        def open_session() -> Iterator[Session]:
            with Session(self.engine, autoflush=False) as db:
                yield db

        app.dependency_overrides[get_db] = open_session
        app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.url = f"/novels/{self.novel.id}/memories"
        self.first, self.second, self.third = self.chapters[:3]
        self.extract = {"chapter_id": self.first.id, "expected_revision": self.first.revision}
        self.llm = RecordingLLM(json.dumps({"memories": [FACT]}))
        for mock in (
            patch("app.services.memory_extraction.has_generation_configuration", return_value=True),
            patch("app.llm.providers.get_llm", return_value=self.llm),
            patch("app.llm.metered_llm.count_tokens", return_value=8),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def create(self, **fields) -> int:
        response = self.client.post(self.url, json={**FACT, **fields})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()["status"], "confirmed")
        return response.json()["id"]

    def visible(self, **options) -> set[int]:
        self.db.expire_all()
        return {row.id for row in context_memories(self.db, self.novel, **options)}

    def propose(self) -> list[dict]:
        response = self.client.post(self.url + "/extract", json=self.extract)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def review(self, *ids: int, action: str = "confirm", status: int = 200) -> list[dict]:
        response = self.client.post(self.url + "/review", json={"ids": ids, "action": action})
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_all_layers_scope_current_order_and_secret_boundaries(self) -> None:
        for chapter in self.chapters[:3]:
            chapter.sort_order = 10
            chapter.volume = "卷一"
        self.db.commit()
        book = self.create(layer="book")
        volume = self.create(layer="volume", source_chapter_id=self.first.id)
        chapter = self.create(layer="chapter", source_chapter_id=self.second.id)
        character = self.create(layer="character", secret=True, reveal_chapter_id=self.third.id)
        self.create(secret=True)
        self.assertEqual(self.visible(before_chapter=self.first), {book})
        self.assertEqual(self.visible(before_chapter=self.second), {book, volume})
        self.assertEqual(self.visible(through_chapter=self.second), {book, volume, chapter})
        self.assertEqual(self.visible(before_chapter=self.third), {book, volume, chapter, character})
        self.assertEqual(self.visible(before_sort_order=10), {book})
        self.assertEqual(self.visible(before_sort_order=11), {book, volume, chapter, character})
        self.assertEqual(self.visible(), {book, chapter, character})
        self.third.sort_order = 5
        self.db.commit()
        self.assertEqual(self.visible(before_chapter=self.third), {book, character})

    def test_recycled_deleted_and_reused_chapter_ids_do_not_publish_notes(self) -> None:
        old = self.first.id
        source = self.create(source_chapter_id=old)
        secret = self.create(secret=True, reveal_chapter_id=old)
        self.first.deleted_at = datetime.now(timezone.utc)
        self.db.commit()
        self.assertEqual(self.visible(), set())
        rows = self.client.get(self.url).json()
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row["stale"] for row in rows))
        self.first.deleted_at = None
        self.db.commit()
        self.assertEqual(self.visible(), {source, secret})
        self.db.delete(self.first)
        self.db.commit()
        self.assertEqual(self.visible(), set())
        replacement = Chapter(novel_id=self.novel.id, id=old, title="新章", sort_order=1)
        self.db.add(replacement)
        self.db.commit()
        self.assertEqual(self.visible(), set())
        for key in (source, secret):
            patch_result = self.client.patch(f"{self.url}/{key}", json={"title": "更名"})
            self.assertEqual(patch_result.status_code, 409)
        self.assertEqual(self.visible(), set())
        edited = self.client.patch(f"{self.url}/{source}", json={"source_chapter_id": self.second.id})
        self.assertFalse(edited.json()["stale"])
        self.assertEqual(self.visible(), {source})
        self.assertEqual(self.client.delete(f"{self.url}/{source}").status_code, 204)
        self.assertEqual(self.visible(), set())

    def test_only_prose_is_sent_and_author_review_is_atomic_metered_and_idempotent(self) -> None:
        self.create(secret=True, title="手稿秘密")
        # Model-supplied publication and scope fields must never override author control.
        facts = [{**FACT, "status": "confirmed", "source_chapter_id": self.third.id}, FACT,
                 {**FACT, "layer": "character", "title": "林照"},
                 {**FACT, "layer": "chapter", "title": "第一章"}]
        self.llm.response = "```json\n" + json.dumps({"memories": facts}) + "\n```"
        proposals = self.propose()
        self.assertEqual(proposals, self.propose())
        self.assertEqual(len(proposals), 3)
        self.assertTrue(all(row["status"] == "pending" and not row["stale"] and
                            row["source_chapter_id"] == self.first.id for row in proposals))
        self.assertEqual(self.visible(), set())
        clue, character, chapter = [row["id"] for row in proposals]
        self.review(clue, 998, status=409)
        self.assertEqual(self.visible(), set())
        self.review(clue, action="ignore")
        self.review(clue, status=409)
        changed = self.client.patch(f"{self.url}/{character}", json={"title": "沈清河"})
        self.assertEqual(changed.json()["status"], "pending")
        self.assertEqual(self.visible(), set())
        self.review(character, chapter)
        self.assertEqual(self.propose(), [])
        self.assertEqual(len(self.llm.prompts), 1)
        self.assertEqual(json.loads(self.llm.prompts[0]), {"title": self.first.title, "content": self.first.content})
        self.assertEqual(self.visible(before_chapter=self.first), set())
        self.assertEqual(self.visible(before_chapter=self.second), {character, chapter})
        event = self.db.query(LLMUsageEvent).one()
        self.assertEqual((event.action, event.total_tokens), ("提取作品记忆", 16))
        self.assertEqual(self.user.llm_call_count, 1)

    def test_changed_source_stales_proposals_until_author_revises_approved_memory(self) -> None:
        self.llm.response = json.dumps([FACT, {**FACT, "title": "西门"}])
        confirmed, pending = [row["id"] for row in self.propose()]
        self.review(confirmed)
        self.assertEqual(self.visible(), {confirmed})
        self.first.content = "新情节"
        self.db.commit()
        self.assertEqual(self.visible(), set())
        self.review(pending, status=409)
        self.review(pending, action="ignore")
        stale = self.client.patch(f"{self.url}/{confirmed}", json={"secret": True})
        self.assertTrue(stale.json()["stale"])
        revised = self.client.patch(f"{self.url}/{confirmed}", json={"content": "原桥已拆除", "secret": False})
        self.assertFalse(revised.json()["stale"])
        self.first.content += "再次改稿"
        self.db.commit()
        self.assertEqual(self.visible(), {confirmed})
        self.assertEqual(self.visible(before_chapter=self.first), set())
        self.assertEqual(self.client.post(self.url + "/extract", json=self.extract).status_code, 409)
        self.assertEqual(len(self.llm.prompts), 1)
        self.extract["expected_revision"] = self.first.revision
        self.assertEqual(len(self.propose()), 2)
        self.assertEqual(len(self.llm.prompts), 2)

    def test_revision_changes_during_generation_abort_without_blocking_retry(self) -> None:
        def change_during_call(*args, **kwargs) -> Iterator[str]:
            with Session(self.engine) as db:
                db.get(Chapter, self.first.id).content = "来自另一窗口的改动"
                db.commit()
            yield self.llm.response

        with patch.object(self.llm, "stream_complete", change_during_call):
            self.assertEqual(self.client.post(self.url + "/extract", json=self.extract).status_code, 409)
        self.assertEqual(self.client.get(self.url).json(), [])
        self.assertEqual(self.db.query(MemoryExtraction).count(), 0)
        self.db.expire_all()
        self.extract["expected_revision"] = self.first.revision
        self.assertEqual(len(self.propose()), 1)

    def test_interrupted_attempt_can_be_retried_but_active_attempt_is_exclusive(self) -> None:
        key = "interrupted"
        _claim(self.db, self.novel.id, key)
        with Session(self.engine) as second:
            with self.assertRaises(HTTPException) as duplicate:
                _claim(second, self.novel.id, key)
            self.assertEqual(duplicate.exception.status_code, 409)
        claim = self.db.query(MemoryExtraction).one()
        claim.started_at -= timedelta(minutes=16)
        self.db.commit()
        self.assertIsNotNone(_claim(self.db, self.novel.id, key))
        self.llm.response = '{"memories":[]}'
        self.assertEqual(self.propose(), [])
        self.assertEqual(self.propose(), [])
        self.assertEqual(len(self.llm.prompts), 1)

    def test_invalid_result_budget_and_provider_failures_release_the_attempt(self) -> None:
        with patch("app.services.memory_extraction.has_generation_configuration", return_value=False):
            response = self.client.post(self.url + "/extract", json=self.extract, headers={"Accept-Language": "en"})
            self.assertEqual(response.status_code, 503)
            self.assertIn("model", response.json()["detail"])
        with patch.object(self.llm, "stream_complete", side_effect=ValueError("private-key")):
            failure = self.client.post(self.url + "/extract", json=self.extract)
            self.assertEqual(failure.status_code, 502)
            self.assertNotIn("private-key", failure.text)
        self.user.max_tokens_per_task = 100
        self.db.commit()
        self.assertEqual(self.client.post(self.url + "/extract", json=self.extract).status_code, 422)
        self.user.max_tokens_per_task = 50000
        self.db.commit()
        self.llm.response = json.dumps([FACT, {**FACT, "layer": "other"}])
        self.assertEqual(self.client.post(self.url + "/extract", json=self.extract).status_code, 502)
        self.assertEqual(self.client.get(self.url).json(), [])
        self.llm.response = json.dumps([FACT])
        self.assertEqual(len(self.propose()), 1)

    def test_novel_scope_and_protected_fields(self) -> None:
        other_id = self.db.query(Chapter).filter_by(novel_id=self.other.id).one().id
        for data in ({"secret": True, "reveal_chapter_id": other_id}, {"source_chapter_id": other_id}):
            self.assertEqual(self.client.post(self.url, json={**FACT, **data}).status_code, 404)
        self.assertEqual(self.client.post(self.url + "/extract", json={"chapter_id": other_id}).status_code, 404)
        for data in ({"title": "  "}, {"layer": "chapter"}, {"layer": "volume"}, {"status": "pending"}):
            self.assertEqual(self.client.post(self.url, json={**FACT, **data}).status_code, 422)
        pending = self.propose()[0]["id"]
        for data in ({"status": "confirmed"}, {"source_chapter_id": None}, {"content": None}):
            self.assertEqual(self.client.patch(f"{self.url}/{pending}", json=data).status_code, 422)
        foreign = f"/novels/{self.other.id}/memories/{pending}"
        self.assertEqual(self.client.delete(foreign).status_code, 404)
        stranger = User(email="someone@example.invalid", hashed_password="x")
        self.db.add(stranger)
        self.db.flush()
        novel = Novel(user_id=stranger.id, title="私有")
        self.db.add(novel)
        self.db.commit()
        endpoint = f"/novels/{novel.id}/memories"
        self.assertEqual(self.client.get(endpoint).status_code, 404)
        self.assertEqual(self.client.post(endpoint, json=FACT).status_code, 404)
        self.assertEqual(self.client.post(endpoint + "/extract", json=self.extract).status_code, 404)
        self.assertEqual(len(self.llm.prompts), 1)

    def test_migration_and_novel_removal_preserve_other_novels(self) -> None:
        from app import main

        for model in (StoryMemory, MemoryExtraction):
            model.__table__.drop(self.engine)
        with patch.object(main, "engine", self.engine):
            main._migrate_sqlite()
            main._migrate_sqlite()
        self.assertTrue({"story_memories", "memory_extractions"}.issubset(inspect(self.engine).get_table_names()))
        self.propose()
        self.create()
        self.db.delete(self.novel)
        self.db.commit()
        self.assertEqual(self.db.query(StoryMemory).count(), 0)
        self.assertEqual(self.db.query(MemoryExtraction).count(), 0)
        self.assertEqual(self.db.query(Novel).one().id, self.other.id)
