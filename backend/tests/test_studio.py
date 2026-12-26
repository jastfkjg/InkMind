"""End-to-end studio routes with isolated SQLite, including the actual prompt adapter."""

import asyncio
import json
import tempfile
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import Session

from app.database import Base, get_db
from app.deps import get_current_user
from app.models import (
    Chapter, ChapterReference, ChapterVersion, Character, Novel, NovelMemo,
    StudioAction, StudioMessage, StudioThread, User,
)
from app.routers.studio import router
from test_context_and_chapters import DatabaseCase, RecordingLLM

_STREAM = {"Accept": "application/json, application/x-ndjson"}


class StudioTest(DatabaseCase):
    def setUp(self) -> None:
        super().setUp()
        self.user_id = self.user.id
        self.identity = self.user_id
        self.nid, self.cid = self.novel.id, self.chapters[1].id
        self.scope = {"novel_ids": [self.nid], "chapter_id": self.cid}
        app = FastAPI()
        app.include_router(router)

        def sessions() -> Iterator[Session]:
            with Session(self.engine, autoflush=False) as session:
                yield session

        def current_user() -> User:
            with Session(self.engine) as db:
                return db.get(User, self.identity)

        app.dependency_overrides[get_db] = sessions
        app.dependency_overrides[get_current_user] = current_user
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.model = RecordingLLM()
        self.resolver = self.enterContext(patch("app.services.studio_agent._resolve_model", return_value=self.model))
        self.root = "/studio/threads"

    def new(self, **body: object) -> str:
        response = self.client.post(self.root, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return self.root + "/" + str(response.json()["id"])

    def propose(self, url: str, *actions: dict, **fields: object) -> list[dict]:
        self.model.response = json.dumps({"content": "创作建议", "actions": actions}, ensure_ascii=False)
        response = self.client.post(url + "/messages", json={"message": "创作一些新内容", **fields})
        self.assertEqual(response.status_code, 200, response.text)
        details = response.json()
        self.assertEqual(details["messages"][-2]["role"], "user")
        self.assertEqual(details["messages"][-1]["role"], "assistant")
        return details["messages"][-1]["actions"]

    def decide(self, url: str, action: dict, operation: str, expected: int = 200, **body: object) -> dict:
        response = self.client.post(f"{url}/actions/{action['id']}/{operation}", json=body)
        self.assertEqual(response.status_code, expected, response.text)
        self.db.expire_all()
        return response.json()

    def test_migration_idempotent(self) -> None:
        from app import main

        names = ["studio_preferences", "studio_threads", "studio_messages", "studio_actions"]
        for name in reversed(names):
            Base.metadata.tables[name].drop(self.engine)
        with patch.object(main, "engine", self.engine), patch.object(main.settings, "database_url", "sqlite://"):
            main._migrate_sqlite()
            main._migrate_sqlite()
        self.assertTrue(set(names).issubset(inspect(self.engine).get_table_names()))

    def test_brainstorm_history_seed_edit_and_recoverable_undo(self) -> None:
        prefs = "/studio/preferences"
        self.assertEqual(self.client.get(prefs).json(), {"instructions": ""})
        self.assertEqual(self.client.put(prefs, json={"instructions": "写得克制一点"}).status_code, 200)
        url = self.new()
        seed = {"title": "失物夜班", "genre": "推理", "outline": "失主、底片、小姨",
                "characters": [{"name": "许冬", "profile": "夜班"}],
                "chapters": [{"title": "车票", "content": "她核对日期。"}, {"title": "底片", "content": "次日。"}]}
        original = self.propose(url, {"kind": "create_novel", "payload": seed}, message="夜班有个谜团")[0]
        self.assertIsNone(original["novel_id"])
        self.assertNotIn("body", original["payload"])
        self.assertNotIn("checkpoint", original)
        self.assertEqual(self.db.query(Novel).count(), 2)
        changed = {**seed, "title": "另一个谜团"}
        revision = self.propose(url, {"kind": "create_novel", "payload": changed})[0]
        prompt = json.loads(self.model.prompts[-1])
        self.assertEqual(prompt["author_preferences"], "写得克制一点")
        self.assertEqual(prompt["history"][-1]["actions"][0]["payload"]["title"], seed["title"])
        self.decide(url, original, "dismiss")
        self.decide(url, original, "apply", 409)
        applied = self.decide(url, revision, "apply", payload={"title": "失物夜班·上"})
        self.assertEqual(applied["title"], "夜班有个谜团")
        self.assertEqual(applied["messages"][-1]["actions"][0]["status"], "applied")
        book_id = applied["novel_ids"][0]
        book = self.db.get(Novel, book_id)
        self.assertEqual((book.title, len(book.memos), len(book.chapters)), ("失物夜班·上", 1, 2))
        self.assertEqual(book.memos[0].body, seed["outline"])
        self.assertEqual(book.characters[0].profile, "夜班")
        self.assertEqual(book.chapters[0].id, applied["chapter_id"])
        self.assertEqual(self.decide(url, revision, "apply")["novel_ids"], [book_id])
        self.assertEqual(self.db.query(Novel).count(), 3)
        self.assertEqual(self.client.get(url).json()["messages"], applied["messages"])
        undone = self.decide(url, revision, "undo")
        self.assertEqual(undone["novel_ids"], [])
        self.assertTrue(book.is_archived)
        self.assertIsNone(undone["chapter_id"])
        self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertEqual(self.client.get(url).status_code, 404)
        for model in (StudioThread, StudioMessage, StudioAction):
            self.assertEqual(self.db.query(model).count(), 0)
        self.assertEqual(self.db.query(Novel).count(), 3)

    def test_editor_scope_switch_offline_lookup_and_author_isolation(self) -> None:
        url = self.new(novel_ids=[self.nid, self.other.id])
        response = self.client.post(url + "/messages", json={"message": "查看目录"})
        self.assertEqual(response.status_code, 200, response.text)
        entries = response.json()["messages"][-1]["links"]
        self.assertEqual({entry["novel_id"] for entry in entries}, {self.nid, self.other.id})
        self.resolver.assert_not_called()
        self.assertEqual(self.client.patch(url, json=self.scope).json()["chapter_id"], self.cid)
        read = self.client.post(url + "/messages", json={"message": "本章正文"}).json()["messages"][-1]
        self.assertIn(self.chapters[1].content, read["content"])
        self.resolver.assert_not_called()
        self.assertEqual(self.client.patch(url, json={"novel_ids": [self.other.id], "chapter_id": self.cid}).status_code, 404)
        self.assertIsNone(self.client.patch(url, json={"novel_ids": [self.other.id]}).json()["chapter_id"])
        self.assertEqual(self.client.patch(url, json={"title": "改名"}).json()["title"], "改名")
        self.client.put("/studio/preferences", json={"instructions": "私人偏好"})
        other = User(email="another@example.invalid", hashed_password="none")
        self.db.add(other)
        self.db.commit()
        self.identity = other.id
        self.assertEqual(self.client.get("/studio/preferences").json(), {"instructions": ""})
        self.assertEqual(self.client.get(self.root).json(), [])
        for method, path, data in [("GET", url, None), ("PATCH", url, {"title": "测试"}), ("DELETE", url, None),
                                   ("POST", self.root, self.scope), ("POST", url + "/cancel", {}),
                                   ("POST", url + "/messages", {"message": "查看目录"}),
                                   ("POST", url + "/actions/1/apply", {})]:
            self.assertEqual(self.client.request(method, path, json=data).status_code, 404, (method, path))
        self.resolver.assert_not_called()

    def test_stale_tab_cannot_send_or_overwrite_the_new_scope(self) -> None:
        url = self.new()
        previous = {"novel_ids": [], "chapter_id": None}
        for current in [
            self.scope,
            {**self.scope, "chapter_id": self.chapters[0].id},
            {"novel_ids": [self.nid, self.other.id], "chapter_id": None},
            {"novel_ids": [self.other.id, self.nid], "chapter_id": None},
        ]:
            switch = self.client.patch(url, json={**current, "expected_scope": previous})
            self.assertEqual(switch.status_code, 200, switch.text)
            stale = self.client.post(url + "/messages", json={"message": "写一章", "expected_scope": previous})
            self.assertEqual(stale.status_code, 409, stale.text)
            self.assertIn("刷新", stale.json()["detail"])
            overwrite = self.client.patch(url, json={
                **previous, "title": "不应改名", "expected_scope": previous,
            })
            self.assertEqual(overwrite.status_code, 409, overwrite.text)
            self.assertEqual(self.client.get(url).json(), switch.json())
            previous = current
        self.resolver.assert_not_called()
        self.propose(url, expected_scope=previous)
        self.assertEqual(len(self.model.prompts), 1)

    def test_apply_retry_compares_edits_to_accepted_payload(self) -> None:
        url = self.new()
        proposal = self.propose(url, {"kind": "create_novel", "payload": {
            "title": "原标题", "chapters": [{"content": "开场"}],
        }})[0]
        edits = {"title": "  定稿  "}
        accepted = self.decide(url, proposal, "apply", payload=edits)
        for retry in [{}, {"payload": edits}, {"payload": {"title": "定稿", "chapters": [{"content": "开场"}]}}]:
            self.assertEqual(self.decide(url, proposal, "apply", **retry), accepted)
        for conflict in [{"chapters": [{"content": "另一版"}]}, proposal["payload"]]:
            self.decide(url, proposal, "apply", 409, payload=conflict)
        self.assertEqual(self.client.get(url).json(), accepted)
        self.assertEqual(self.db.query(Novel).filter_by(title="定稿").count(), 1)
        self.assertEqual(self.db.get(Chapter, accepted["chapter_id"]).content, "开场")

    def test_revise_append_snapshot_versions_and_deduplication(self) -> None:
        url = self.new(**self.scope)
        action = {"kind": "append_chapter", "novel_id": self.nid, "chapter_id": self.cid,
                  "payload": {"content": "新段落。"}}
        uuid = str(uuid4())
        draft = self.propose(url, action, request_id=uuid)[0]
        self.assertEqual(self.propose(url, action, request_id=uuid), [draft])
        self.assertEqual(len(self.model.prompts), 1)
        self.assertEqual(self.client.post(url + "/messages", json={"message": "另一句", "request_id": uuid}).status_code, 409)
        self.assertEqual(draft["before"]["content"], "正文2")
        self.decide(url, draft, "apply", 422, payload={"chapter_id": self.chapters[2].id, "content": "其他"})
        self.decide(url, draft, "apply", 422, payload={"genre": "测试"})
        self.decide(url, draft, "apply", 422, kind="delete_chapter")
        self.decide(self.new(**self.scope), draft, "apply", 404)
        self.decide(url, draft, "apply", payload={"content": "修订后的段落。"})
        self.assertEqual(self.db.get(Chapter, self.cid).content, "正文2\n\n修订后的段落。")
        self.assertEqual(self.db.query(ChapterVersion).one().content, "正文2")
        self.decide(url, draft, "undo")
        self.assertEqual(self.db.get(Chapter, self.cid).content, "正文2")
        self.assertEqual(self.db.query(ChapterVersion).count(), 2)
        revision = self.propose(url, {**action, "kind": "revise_chapter"})[0]
        self.decide(url, revision, "apply")
        self.assertEqual(self.db.get(Chapter, self.cid).content, "新段落。")
        self.db.get(Chapter, self.cid).content = "作者手改"
        self.db.commit()
        self.decide(url, revision, "undo", 409)
        self.assertEqual(self.db.get(Chapter, self.cid).content, "作者手改")

    def test_conflict_while_generating_and_stale_selection(self) -> None:
        url = self.new(**self.scope)
        self.chapters[1].content = "🚂甲乙甲"
        self.db.commit()
        action = {"kind": "revise_chapter", "chapter_id": self.cid, "payload": {"content": "丙"}}
        draft = self.propose(url, action, selection="甲", selection_start=4)[0]
        self.assertEqual(draft["payload"]["content"], "🚂甲乙丙")
        for params in [{"selection": "甲"}, {"selection": "甲", "selection_start": 3}]:
            self.assertGreaterEqual(self.client.post(url + "/messages", json={"message": "改写", **params}).status_code, 400)
        self.chapters[1].content = "新的段落"
        self.db.commit()
        self.decide(url, draft, "apply", 409)
        self.assertEqual(self.client.post(url + "/messages", json={
            "message": "继续写", "expected_revision": "stale"}).status_code, 409)

        def edit_during_stream(*args: object) -> RecordingLLM:
            self.chapters[1].content = "写作页刚刚手改"
            self.db.commit()
            return self.model

        self.resolver.side_effect = edit_during_stream
        changed = self.propose(url, action)[0]
        self.assertEqual(changed["before"]["content"], "新的段落")
        self.decide(url, changed, "apply", 409)
        self.assertEqual(self.chapters[1].content, "写作页刚刚手改")
        self.assertEqual(self.db.query(ChapterVersion).count(), 0)

    def test_create_chapter_attach_trash_restore_and_preserve_scope(self) -> None:
        url = self.new(novel_ids=[self.nid, self.other.id], chapter_id=self.cid)
        draft = self.propose(url, {"kind": "create_chapter", "novel_id": self.other.id,
                                   "payload": {"title": "另一章", "content": "正文"}})[0]
        applied = self.decide(url, draft, "apply")
        self.assertEqual(applied["novel_ids"], [self.other.id, self.nid])
        new_id = applied["chapter_id"]
        self.assertEqual(self.db.get(Chapter, new_id).novel_id, self.other.id)
        before = self.decide(url, draft, "undo")
        self.assertEqual(before["chapter_id"], self.cid)
        self.assertEqual(before["novel_ids"], [self.nid, self.other.id])
        self.assertIsNone(self.db.scalar(select(Chapter.id).filter_by(id=new_id)))
        delete = self.propose(url, {"kind": "delete_chapter", "chapter_id": self.cid})[0]
        self.assertIsNone(self.decide(url, delete, "apply")["chapter_id"])
        self.assertIsNone(self.db.scalar(select(Chapter.id).filter_by(id=self.cid)))
        self.assertEqual(self.decide(url, delete, "undo")["chapter_id"], self.cid)
        self.assertEqual(self.db.get(Chapter, self.cid).content, "正文2")

    def test_metadata_archive_character_and_notes(self) -> None:
        url = self.new(**self.scope)
        edit, person, note = self.propose(
            url, {"kind": "update_novel", "payload": {"title": "新作", "outline": "三章大纲"}},
            {"kind": "create_character", "payload": {"name": "许秋", "profile": "姐姐"}},
            {"kind": "create_memo", "payload": {"title": "伏笔", "body": "车票"}},
        )
        for draft in (edit, person, note):
            self.decide(url, draft, "apply")
        self.assertEqual(self.novel.title, "新作")
        self.assertEqual(self.db.query(NovelMemo).count(), 2)
        self.decide(url, edit, "undo")
        self.assertEqual(self.novel.title, "测试作品")
        self.decide(url, note, "undo")
        self.assertEqual(self.db.query(NovelMemo).count(), 0)
        character = self.db.query(Character).one()
        self.db.add(ChapterReference(chapter_id=self.cid, kind="person", source_id=character.id))
        self.db.commit()
        self.decide(url, person, "undo", 409)
        self.assertEqual(self.db.query(Character).one().name, "许秋")
        for kind in ("archive_novel", "unarchive_novel"):
            draft = self.propose(url, {"kind": kind})[0]
            self.decide(url, draft, "apply")
            self.assertEqual(self.novel.is_archived, kind == "archive_novel")
        self.decide(url, draft, "undo")
        self.assertTrue(self.novel.is_archived)

    def test_unbound_multi_book_turn_keeps_both_targets_and_respects_later_scope_change(self) -> None:
        url = self.new()
        ids = [self.nid, self.other.id]
        first, second = self.propose(
            url, *[{"kind": "create_chapter", "novel_id": nid, "payload": {"title": f"续章{nid}"}} for nid in ids],
            message="分别给《测试作品》和《另一作品》各写一章",
        )
        self.assertEqual(self.client.get(url).json()["novel_ids"], ids)
        self.assertEqual(self.decide(url, first, "apply")["novel_ids"], ids)
        self.client.patch(url, json={"novel_ids": [self.nid]})
        self.decide(url, second, "apply", 409)
        self.client.patch(url, json={"novel_ids": ids})
        self.assertEqual(self.decide(url, second, "apply")["novel_ids"], ids[::-1])
        self.decide(url, first, "undo")
        restored = self.decide(url, second, "undo")
        self.assertEqual(restored["novel_ids"], ids)
        self.assertIsNone(restored["chapter_id"])

    def test_invalid_suggestions_and_provider_errors_release_lock(self) -> None:
        url = self.new(**self.scope)
        secret = "sensitive credential"
        self.resolver.side_effect = ValueError(secret)
        fail = self.client.post(url + "/messages", json={"message": "写小说"})
        self.assertEqual(fail.status_code, 502)
        self.assertNotIn(secret, fail.text)
        self.resolver.side_effect = None
        for action in [{"kind": "create_novel", "payload": {}},
                       {"kind": "create_chapter", "novel_id": self.other.id},
                       {"kind": "create_memo", "payload": {"title": "no body"}},
                       {"kind": "revise_chapter", "chapter_id": self.chapters[-1].id, "payload": {"title": secret}}]:
            self.model.response = json.dumps({"content": secret, "actions": [action]})
            response = self.client.post(url + "/messages", json={"message": "帮我处理"})
            self.assertEqual(response.status_code, 502, response.text)
            self.assertNotIn(secret, response.text)
            thread = self.client.get(url).json()
            self.assertIsNone(thread["pending_message"])
            self.assertEqual(thread["messages"], [])
        self.assertEqual(self.db.query(ChapterVersion).count(), 0)

    def test_stream_deltas_final_thread_and_idempotent_replay(self) -> None:
        url = self.new(**self.scope)
        data = {"message": "帮我续写", "request_id": str(uuid4()), "expected_scope": self.scope}
        chunks = ['<think>hidden</think>{"content":"第', '一行\\n第二行","actions":[',
                  '{"kind":"append_chapter","payload":{"content":"新版正文"}}]}']
        with patch.object(self.model, "stream_complete", return_value=(chunk for chunk in chunks)):
            response = self.client.post(url + "/messages", headers=_STREAM, json=data)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "application/x-ndjson")
        frames = [json.loads(line) for line in response.iter_lines()]
        self.assertEqual(frames[:-1], [{"t": "第"}, {"t": "一行\n第二行"}])
        thread = self.client.get(url).json()
        self.assertEqual(frames[-1], {"thread": thread})
        self.assertEqual(thread["messages"][-1]["actions"][0]["payload"], {"content": "新版正文"})
        replay = self.client.post(url + "/messages", headers=_STREAM, json=data)
        self.assertEqual(replay.json(), {"thread": thread})
        self.assertEqual(self.client.post(url + "/messages", json=data).json(), thread)
        self.resolver.assert_called_once()

    def test_stream_safe_errors_and_auth_before_response(self) -> None:
        url = self.new(**self.scope)
        endpoint = url + "/messages"
        data = {"message": "给我一个故事"}
        conflict = self.client.post(endpoint, headers=_STREAM, json={**data, "expected_revision": "stale"})
        self.assertEqual(conflict.json()["status"], 409)
        self.resolver.assert_not_called()
        self.resolver.side_effect = RuntimeError("sensitive credential")
        failed = self.client.post(endpoint, headers=_STREAM, json=data)
        self.assertEqual(failed.json()["status"], 502)
        self.assertTrue(failed.json()["error"])
        self.assertNotIn("sensitive credential", failed.text)
        thread = self.client.get(url).json()
        self.assertIsNone(thread["pending_message"])
        self.assertEqual(thread["messages"], [])
        other = User(email="stranger@example.invalid", hashed_password="none")
        self.db.add(other)
        self.db.commit()
        self.identity = other.id
        self.assertEqual(self.client.post(endpoint, headers=_STREAM, json=data).status_code, 404)
        self.resolver.assert_called_once()

    def test_stream_explicit_stop_discards_partial_result(self) -> None:
        url = self.new()
        data = {"message": "开始写作", "request_id": str(uuid4())}
        entered, resume = threading.Event(), threading.Event()

        def pause(*args: object, **kwargs: object) -> Iterator[str]:
            yield '{"content":"开头'
            entered.set()
            if not resume.wait(5):
                raise TimeoutError
            yield '结尾","actions":[]}'

        with patch.object(self.model, "stream_complete", side_effect=pause), ThreadPoolExecutor(1) as pool:
            pending = pool.submit(self.client.post, url + "/messages", headers=_STREAM, json=data)
            try:
                self.assertTrue(entered.wait(5))
                cancel = self.client.post(url + "/cancel", json={"request_id": data["request_id"]})
                self.assertIsNone(cancel.json()["pending_message"])
            finally:
                resume.set()
            frames = [json.loads(line) for line in pending.result(timeout=5).iter_lines()]
        self.assertEqual(frames[0], {"t": "开头"})
        self.assertEqual(frames[-1]["status"], 409)
        self.assertEqual(self.client.get(url).json()["messages"], [])

    def test_stream_disconnect_finishes_in_an_independent_session(self) -> None:
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = create_engine(f"sqlite:///{temporary}/stream.db", pool_size=1, max_overflow=0,
                                    pool_timeout=1, connect_args={"check_same_thread": False})
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        with Session(self.engine) as seed:
            user = User(email="stream@example.invalid", hashed_password="unused")
            seed.add(user)
            seed.commit()
            self.identity = user.id
        url = self.new()
        resume = threading.Event()
        data = {"message": "讲个故事", "request_id": str(uuid4())}

        def pause(*args: object, **kwargs: object) -> Iterator[str]:
            yield '{"content":"开头'
            if not resume.wait(5):
                raise TimeoutError
            yield '结尾","actions":[]}'

        async def disconnect() -> None:
            # TestClient buffers the entire body. Drop a real ASGI consumer
            # after its first delta instead, while the model is still waiting.
            incoming = asyncio.Queue()
            incoming.put_nowait({"type": "http.request", "body": json.dumps(data).encode()})
            frames = []

            async def send(event: dict) -> None:
                if event.get("body"):
                    frames.append(json.loads(event["body"]))
                    incoming.put_nowait({"type": "http.disconnect"})

            try:
                await self.client.app({
                    "type": "http", "method": "POST", "path": url + "/messages", "query_string": b"",
                    "headers": [(b"content-type", b"application/json"), (b"accept", b"application/x-ndjson")],
                }, incoming.get, send)
                self.assertEqual(frames, [{"t": "开头"}])
                self.assertEqual(self.engine.pool.checkedout(), 0)
                pending = await asyncio.to_thread(self.client.get, url)
                self.assertEqual(pending.json()["pending_request_id"], data["request_id"])
            finally:
                resume.set()

        with patch.object(self.model, "stream_complete", side_effect=pause):
            asyncio.run(disconnect())
        saved = self.client.get(url).json()
        self.assertEqual(saved["messages"][-1]["content"], "开头结尾")
        self.assertIsNone(saved["pending_message"])
        self.assertEqual(self.engine.pool.checkedout(), 0)

    def test_concurrency_cancel_retry_and_two_writers(self) -> None:
        # Independent SQLite connections are required to exercise the real write lock.
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = create_engine(f"sqlite:///{temporary}/studio.db", connect_args={"check_same_thread": False})
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        with Session(self.engine) as seed:
            user = User(email="studio@example.invalid", hashed_password="unused")
            seed.add(user)
            seed.flush()
            self.identity = user.id
            book = Novel(user_id=user.id, title="并发测试")
            seed.add(book)
            seed.flush()
            chapter = Chapter(novel_id=book.id, content="原稿")
            seed.add(chapter)
            seed.commit()
            nid, cid = book.id, chapter.id
        url = self.new(novel_ids=[nid], chapter_id=cid)
        entered, resume = threading.Event(), threading.Event()
        request = {"message": "继续写下去", "request_id": str(uuid4())}

        def wait_for_stop(*args: object) -> RecordingLLM:
            entered.set()
            if not resume.wait(10):
                raise TimeoutError
            return self.model

        with ThreadPoolExecutor(max_workers=3) as pool:
            self.resolver.side_effect = wait_for_stop
            pending = pool.submit(self.client.post, url + "/messages", json=request)
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(self.client.get(url).json()["pending_message"], request["message"])
                self.assertEqual(self.client.get(self.root).json()[0]["pending_request_id"], request["request_id"])
                self.assertEqual(self.client.post(url + "/messages", json=request).status_code, 409)
                self.assertEqual(self.client.patch(url, json={"title": "不应提交"}).status_code, 409)
                self.assertEqual(self.client.delete(url).status_code, 409)
                cancel = url + "/cancel"
                self.assertEqual(self.client.post(cancel, json={"request_id": str(uuid4())}).json()["pending_message"],
                                 request["message"])
                self.assertIsNone(self.client.post(cancel, json={"request_id": request["request_id"]}).json()["pending_message"])
                self.resolver.side_effect = None
                action = {"kind": "append_chapter", "payload": {"content": "续文"}}
                first = self.propose(url, action)[0]
                other_url = self.new(novel_ids=[nid], chapter_id=cid)
                second = self.propose(other_url, action)[0]
            finally:
                resume.set()
            self.assertEqual(pending.result(timeout=5).status_code, 409)
            self.assertEqual(len(self.client.get(url).json()["messages"]), 2)
            a = f"{url}/actions/{first['id']}/apply"
            b = f"{other_url}/actions/{second['id']}/apply"
            futures = [pool.submit(self.client.post, target, json={}) for target in (a, b)]
            outcome = [future.result(timeout=5).status_code for future in futures]
            self.assertEqual(sorted(outcome), [200, 409])
            successful = [a, b][outcome.index(200)]
            retries = [pool.submit(self.client.post, successful, json={}) for _ in range(2)]
            self.assertEqual([req.result(timeout=5).status_code for req in retries], [200, 200])
            with Session(self.engine) as verify:
                self.assertEqual(verify.get(Chapter, cid).content, "原稿\n\n续文")
                self.assertEqual(verify.query(ChapterVersion).count(), 1)

            same_draft = self.propose(url, action)[0]
            endpoint = f"{url}/actions/{same_draft['id']}/apply"
            versions = ["第一份编辑", "第二份编辑"]
            writes = [pool.submit(self.client.post, endpoint, json={"payload": {"content": text}})
                      for text in versions]
            outcome = [write.result(timeout=5).status_code for write in writes]
            self.assertEqual(sorted(outcome), [200, 409])
            with Session(self.engine) as verify:
                winner = versions[outcome.index(200)]
                self.assertEqual(verify.get(Chapter, cid).content, "原稿\n\n续文\n\n" + winner)
                self.assertEqual(verify.query(ChapterVersion).count(), 2)
