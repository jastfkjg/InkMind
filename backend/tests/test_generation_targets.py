"""Offline coverage of the shared length contract and chronological prose context."""
import asyncio
from contextvars import copy_context
import json
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from app.agent.agent_tools import (
    _build_writing_context_pack, _get_cached_writing_context_pack,
    _extract_target_word_count, init_tool_context, quality_check_chapter,
)
from app.agent.claude_orchestrator import OrchestratorSession
from app.agent.memory import NovelMemory
from app.agent.sub_agent import SubAgentExecutor, _format_context_pack
from app.agent.task_queue import AgentTask
from app.agent.tools import GenerateChapterTool
from app.generation_limits import count_characters
from app.routers.workflow import CreateWorkflowRequest
from app.schemas.chapter import ChapterGenerateIn, ChapterBatchGenerateIn
from app.schemas.background_task import CreateSingleTaskIn, CreateBatchTaskIn
from app.services.chapter_gen import build_generation_prompt
from test_context_and_chapters import DatabaseCase, RecordingLLM


@pytest.mark.parametrize('model,payload', [
    (ChapterGenerateIn, {'summary': '概要'}),
    (ChapterBatchGenerateIn, {'chapter_count': 2, 'total_summary': '概要'}),
    (CreateSingleTaskIn, {'novel_id': 1, 'summary': '概要'}),
    (CreateBatchTaskIn, {'novel_id': 1, 'chapter_count': 2, 'total_summary': '概要'}),
    (CreateWorkflowRequest, {}),
])
def test_every_api_defers_to_writer_preference_and_checks_range(model, payload):
    assert model(**payload).word_count is None
    assert model(**payload, word_count=None).word_count is None
    for target in (1000, 3000, 4000, 5000):
        assert model(**payload, word_count=target).word_count == target
    for target in (0, 800, 999, 5001, True, 3000.5, 'invalid'):
        with pytest.raises(ValidationError):
            model(**payload, word_count=target)


def test_assistant_does_not_silently_drop_out_of_range_target():
    assert _extract_target_word_count(None) == 4000
    assert _extract_target_word_count(5000) == 5000
    with pytest.raises(ValueError):
        _extract_target_word_count(6000)
    assert count_characters('甲 乙\n😀。') == 4


class GenerationTargetContextTests(DatabaseCase):
    def test_ending_uses_immediate_previous_chapter_without_summary(self):
        previous = self.chapters[3]
        previous.summary = ''
        previous.content = '不应保留的开头' + '雨' * 1200
        self.db.commit()
        memory = NovelMemory(self.db, self.novel, before_chapter=self.chapters[4])
        ending = memory.get_previous_chapter_ending()
        self.assertEqual(ending['id'], previous.id)
        self.assertEqual(ending['content'], '雨' * 1200)
        context = memory.build_context('新场景')
        self.assertIn('雨' * 1200, context)
        self.assertNotIn('不应保留的开头', context)
        self.assertNotIn(self.chapters[4].content, context)
        self.assertIsNone(NovelMemory(self.db, self.novel, before_chapter=self.chapters[0]).get_previous_chapter_ending())

    def test_equal_order_and_insert_boundaries_apply_to_ending(self):
        for chapter in self.chapters:
            chapter.sort_order = 10
        self.db.commit()
        self.assertEqual(NovelMemory(self.db, self.novel, before_chapter=self.chapters[4]).get_previous_chapter_ending()['id'], self.chapters[3].id)
        self.assertIsNone(NovelMemory(self.db, self.novel, before_sort_order=10).get_previous_chapter_ending())
        self.assertEqual(NovelMemory(self.db, self.novel, through_chapter=self.chapters[4]).get_previous_chapter_ending()['id'], self.chapters[4].id)

    def test_5000_target_and_default_reach_generation_prompts(self):
        system, _ = build_generation_prompt(self.db, self.novel, '概要', None)
        self.assertIn('4000', system)
        system, _ = build_generation_prompt(self.db, self.novel, '概要', None, word_count=5000)
        self.assertIn('5000', system)
        with self.assertRaises(ValueError):
            GenerateChapterTool(self.db, self.novel, RecordingLLM(), word_count=6000)

    def test_assistant_context_refreshes_after_editor_changes(self):
        pack = _get_cached_writing_context_pack(self.db, self.novel, chapter_summary_hint='旧方向')
        self.assertEqual(pack['style_constraints']['target_word_count'], 4000)
        self.chapters[-1].content = '编辑后的上章结尾。'
        self.db.commit()
        updated = _get_cached_writing_context_pack(self.db, self.novel, chapter_summary_hint='新方向')
        self.assertEqual(updated['style_constraints']['chapter_summary_hint'], '新方向')
        self.assertIn('编辑后的上章结尾。', _format_context_pack(updated))

    def test_assistant_uses_shared_parser_and_5000_word_prompt(self):
        class CaptureLLM(RecordingLLM):
            def stream_complete(self, system, user, *, max_tokens=None):
                self.system = system
                yield self.response
        llm = CaptureLLM('{"title":"新标题","body":"甲 乙。"}')
        executor = SubAgentExecutor(self.db, self.novel)
        pack = _build_writing_context_pack(self.db, self.novel, target_word_count=5000)
        task = AgentTask('test', 'generate_chapter', {'chapter_summary': '概要', 'context_pack': pack})
        with patch.object(executor, '_resolve_llm', return_value=llm):
            result = asyncio.run(executor.execute_generate_chapter(task))
            self.assertEqual(result['word_count'], 3)
            self.assertIn('5000', llm.system)
            llm.response = '{"body":"截断'
            with self.assertRaises(ValueError):
                asyncio.run(executor.execute_generate_chapter(task))


