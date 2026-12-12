"""Writing-flow regressions with real SQLite storage, route ownership, and deterministic AI."""
import json
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import get_current_user
from app.models import BackgroundTask, Chapter, ChapterVersion, Character, NovelMemo, TaskItem, User
from app.routers.chapters import router as chapters_router
from app.routers.novels import router as novels_router
from app.services.chapter_eval import parse_evaluation_json, proofreading_references
from app.services.task_manager import _run_single_chapter_task
from test_context_and_chapters import DatabaseCase, RecordingLLM


class WriterFlowTests(DatabaseCase):
    def setUp(self) -> None:
        super().setUp()
        app = FastAPI()
        app.include_router(novels_router)
        app.include_router(chapters_router)

        def open_session():
            with Session(self.engine) as db:
                yield db

        app.dependency_overrides[get_db] = open_session
        app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_import_retry_search_and_pins_share_the_same_manuscript(self) -> None:
        payload = {"request_id": "8ffdf7b6-1fde-4d13-83fd-beb53a7a84c3", "title": "山城",
                   "chapters": [{"title": "雾", "volume": "山", "content": "北门🪶……北门。"},
                                {"title": "信", "volume": "城", "content": "有来信。"}]}
        initial_count = len(self.client.get("/novels").json())
        receipt = self.client.post("/novels/import", json=payload)
        receipt.raise_for_status()
        self.assertEqual(self.client.post("/novels/import", json=payload).json(), receipt.json())
        self.assertEqual(self.client.post("/novels/import", json={**payload, "title": "另一本"}).status_code, 409)
        self.assertEqual(len(self.client.get("/novels").json()), initial_count + 1)
        novel = receipt.json()["novel_id"]
        root = f"/novels/{novel}/chapters"
        first, second = self.client.get(root + "/directory").json()
        hits = self.client.get(root + "/search", params={"q": "北门", "limit": 1}).json()
        self.assertTrue(hits["more"]); self.assertNotIn("content", hits["hits"][0])
        second_hit = self.client.get(root + "/search", params={"q":"北门", "offset":1}).json()["hits"][0]
        self.assertEqual(second_hit["occurrence"], 1)
        self.assertEqual(self.client.get(f"{root}/{second['id']}/previous-mention", params={"q":"北门"}).json(), second_hit)
        self.assertEqual(self.client.get(root + "/search", params={"q": ".*"}).json()["hits"], [])
        person = Character(novel_id=novel, name="北门"); self.db.add(person); self.db.commit()
        pin = f"{root}/{second['id']}/references/person/{person.id}"
        for _ in range(2):
            self.assertEqual(self.client.put(pin, json={"pinned":True}).status_code, 204)
        self.assertEqual(len(self.client.get(f"{root}/{second['id']}/references").json()), 1)
        self.assertEqual(self.client.put(pin, json={"pinned":False}).status_code, 204)
        self.client.delete(f"{root}/{first['id']}").raise_for_status()
        self.assertEqual(self.client.get(root + "/search", params={"q":"北门"}).json()["hits"], [])

    def test_directory_moves_and_annotations_follow_a_chapter(self) -> None:
        root = f"/novels/{self.novel.id}/chapters"
        first, second = self.chapters[:2]
        def directory() -> list[dict]:
            return self.client.get(root + "/directory").json()
        self.assertEqual(set(directory()[0]), {"id", "title", "sort_order", "volume", "needs_revision"})
        original = self.client.get(f"{root}/{first.id}").json()
        self.client.put(f"{root}/{first.id}/placement", json={"volume": "城", "needs_revision": True}).raise_for_status()
        self.client.put(f"{root}/{second.id}/placement", json={"volume": "城", "relative_to": first.id, "side": "before"}).raise_for_status()
        self.assertEqual([row["id"] for row in directory()][-2:], [second.id, first.id])
        self.assertTrue(directory()[-1]["needs_revision"])
        self.assertEqual(self.client.get(f"{root}/{first.id}").json()["revision"], original["revision"])
        self.assertEqual(self.client.get(f"{root}/{first.id}").json()["updated_at"], original["updated_at"])
        data = {"quote": first.content, "start": 0, "note": "留到第三卷", "prefix": "", "suffix": ""}
        annotation = self.client.post(f"{root}/{first.id}/annotations", json=data).json()
        endpoint = f"{root}/{first.id}/annotations/{annotation['id']}"
        self.assertTrue(self.client.patch(endpoint, json={"resolved": True}).json()["resolved"])
        self.assertEqual(self.client.patch(endpoint.replace(f"/{first.id}/annotations", f"/{second.id}/annotations"), json={"resolved": True}).status_code, 404)
        self.client.delete(f"{root}/{first.id}").raise_for_status()
        self.assertEqual(self.client.get(root + "/annotations").json(), [])
        self.client.post(f"{root}/{first.id}/restore").raise_for_status()
        self.assertEqual(self.client.get(root + "/annotations").json()[0]["quote"], first.content)
        self.assertFalse(self.client.patch(endpoint, json={"resolved": False}).json()["resolved"])

    def test_stale_patch_preview_and_rollback_preserve_both_revisions(self) -> None:
        ch = self.chapters[0]
        root = f"/novels/{self.novel.id}/chapters"
        path = f"{root}/{ch.id}"
        first = self.client.get(path).json()
        remote = self.client.patch(path, json={"content": "第二个窗口", "expected_revision": first["revision"]}).json()
        versions = self.client.get(path + "/versions").json()
        for result in (
            self.client.patch(path, json={"content": "本地草稿", "expected_revision": first["revision"]}),
            self.client.post(root + "/confirm-generation", json={"chapter_id": ch.id, "content": "候选稿",
                             "summary": "", "title": "标题", "expected_revision": first["revision"]}),
            self.client.post(path + "/rollback", json={"version_id": versions[0]["id"], "expected_revision": first["revision"]}),
        ):
            self.assertEqual(result.status_code, 409)
            self.assertEqual(result.json()["detail"]["chapter"], remote)
        self.assertEqual(self.client.get(path + "/versions").json(), versions)
        merged = self.client.patch(path, json={"content": "两份合并", "expected_revision": remote["revision"]}).json()
        self.assertEqual(merged["content"], "两份合并")
        self.assertNotEqual(merged["revision"], remote["revision"])

    def test_trash_survives_sessions_preserves_versions_order_and_library(self) -> None:
        chapter = self.chapters[3]
        chapter_id = chapter.id
        path = f"/novels/{self.novel.id}/chapters"
        version = ChapterVersion(chapter_id=chapter_id, title="旧稿", content="保留我", version_number=1)
        self.db.add(version)
        self.db.commit()
        original = self.client.get(f"{path}/{chapter_id}").json()
        counts = lambda: next(n for n in self.client.get("/novels").json() if n["id"] == self.novel.id)
        before = counts()
        self.assertEqual(self.client.delete(f"{path}/{chapter_id}").status_code, 204)
        self.assertEqual(self.client.get(f"{path}/{chapter_id}").status_code, 404)
        self.assertEqual(self.client.get(f"{path}/{chapter_id}/versions").status_code, 404)
        self.assertEqual(counts()["chapter_count"], before["chapter_count"] - 1)
        self.assertLess(counts()["total_words"], before["total_words"])
        self.assertEqual([c["id"] for c in self.client.get(path + "/trash").json()], [chapter_id])
        self.assertEqual(self.client.post(f"/novels/{self.other.id}/chapters/{chapter_id}/restore").status_code, 404)
        self.assertEqual(self.client.post(f"{path}/{chapter_id}/restore").json(), original)
        self.assertEqual(self.client.post(f"{path}/{chapter_id}/restore").json(), original)
        self.assertEqual(self.client.get(f"{path}/{chapter_id}/versions").json()[0]["content"], "保留我")
        self.assertEqual(self.client.get(path).json()[3]["id"], chapter_id)
        self.assertEqual(counts(), before)
        self.client.delete(f"{path}/{chapter_id}")
        private = User(email="second@example.invalid", hashed_password="unused")
        self.db.add(private); self.db.commit()
        self.client.app.dependency_overrides[get_current_user] = lambda: private
        self.assertEqual(self.client.get(path + "/trash").status_code, 404)
        self.assertEqual(self.client.post(f"{path}/{chapter_id}/restore").status_code, 404)
        self.client.app.dependency_overrides[get_current_user] = lambda: self.user
        version_id = version.id
        self.assertEqual(self.client.delete(f"/novels/{self.novel.id}").status_code, 204)
        with Session(self.engine) as check:
            self.assertIsNone(check.get(ChapterVersion, version_id))
            self.assertFalse(check.query(Chapter).execution_options(include_deleted_chapters=True).filter_by(id=chapter_id).count())

    def test_proofreading_requires_verifiable_current_and_reference_quotes(self) -> None:
        c = self.chapters[4]
        self.db.add(Character(novel_id=c.novel_id, name="林照", profile="左手持笔"))
        self.db.add(NovelMemo(novel_id=c.novel_id, title="旧邮路", body="春分前封山"))
        self.db.commit()
        body = "林照用右手写信。"
        references = proofreading_references(self.db, c, body)
        person = next(r for r in references if r.title == "林照")
        self.assertFalse(any(r.source == f"chapter-{self.chapters[5].id}" for r in references))
        issue = {"aspect": "人物习惯", "detail": "与资料中的惯用手有差异。", "quote": "右手", "suggestion": "左手",
                 "reference": {"source": person.source, "quote": "左手持笔"}}
        raw = json.dumps({"de_ai_score": 80, "issues": [issue]})
        result = parse_evaluation_json(raw, body, references)
        self.assertEqual(result.issues[0].reference.title, "林照")
        self.assertEqual(result.issues[0].suggestion, "左手")
        self.assertEqual(parse_evaluation_json(raw, "右手右手", references).issues, [])
        self.assertEqual(parse_evaluation_json(raw.replace(person.source, "unknown"), body, references).issues, [])
        legacy = parse_evaluation_json('{"issues":[{"aspect":"节奏","detail":"开篇较慢"}]}')
        self.assertEqual(legacy.issues[0].quote, "")

    def test_background_candidate_keeps_author_manuscript(self) -> None:
        c = self.chapters[1]
        task = BackgroundTask(user_id=self.user.id, novel_id=c.novel_id, status="pending",
                              task_type="single_chapter", request_json='{"preview_only": true}')
        self.db.add(task); self.db.flush()
        self.db.add(TaskItem(background_task_id=task.id, chapter_id=c.id, sort_order=0, status="pending"))
        c.content = "作者刚写下的句子"
        self.db.commit()
        with patch("app.services.task_manager.SessionLocal", lambda: Session(self.engine)), \
                patch("app.services.task_manager.resolve_llm_for_user", return_value=RecordingLLM()):
            _run_single_chapter_task(task.id, self.user.id, c.novel_id, c.id, "", "讨论来信", None, 1000, "direct", 3)
        self.db.expire_all()
        self.assertEqual(task.status, "completed", task.error_message)
        self.assertIn("新的正文", task.task_items[0].generated_content)
        self.assertEqual(task.task_items[0].chapter_id, c.id)
        self.assertEqual(c.content, "作者刚写下的句子")
