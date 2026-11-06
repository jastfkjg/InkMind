"""Offline coverage of the shared length contract and chronological prose context."""
import asyncio
import json
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from app.agent.agent_tools import (
    _build_writing_context_pack, _get_cached_writing_context_pack,
    _extract_target_word_count, quality_check_chapter,
)
from app.agent.memory import NovelMemory
from app.agent.sub_agent import SubAgentExecutor, _format_context_pack
from app.agent.task_queue import AgentTask
from app.agent.tools import GenerateChapterTool
from app.generation_limits import count_characters, normalize_word_count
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
def test_every_api_has_same_default_and_range(model, payload):
    assert model(**payload).word_count == 4000
    assert model(**payload, word_count=None).word_count == 4000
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