def test_quality_check_warns_both_sides_and_ignores_whitespace():
    for count, phrase in ((2699, '偏短'), (3301, '偏长')):
        result = asyncio.run(quality_check_chapter.handler({
            'title': '标题', 'content': '文' * count + ' ' * 1000,
            'summary': '概要', 'target_word_count': 3000,
        }))
        data = json.loads(result['content'][0]['text'])
        assert data['word_count'] == count
        assert any(phrase in issue['message'] for issue in data['issues'])


class ChapterPreferenceTests(DatabaseCase):
    def test_saved_preference_and_one_off_override_reach_chapter_prompt(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from app.database import get_db
        from app.deps import get_current_user
        from app.routers import auth, chapters

        app = FastAPI()
        app.include_router(auth.router)
        app.include_router(chapters.router)
        app.dependency_overrides[get_current_user] = lambda: self.user
        app.dependency_overrides[get_db] = lambda: self.db
        with TestClient(app) as client:
            self.assertEqual(client.get('/auth/me').json()['default_chapter_word_count'], 4000)
            saved = client.patch('/auth/me', json={
                'default_chapter_word_count': 3250, 'agent_mode': 'direct', 'enable_auto_audit': False,
            })
            self.assertEqual(saved.status_code, 200)
            self.db.expire_all()
            self.assertEqual(client.get('/auth/me').json()['default_chapter_word_count'], 3250)
            for invalid in [999, 5001, 3123.5, True]:
                response = client.patch('/auth/me', json={'default_chapter_word_count': invalid})
                self.assertEqual(response.status_code, 422)
            class PromptRecorder(RecordingLLM):
                def stream_complete(self, system, user, *, max_tokens=None):
                    self.prompts.append(system)
                    yield self.response
            llm = PromptRecorder()
            with patch.object(chapters, 'has_generation_configuration', return_value=True), \
                 patch.object(chapters, 'resolve_llm_for_user', return_value=llm):
                for route in ['generate', 'generate-sse']:
                    for params, expected in [({}, 3250), ({'word_count': 5000}, 5000), ({'word_count': None}, 3250)]:
                        response = client.post(f'/novels/{self.novel.id}/chapters/{route}', json={
                            'summary': '城门初开', 'preview': True, **params,
                        })
                        self.assertIn('"preview"', response.text)
                        self.assertIn(str(expected), llm.prompts[-1])
            self.assertEqual(client.get('/auth/me').json()['default_chapter_word_count'], 3250)

    def test_background_tasks_keep_the_target_from_submission(self):
        from app.routers import background_tasks

        self.user.default_chapter_word_count = 3250
        with patch.object(background_tasks.task_manager, 'submit_task'):
            single = background_tasks.create_single_task(
                CreateSingleTaskIn(novel_id=self.novel.id, summary='概要'), self.user, self.db)
            batch = background_tasks.create_batch_task(
                CreateBatchTaskIn(novel_id=self.novel.id, total_summary='概要', chapter_count=2),
                self.user, self.db)
            override = background_tasks.create_batch_task(
                CreateBatchTaskIn(novel_id=self.novel.id, total_summary='概要', chapter_count=2, word_count=4150),
                self.user, self.db)
        self.user.default_chapter_word_count = 2750
        self.db.commit()
        for task, expected in [(single, 3250), (batch, 3250), (override, 4150)]:
            self.assertEqual(json.loads(task.request_json)['word_count'], expected)

    def test_assistant_tools_read_the_current_target_in_a_reused_session(self):
        session = OrchestratorSession(session_id='length-test', novel_id=self.novel.id, user_id=self.user.id)
        session.target_word_count = 3250
        context = copy_context()
        context.run(init_tool_context, None, self.novel.id, '', lambda: session.target_word_count)
        sdk_context = context.copy()

        def writing_target(explicit=None):
            pack = sdk_context.run(_build_writing_context_pack, self.db, self.novel, target_word_count=explicit)
            return pack['style_constraints']['target_word_count']

        self.assertEqual(writing_target(), 3250)
        session.target_word_count = 4175
        self.assertEqual(writing_target(), 4175)
        self.assertEqual(writing_target(5000), 5000)

    def test_existing_authors_receive_default_and_keep_edits_after_migration(self):
        from app.main import _migrate_sqlite
        from sqlalchemy import text

        with self.engine.begin() as conn:
            conn.execute(text('ALTER TABLE users DROP COLUMN default_chapter_word_count'))
        with patch('app.main.engine', self.engine):
            _migrate_sqlite()
            self.db.expire_all()
            self.assertEqual(self.user.default_chapter_word_count, 4000)
            self.user.default_chapter_word_count = 3501
            self.db.commit()
            _migrate_sqlite()
        self.db.expire_all()
        self.assertEqual(self.user.default_chapter_word_count, 3501)
