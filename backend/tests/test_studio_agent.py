"""Exercise Studio's model and offline paths without contacting a provider."""
import json
from collections.abc import Iterator
from datetime import datetime
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import select

from app.config import settings
from app.models import Character, LLMUsageEvent, Novel, NovelMemo, StoryMemory, User, UserCustomLLM
from app.services import studio_agent as studio
from test_context_and_chapters import DatabaseCase, RecordingLLM


class StudioAgentTests(DatabaseCase):
    def ask(self, text: str, **options) -> dict:
        kwargs = dict(novel_ids=[], chapter_id=None, history=[], instructions="", language="zh")
        kwargs.update(options)
        return studio.generate_reply(self.db, self.user, message=text, **kwargs)

    def stub(self, *actions, content="提议") -> RecordingLLM:
        response = json.dumps({"content": content, "actions": list(actions)}, ensure_ascii=False)
        model = RecordingLLM(response)
        self.enterContext(patch.object(studio, "_resolve_model", return_value=model))
        return model

    def test_library_chapters_and_reader_without_model(self) -> None:
        other_user = User(email="other@example.invalid", hashed_password="x")
        self.db.add(other_user)
        self.db.flush()
        self.db.add(Novel(title="私密作品", user_id=other_user.id))
        self.chapters[1].deleted_at = datetime.now()
        self.db.commit()
        with patch.object(studio, "_resolve_model") as resolve:
            for request in ("查看我的作品", "我有哪些作品？", "Show my books", "List my novels", "How many books do I have?"):
                with self.subTest(request=request):
                    result = self.ask(request)
                    self.assertEqual(len(result["links"]), 2)
                    self.assertNotIn("私密作品", str(result))
            books = [self.novel.id, self.other.id]
            for request in ("列出《测试作品》和《另一作品》的章节", "查看章节目录", "List chapters"):
                with self.subTest(request=request):
                    result = self.ask(request, novel_ids=books)
                    self.assertEqual(len(result["links"]), 7)
                    self.assertNotIn("章节2", str(result))
            for request in ("查看《测试作品》第二章原文", "Read chapter 2 of 测试作品", "请帮我读一下测试作品的第 2 章"):
                with self.subTest(request=request):
                    result = self.ask(request)
                    self.assertIn("正文3", result["content"])
                    self.assertEqual(result["links"][0]["chapter_id"], self.chapters[2].id)
            result = self.ask("查看第 35 章", novel_ids=books)
            self.assertIn("没有这一章", result["content"])
            self.assertNotIn("正文", result["content"])
            result = self.ask("我想看《测试作品》第一章和第 2 章原文")
            self.assertEqual([link["chapter_id"] for link in result["links"]],
                             [self.chapters[0].id, self.chapters[2].id])
            self.assertIn("正文1", result["content"])
            self.assertIn("正文3", result["content"])
            self.assertEqual(self.ask("删除《测试作品》第 99 章")["actions"], [])
            self.assertIn("正文1", self.ask("当前章节", novel_ids=books[:1],
                                        chapter_id=self.chapters[0].id)["content"])
            resolve.assert_not_called()

    def test_ambiguous_or_unrelated_book_title_does_not_select_a_manuscript(self) -> None:
        self.novel.title = self.other.title = "夏天"
        self.db.commit()
        llm = self.stub()
        self.ask("我想写一个夏天的故事")
        self.assertEqual(json.loads(llm.prompts[0])["books"], [])
        with self.assertRaises(HTTPException) as err:
            self.ask("归档《夏天》")
        self.assertEqual(err.exception.status_code, 422)
        result = self.ask("归档《夏天》", novel_ids=[self.other.id])
        self.assertEqual(result["actions"][0]["novel_id"], self.other.id)
        self.assertEqual(len(llm.prompts), 1)

    def test_library_notes_and_characters(self) -> None:
        self.db.add_all([
            Character(novel_id=self.novel.id, name="许冬", profile="火车站职员"),
            NovelMemo(novel_id=self.novel.id, title="故事大纲", body="遗失的车票"),
        ])
        self.db.commit()
        with patch.object(studio, "_resolve_model") as resolve:
            for request in ("查看人物", "show characters"):
                self.assertIn("火车站职员", self.ask(request, novel_ids=[self.novel.id])["content"])
            for request in ("看大纲", "show my outline"):
                self.assertIn("遗失的车票", self.ask(request, novel_ids=[self.novel.id])["content"])
            resolve.assert_not_called()

    def test_follow_up_refers_to_the_library_as_displayed_and_only_proposes_management(self) -> None:
        with patch.object(studio, "_resolve_model") as resolve:
            history = [{"role": "assistant", **self.ask("查看我的作品")}]
            book_id = history[-1]["links"][0]["novel_id"]
            directory = self.ask("查看第一部作品的目录", history=history)
            self.assertEqual({link["novel_id"] for link in directory["links"]}, {book_id})
            archived = self.ask("归档第一本", history=history)
            self.assertEqual(archived["actions"][0]["novel_id"], book_id)
            self.assertFalse(self.db.get(Novel, book_id).is_archived)
            deleted = self.ask("删除《测试作品》的第二章", history=history)
            self.assertEqual(deleted["actions"][0]["chapter_id"], self.chapters[1].id)
            self.assertIsNone(self.chapters[1].deleted_at)
            resolve.assert_not_called()

    def test_continue_after_read_targets_the_displayed_chapter(self) -> None:
        history = [{"role": "assistant", **self.ask("查看《测试作品》第二章原文")}]
        self.stub({"kind": "append_chapter", "payload": {"content": "接着往前走。"}})
        follow = self.ask("接着写", history=history)
        self.assertEqual(follow["actions"][0]["chapter_id"], self.chapters[1].id)

    def test_follow_up_in_selected_book_respects_manual_chapter_switch(self) -> None:
        ids = [self.novel.id]
        history = [{"role": "assistant", **self.ask("查看第二章原文", novel_ids=ids)}]
        model = self.stub({"kind": "append_chapter", "payload": {"content": "接着写。"}})
        for prompt, current, expected in (
            ("接着写", None, self.chapters[1].id),
            ("Continue", None, self.chapters[1].id),
            ("继续写", self.chapters[3].id, self.chapters[3].id),
            ("续写第三章", self.chapters[3].id, self.chapters[2].id),
        ):
            with self.subTest(prompt=prompt):
                result = self.ask(prompt, novel_ids=ids, history=history, chapter_id=current)
                self.assertEqual(result["actions"][0]["chapter_id"], expected)
                request = json.loads(model.prompts[-1])
                self.assertEqual([x["chapter_id"] for x in request["books"][0]["chapters"]], [expected])
        result = self.ask("接着写", novel_ids=[self.other.id], history=history)
        self.assertEqual(result["actions"][0]["novel_id"], self.other.id)
        result = self.ask("参考《另一作品》的语气，续写本章", novel_ids=[self.novel.id, self.other.id],
                          chapter_id=self.chapters[2].id)
        self.assertEqual(result["actions"][0]["chapter_id"], self.chapters[2].id)
        self.assertIn("其他作品情节", model.prompts[-1])

    def test_missing_chapter_is_not_an_edit_of_the_last_chapter(self) -> None:
        ids = [self.novel.id]
        model = self.stub({"kind": "create_chapter", "payload": {"content": "新的一章"}})
        for text in ("续写第99章", "接着写第八章", "改写第0章", "Rewrite chapter 9", "Continue chapter 23"):
            with self.subTest(text=text):
                reply = self.ask(text, novel_ids=ids, chapter_id=self.chapters[1].id)
                self.assertEqual(reply["actions"], [])
                self.assertIn("没有这一章", reply["content"])
        self.assertFalse(model.prompts)
        for text in ("写第八章", "Write chapter 8"):
            reply = self.ask(text, novel_ids=ids)
            self.assertEqual(reply["actions"][0]["kind"], "create_chapter")
            self.assertIn("正文7", model.prompts[-1])
        model.response = '{"actions":[{"kind":"append_chapter","payload":{"content":"误续写"}}]}'
        with self.assertRaises(HTTPException):
            self.ask("写第八章", novel_ids=ids)

    def test_singular_requests_target_only_primary_book_and_batch_is_explicit(self) -> None:
        options = {"novel_ids": [self.novel.id, self.other.id], "chapter_id": self.chapters[1].id}
        with patch.object(studio, "_resolve_model") as resolve:
            for text in ("归档本书", "归档这部作品", "Archive this book", "查看本章原文",
                         "Read this chapter", "Delete current chapter", "删除本章"):
                with self.subTest(text=text):
                    reply = self.ask(text, **options)
                    self.assertEqual([x["novel_id"] for x in reply["links"]], [self.novel.id])
                    if "章" in text or "chapter" in text:
                        self.assertEqual(reply["links"][0]["chapter_id"], options["chapter_id"])
                    if text.startswith(("归档", "Archive")):
                        self.assertEqual([x["novel_id"] for x in reply["actions"]], [self.novel.id])
            for text in ("归档这些作品", "归档《测试作品》和《另一作品》", "Archive both books"):
                self.assertEqual([a["novel_id"] for a in self.ask(text, **options)["actions"]], options["novel_ids"])
            self.assertEqual(self.ask("删除《另一作品》本章", **options)["actions"], [])
            resolve.assert_not_called()

    def test_unbound_story_idea_does_not_send_a_coincidental_title(self) -> None:
        model = self.stub()
        for title, text in (("夏天", "我想写一个关于夏天的小说，帮我构思第一章"),
                            ("夏天", "写一本关于夏天的比较伤感的小说，试写开篇。"),
                            ("Summer", "Write a novel about summer. Brainstorm characters for chapter 1.")):
            self.novel.title = title
            self.db.commit()
            history = [{"role": "assistant", "content": "目录", "links": self.ask(f"查看《{title}》目录")["links"]}]
            self.ask(text, history=history)
            self.assertEqual(json.loads(model.prompts[-1])["books"], [])
            self.assertNotIn("正文7", model.prompts[-1])
            self.ask(f"参考《{title}》，{text}")
            self.assertEqual(json.loads(model.prompts[-1])["books"][0]["novel_id"], self.novel.id)

    def test_append_selection_inserts_after_passage_and_keeps_the_rest(self) -> None:
        chapter = self.chapters[0]
        chapter.content = "开头，中间，结尾。"
        self.db.commit()
        model = self.stub({"kind": "append_chapter", "payload": {"content": "补充"}})
        with patch.object(model, "stream_complete", wraps=model.stream_complete) as stream:
            reply = self.ask("接着选文写", novel_ids=[self.novel.id], chapter_id=chapter.id,
                             selection="中间", selection_start=3)
            self.assertIn("immediately AFTER the selected passage", stream.call_args.args[0])
        self.assertEqual(reply["actions"][0]["kind"], "revise_chapter")
        self.assertEqual(reply["actions"][0]["payload"], {"content": "开头，中间补充，结尾。"})

    def test_idea_refinement_keeps_pending_package_and_preferences(self) -> None:
        payload = {
            "title": "月台", "outline": "两个人的失物", "characters": [{"name": "许冬", "profile": "铁路职员"}],
            "chapters": [{"title": "失主", "summary": "车票", "content": "夜深了。"}],
        }
        self.user.ai_language = "en"
        llm = self.stub({"kind": "create_novel", "payload": payload})
        result = self.ask("试写一个悬疑故事", instructions="Prefer subtle dialogue")
        request = json.loads(llm.prompts[0])
        self.assertEqual(request["language"], "English")
        self.assertEqual(request["author_preferences"], "Prefer subtle dialogue")
        self.assertEqual(request["books"], [])
        self.assertNotIn(self.novel.title, llm.prompts[0])
        self.assertEqual(result["actions"][0]["payload"]["chapters"], payload["chapters"])
        result["actions"][0]["status"] = "pending"
        history = [{"role": "user", "content": "试写一个悬疑故事"}, {**result, "role": "assistant"}]
        self.ask("改成失主是姐姐。", history=history)
        self.assertIn("夜深了。", llm.prompts[-1])
        self.assertIn("pending", llm.prompts[-1])
        self.assertEqual(self.db.query(Novel).count(), 2)  # no mutation

    def test_current_chapter_memory_scope_and_server_snapshot(self) -> None:
        target = self.chapters[3]
        self.db.add_all([
            StoryMemory(novel_id=self.novel.id, layer="book", title="航班", content="当日停航", status="confirmed"),
            StoryMemory(novel_id=self.novel.id, layer="book", title="秘密", content="隐藏线索",
                        status="confirmed", secret=True),
            StoryMemory(novel_id=self.novel.id, layer="book", title="未确认", content="想法待定"),
            Character(novel_id=self.novel.id, name="石舟", profile="乘客"),
            NovelMemo(novel_id=self.novel.id, title="故事大纲", body="夏夜"),
        ])
        self.db.commit()
        llm = self.stub({"kind": "append_chapter", "payload": {"content": "海鸟再次飞过。"},
                         "_snapshot": {"revision": "fake"}})
        result = self.ask("从石舟的视角续写这一章。", novel_ids=[self.novel.id], chapter_id=target.id)
        prompt = llm.prompts[0]
        for expected in ("正文4", "乘客", "夏夜", "当日停航"):
            self.assertIn(expected, prompt)
        for forbidden in ("正文5", "情节标记7", "其他作品情节", "隐藏线索", "想法待定"):
            self.assertNotIn(forbidden, prompt)
        proposal = result["actions"][0]
        self.assertEqual(proposal["chapter_id"], target.id)
        self.assertEqual(proposal["novel_id"], self.novel.id)
        self.assertEqual(proposal["_snapshot"]["revision"], target.revision)
        self.assertEqual(proposal["_snapshot"]["chapter_before"]["content"], "正文4")
        self.assertNotIn("海鸟", target.content)

    def test_changing_the_chapter_in_chat_respects_the_earlier_position(self) -> None:
        llm = self.stub()
        self.ask("帮我看看第 2 章的动机铺垫是否充分", novel_ids=[self.novel.id], chapter_id=self.chapters[-1].id)
        request = json.loads(llm.prompts[-1])
        self.assertEqual(request["books"][0]["preceding_ending"], "正文1")
        self.assertIn("正文2", llm.prompts[-1])
        self.assertNotIn("正文7", llm.prompts[-1])
        self.assertNotIn("情节标记6", llm.prompts[-1])

    def test_multibook_management_and_ownership(self) -> None:
        llm = self.stub(
            {"kind": "archive_novel", "novel_id": self.other.id, "payload": {}},
            {"kind": "create_chapter", "novel_id": self.novel.id, "payload": {"title": "末班车", "content": "再见。"}},
        )
        answer = self.ask("归档《另一作品》，给《测试作品》新写一章。")
        self.assertEqual([a["novel_id"] for a in answer["actions"]], [self.other.id, self.novel.id])
        self.assertIn("正文7", llm.prompts[0])
        self.assertIn("其他作品情节", llm.prompts[0])
        with self.assertRaises(HTTPException) as err:
            self.ask("续写", novel_ids=[self.novel.id])
        self.assertEqual(err.exception.status_code, 502)
        with self.assertRaises(HTTPException) as err:
            self.ask("续写", novel_ids=[777])
        self.assertEqual(err.exception.status_code, 404)
        self.assertEqual(len(llm.prompts), 2)

    def test_selection_uses_utf16_and_never_applies_to_another_occurrence(self) -> None:
        target = self.chapters[0]
        target.content = "🌧春天的春天"
        self.db.commit()
        llm = self.stub({"kind": "revise_chapter", "payload": {"content": "冬天", "title": "忽略改标题"}})
        args = dict(novel_ids=[self.novel.id], chapter_id=target.id, selection="春天")
        reply = self.ask("改写", **args, selection_start=5)
        self.assertEqual(reply["actions"][0]["payload"], {"content": "🌧春天的冬天"})
        for position in (None, 1, 4, 99):
            with self.assertRaises(HTTPException) as err:
                self.ask("改写", **args, selection_start=position)
            self.assertEqual(err.exception.status_code, 409)
        self.assertEqual(len(llm.prompts), 1)

    def test_truncated_rewrites_and_invalid_outputs_are_not_prose(self) -> None:
        self.chapters[0].content = "心事" * 14000
        llm = self.stub({"kind": "revise_chapter", "payload": {"content": "不完整"}})
        with self.assertRaises(HTTPException) as err:
            self.ask("重写", novel_ids=[self.novel.id], chapter_id=self.chapters[0].id)
        self.assertEqual(err.exception.status_code, 422)
        for invalid in ('{"content": "cut', '', '{"actions":[{"kind":"unknown"}]}', '```json\n{"actions":[]'):
            llm.response = invalid
            with self.assertRaises(HTTPException) as err:
                self.ask("写一个开头")
            self.assertEqual(err.exception.status_code, 502)
        llm.response = '<think>internal</think>```json\n{"content":"可见回答"}\n```'
        self.assertEqual(self.ask("随便聊聊")["content"], "可见回答")
        with self.assertRaises(HTTPException) as err:
            self.ask("随便聊聊", should_cancel=lambda: True)
        self.assertEqual(err.exception.status_code, 409)

    def test_stream_projects_only_top_level_reply_as_chunks_arrive(self) -> None:
        model = self.stub({"kind": "create_novel", "payload": {
            "title": "车站", "chapters": [{"title": "夜", "content": "草稿正文"}],
        }})
        reply = json.dumps({"content": "上车\n🌃", "actions": json.loads(model.response)["actions"]})
        deltas: list[str] = []
        snapshots: list[str] = []

        def stream(*args, **kwargs) -> Iterator[str]:
            yield from "<think>隐藏推理</think>```json\n"
            for char in reply:
                yield char
                snapshots.append("".join(deltas))
            yield "\n```"

        with patch.object(model, "stream_complete", side_effect=stream):
            answer = self.ask("写一篇车站故事", on_text=deltas.append)
        self.assertIn("上", snapshots)
        self.assertEqual("".join(deltas), "上车\n🌃")
        self.assertEqual(answer["content"], "".join(deltas))
        self.assertEqual(answer["actions"][0]["payload"]["chapters"][0]["content"], "草稿正文")

    def test_stream_does_not_publish_nested_content_errors_or_local_queries(self) -> None:
        model = self.stub()
        deltas: list[str] = []
        self.ask("查看我的作品", on_text=deltas.append)
        model.response = '{"actions":[{"kind":"create_chapter","payload":{"content":"草稿正文"}}]}'
        self.ask("写下一章", novel_ids=[self.novel.id], on_text=deltas.append)
        for body in ('{"error":"secret"}', '{"actions":[{"payload":{"content":"cut'):
            model.response = body
            with self.assertRaises(HTTPException):
                self.ask("写下一章", on_text=deltas.append)
        self.assertEqual(deltas, [])

    def test_projection_failure_preserves_complete_response(self) -> None:
        self.stub(content="回答完整")
        deltas: list[str] = []
        with patch.object(studio.JsonStringStream, "feed", side_effect=ValueError("internal")) as feed:
            plain = self.ask("聊聊故事")
            feed.assert_not_called()
            streamed = self.ask("聊聊故事", on_text=deltas.append)
        self.assertEqual(streamed, plain)
        self.assertEqual(deltas, [])

    def test_cancel_interrupts_hidden_reasoning_and_closes_provider(self) -> None:
        state = []

        def stream(*args, **kwargs) -> Iterator[str]:
            try:
                state.append("generating")
                yield "<think>internal"
                state.append("finished")
                yield "</think>too late"
            finally:
                state.append("closed")

        model = self.stub()
        with patch.object(model, "stream_complete", side_effect=stream):
            with self.assertRaises(HTTPException) as err:
                self.ask("聊聊这本书", should_cancel=lambda: bool(state))
        self.assertEqual(err.exception.status_code, 409)
        self.assertEqual(state, ["generating", "closed"])

    def test_custom_assistant_fallback_and_metering(self) -> None:
        for field in ("anthropic_api_key", "deepseek_api_key", "openai_api_key", "qwen_api_key"):
            self.enterContext(patch.object(settings, field, None))
        self.enterContext(patch.object(settings, "desktop_mode", True))
        self.enterContext(patch("app.llm.metered_llm.count_tokens", return_value=11))
        with self.assertRaises(HTTPException) as err:
            self.ask("续写")
        self.assertEqual(err.exception.status_code, 503)
        writing = UserCustomLLM(user_id=self.user.id, provider="openai", api_key="unused")
        agent = UserCustomLLM(user_id=self.user.id, provider="anthropic", api_key="unused")
        self.db.add_all([writing, agent])
        self.db.flush()
        self.user.generation_use_custom = True
        self.user.generation_custom_llm_id = writing.id
        self.db.commit()
        with patch("app.llm.providers.get_llm_from_user_config", return_value=RecordingLLM("writing")):
            self.assertEqual(self.ask("你好")["content"], "writing")
        self.user.agent_use_custom = True
        self.user.agent_custom_llm_id = agent.id
        self.db.commit()
        with patch.object(studio, "get_llm_from_user_config", return_value=RecordingLLM("assistant")):
            self.assertEqual(self.ask("你好")["content"], "assistant")
        events = self.db.scalars(select(LLMUsageEvent).order_by(LLMUsageEvent.id)).all()
        self.assertEqual([e.provider for e in events], ["openai", "anthropic"])
        self.assertTrue(all(e.source == "custom" and e.total_tokens == 22 for e in events))
        self.assertEqual(self.user.llm_call_count, 2)
        self.assertEqual(self.user.token_quota_used, 0)

    def test_builtin_quota_and_safe_errors(self) -> None:
        self.user.token_quota = 0
        self.db.commit()
        with patch.object(settings, "anthropic_api_key", "unused"), patch.object(settings, "desktop_mode", False):
            with self.assertRaises(HTTPException) as err:
                self.ask("你好")
            self.assertEqual(err.exception.status_code, 402)
        with patch.object(studio, "_resolve_model", side_effect=RuntimeError("credential must never leak")):
            with self.assertRaises(HTTPException) as err:
                self.ask("你好")
            self.assertNotIn("credential", err.exception.detail)
