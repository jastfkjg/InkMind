"""Compare the preview against prompts sent to fake models across writing paths."""

import json
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.agent.memory import NovelMemory
from app.database import get_db
from app.deps import get_current_user
from app.models import BackgroundTask, ChapterReference, Character, NovelMemo, StoryMemory
from app.routers import background_tasks, chapters, novels
from app.services import task_manager as workers
from test_context_and_chapters import DatabaseCase, RecordingLLM


class GenerationContextTests(DatabaseCase):
    def setUp(self) -> None:
        super().setUp()
        self.user.agent_mode = "react"
        self.user.enable_auto_audit = False
        self.novel.background = "一片独特的世界观"
        self.novel.writing_style = "海风叙事风格"
        self.target = self.chapters[5]
        self.memo = NovelMemo(novel_id=self.novel.id, title="固定资料", body="船票在夹层里")
        self.fact = StoryMemory(
            novel_id=self.novel.id, layer="book", title="航线", content="渡轮周五停航", status="confirmed",
        )
        self.db.add_all([
            self.memo, self.fact,
            StoryMemory(novel_id=self.novel.id, layer="book", title="待确认", content="私有内容"),
            StoryMemory(novel_id=self.novel.id, layer="book", title="秘密", content="私有内容",
                        status="confirmed", secret=True),
            StoryMemory(novel_id=self.novel.id, layer="chapter", title="后文", content="私有内容",
                        status="confirmed", source_chapter_id=self.chapters[-1].id,
                        source_created_at=self.chapters[-1].created_at),
            Character(novel_id=self.novel.id, name="林照", profile="终年戴帽"),
            NovelMemo(novel_id=self.other.id, title="另一本书", body="私有内容"),
        ])
        self.db.flush()
        self.db.add(ChapterReference(chapter_id=self.target.id, kind="memo", source_id=self.memo.id))
        self.db.commit()
        self.root = f"/novels/{self.novel.id}/chapters"
        self.path = f"{self.root}/{self.target.id}"
        app = FastAPI()
        app.include_router(chapters.router)
        app.include_router(novels.router)
        app.include_router(background_tasks.router)
        app.dependency_overrides[get_db] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.llm = RecordingLLM()
        self.enterContext(patch.object(chapters, "resolve_llm_for_user", return_value=self.llm))
        self.enterContext(patch.object(chapters, "has_generation_configuration", return_value=True))
        self.enterContext(patch.object(novels, "resolve_llm_for_user", return_value=self.llm))
        self.enterContext(patch.object(novels, "has_generation_configuration", return_value=True))
        self.enterContext(patch.object(workers, "resolve_llm_for_user", return_value=self.llm))
        self.enterContext(patch.object(workers, "SessionLocal", side_effect=lambda: Session(self.engine)))
        self.submit = self.enterContext(patch.object(workers.task_manager, "submit_task"))

    def preview(self, **kwargs) -> dict:
        response = self.client.post(self.path + "/generation-context", json=kwargs)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def item(self, kind: str, **kwargs) -> dict:
        return next(row for row in self.preview(**kwargs)["items"] if row["kind"] == kind)

    def run_worker(self) -> BackgroundTask:
        task_id, worker, *args = self.submit.call_args.args
        worker(*args)
        self.db.expire_all()
        return self.db.get(BackgroundTask, task_id)

    def test_preview_matches_defaults_and_eligible_sources(self) -> None:
        preview = self.preview(summary="林照走过栈桥")
        items = preview["items"]
        summaries = [x for x in items if x["kind"] == "summary"]
        self.assertEqual(len(summaries), 5)
        self.assertEqual(sum(x["selected"] for x in summaries), 3)
        self.assertTrue(next(x for x in items if x["kind"] == "memo")["pinned"])
        self.assertEqual([x["text"] for x in items if x["kind"] == "ending"], ["正文5"])
        self.assertNotIn("私有内容", str(preview))
        self.assertNotIn("情节标记6", str(preview))
        self.assertFalse(self.llm.prompts)
        self.assertEqual(preview["estimated_tokens"], preview["base_tokens"] +
                         sum(x["tokens"] for x in items if x["selected"]))
        context = NovelMemory(self.db, self.novel, before_chapter=self.target).build_context("林照走过栈桥")
        for row in items:
            self.assertEqual(row["text"] in context, row["selected"])
        self.assertIn("渡轮周五停航", context)
        self.assertNotIn("私有内容", context)
        self.assertFalse(self.item("character", summary="")["selected"])
        self.assertGreater(self.preview(mode="append", content="文" * 800)["base_tokens"],
                           self.preview(mode="append", content="")["base_tokens"] + 700)
        self.assertEqual(self.item("ending", mode="batch")["text"], "正文6")

    def test_allowlist_and_empty_selection_apply_to_all_writing_paths(self) -> None:
        memory = self.item("memory")["key"]
        for endpoint, payload in (
            (self.root + "/generate", {"chapter_id": self.target.id, "summary": "夜航", "preview": True}),
            (self.root + "/generate-sse", {"chapter_id": self.target.id, "summary": "夜航", "preview": True}),
            (self.path + "/revise", {"mode": "rewrite", "instruction": "夜航", "preview": True}),
            (self.path + "/revise", {"mode": "append", "instruction": "夜航", "preview": True}),
            (self.path + "/selection-ai", {"mode": "polish", "selected_text": "夜航", "chapter_content": "夜航开始"}),
        ):
            for keys in ([memory], []):
                with self.subTest(endpoint=endpoint, mode=payload.get("mode"), keys=keys):
                    self.llm.prompts.clear()
                    response = self.client.post(endpoint, json={**payload, "context_keys": keys})
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(len(self.llm.prompts), 1, response.text)
                    prompt = self.llm.prompts[0]
                    self.assertIn("夜航", prompt)
                    self.assertEqual("渡轮周五停航" in prompt, bool(keys))
                    for excluded in ("船票在夹层里", "独特的世界观", "海风叙事风格", "情节标记5", "正文5", "私有内容"):
                        self.assertNotIn(excluded, prompt)

    def test_summary_inspiration_respects_batch_boundary_even_for_one_chapter(self) -> None:
        endpoint = f"/novels/{self.novel.id}/ai-chapter-summary-inspire"
        key = self.item("ending", mode="batch")["key"]
        payload = {"chapter_id": self.target.id, "chapter_count": 1, "context_keys": [key]}
        self.assertEqual(self.client.post(endpoint, json=payload).status_code, 409)
        self.assertFalse(self.llm.prompts)
        response = self.client.post(endpoint, json={**payload, "batch": True})
        response.raise_for_status()
        self.assertIn("正文6", self.llm.prompts[0])
        for forbidden in ("正文5", "正文7", "情节标记", "独特的世界观", "海风叙事风格", "渡轮周五停航"):
            self.assertNotIn(forbidden, self.llm.prompts[0])
        response = self.client.post(endpoint, json={"chapter_id": self.target.id})
        response.raise_for_status()
        self.assertIn("正文5", self.llm.prompts[1])
        self.assertIn("渡轮周五停航", self.llm.prompts[1])
        self.assertNotIn("正文6", self.llm.prompts[1])

    def test_changed_stale_foreign_and_moved_keys_are_rejected_before_generation(self) -> None:
        old = self.item("memo")
        self.memo.body = "作者补写的新内容"
        self.db.commit()
        current = self.item("memo")
        self.assertEqual(current["rule_key"], old["rule_key"])
        self.assertNotEqual(current["key"], old["key"])
        memory_key = self.item("memory")["key"]
        ending_key = self.item("ending")["key"]
        self.fact.secret = True
        self.chapters[4].sort_order = 100
        self.db.commit()
        payload = {"summary": "出海", "chapter_id": self.target.id}
        for keys in ([old["key"]], [memory_key], [ending_key], ["memo:invalid"], [current["key"]] * 2):
            response = self.client.post(self.root + "/generate", json={**payload, "context_keys": keys})
            self.assertEqual(response.status_code, 409, response.text)
        foreign = f"/novels/{self.other.id}/chapters/{self.target.id}/generation-context"
        self.assertEqual(self.client.post(foreign, json={}).status_code, 404)
        for target_id, status in ((self.chapters[1].id, 409), (None, 422)):
            response = self.client.post(self.root + "/generate", json={
                **payload, "chapter_id": target_id, "context_keys": [current["key"]],
            })
            self.assertEqual(response.status_code, status)
        self.assertFalse(self.llm.prompts)

    def test_background_and_retry_reresolve_keys_without_storing_reference_text(self) -> None:
        keys = [self.item("memory")["key"]]
        response = self.client.post("/background-tasks/single", json={
            "chapter_id": self.target.id, "novel_id": self.novel.id, "preview_only": True,
            "summary": "出发", "context_keys": keys,
        })
        self.assertEqual(response.status_code, 201, response.text)
        task = self.run_worker()
        self.assertEqual(task.status, "completed", task.error_message)
        self.assertEqual(json.loads(task.request_json)["context_keys"], keys)
        self.assertNotIn("渡轮周五停航", task.request_json)
        self.assertIn("渡轮周五停航", self.llm.prompts[0])
        self.assertNotIn("船票在夹层里", self.llm.prompts[0])
        task.status = "failed"
        self.fact.secret = True
        self.db.commit()
        response = self.client.post(f"/background-tasks/{task.id}/retry")
        self.assertEqual(response.status_code, 200, response.text)
        task = self.run_worker()
        self.assertEqual(task.status, "failed")
        self.assertIn("参考资料", task.error_message)
        self.assertEqual(len(self.llm.prompts), 1)

    def test_automatic_batch_drafting_matches_planning_at_an_empty_anchor(self) -> None:
        self.target.content = ""
        self.user.agent_mode = "direct"
        self.db.commit()
        self.assertEqual(self.item("ending", mode="batch")["text"], "正文5")
        prompts = []
        def respond(_system: str, user: str, *, max_tokens: int | None = None):
            prompts.append(user)
            if max_tokens is None:
                yield '{"chapters":[{"title":"出港","summary":"进船舱"}]}'
            else:
                yield '{"body":"出发"}'

        self.enterContext(patch.object(self.llm, "stream_complete", side_effect=respond))
        response = self.client.post("/background-tasks/batch", json={
            "after_chapter_id": self.target.id, "chapter_count": 1, "total_summary": "远航",
            "novel_id": self.novel.id,
        })
        response.raise_for_status()
        task = self.run_worker()
        self.assertEqual(task.status, "completed", task.error_message)
        self.assertEqual(len(prompts), 2)
        for prompt in prompts:
            self.assertIn("正文5", prompt)
            self.assertIn("船票在夹层里", prompt)
            self.assertIn("渡轮周五停航", prompt)
            self.assertNotIn("情节标记6", prompt)
            self.assertNotIn("情节标记7", prompt)
            self.assertNotIn("私有内容", prompt)

    def test_automatic_title_fallback_does_not_retrieve_other_chapter_titles(self) -> None:
        self.target.title = ""
        self.chapters[-1].title = "后文标题也需保密"
        self.db.commit()
        self.llm.response = '{"body":"新稿"}'
        response = self.client.post(self.root + "/generate", json={
            "chapter_id": self.target.id, "summary": "港口", "preview": True, "context_keys": [],
        })
        response.raise_for_status()
        self.assertEqual(len(self.llm.prompts), 2, response.text)
        for prompt in self.llm.prompts:
            self.assertNotIn("后文标题也需保密", prompt)
            self.assertNotIn("章节5", prompt)
            self.assertNotIn("渡轮周五停航", prompt)

    def test_controlled_batch_uses_only_selected_materials_and_its_own_drafts(self) -> None:
        self.target = self.chapters[-1]
        self.path = f"{self.root}/{self.target.id}"
        keys = [item["key"] for item in self.preview(mode="batch")["items"]
                if item["kind"] == "memory" and item["source_id"] == self.fact.id]
        def respond(_system: str, user: str, *, max_tokens: int | None = None):
            self.llm.prompts.append(user)
            if max_tokens is None:
                yield json.dumps({"chapters": [
                    {"title": "出港", "summary": "进船舱"}, {"title": "远行", "summary": "风浪骤起"},
                ]})
            else:
                yield '{"body":"批量生成的正文"}'

        self.enterContext(patch.object(self.llm, "stream_complete", side_effect=respond))
        data = {"after_chapter_id": self.target.id, "chapter_count": 2, "total_summary": "远航",
                "context_keys": keys, "novel_id": self.novel.id}
        for path in (self.root + "/generate-batch", "/background-tasks/batch"):
            with self.subTest(path=path):
                self.llm.prompts.clear()
                response = self.client.post(path, json=data)
                response.raise_for_status()
                if path == "/background-tasks/batch":
                    task = self.run_worker()
                    self.assertEqual(task.status, "completed", task.error_message)
                self.assertEqual(len(self.llm.prompts), 3, response.text)
                for prompt in self.llm.prompts:
                    self.assertIn("渡轮周五停航", prompt)
                    self.assertNotIn("海风叙事风格", prompt)
                    self.assertNotIn("情节标记", prompt)
                    self.assertNotIn("章节5", prompt)
                    self.assertNotIn("正文7", prompt)
                self.assertIn("批量生成的正文", self.llm.prompts[-1])
