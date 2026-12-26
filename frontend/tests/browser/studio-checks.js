async (page) => {
  const origin = 'http://127.0.0.1:5198';
  if (!page.url().startsWith(origin + '/')) throw Error('Use only the isolated --demo fixture');
  const p = await page.context().newPage();
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const button = name => p.getByRole('button', { name, exact: true });
  const input = p.getByRole('textbox', { name: '创作对话' });
  const scope = (value, id) => value?.novel_ids?.join(',') === '901,905' && value.chapter_id === id;
  const title = '山海来信与长街灯未眠的平行叙事' + 'LongTitle'.repeat(10);
  const now = new Date().toISOString();
  const action = { id: 8, kind: 'append_chapter', novel_id: 901, chapter_id: 901, status: 'pending',
    before: { title: '山城来信', content: '她听见潮声。' }, payload: { content: '林照推开门。' } };
  const turns = [], writes = [];
  let thread, patch, cancelled, release;
  const suspended = new Promise(resolve => { release = resolve; });
  try {
    p.setDefaultTimeout(8000);
    await p.route('http://127.0.0.1:18991/novels/901/chapters/directory', async route => {
      const response = await route.fetch();
      const chapters = await response.json();
      chapters[0].title += title;
      await route.fulfill({ response, json: chapters });
    });
    await p.route('http://127.0.0.1:18991/studio/**', async route => {
      const req = route.request();
      const path = req.url().split('/studio/')[1];
      const reply = json => route.fulfill({ json });
      if (path === 'threads' && req.method() === 'GET') return reply(thread ? [thread] : []);
      if (path === 'threads') {
        thread = { ...req.postDataJSON(), id: 17, title, updated_at: now, messages: [] };
      } else if (path === 'threads/17' && req.method() === 'PATCH') {
        patch = req.postDataJSON();
        thread.chapter_id = patch.chapter_id;
        thread.novel_ids = patch.novel_ids;
      } else if (path === 'threads/17/messages') {
        const turn = req.postDataJSON();
        turns.push(turn);
        if (turns.length > 1) {
          await suspended;
          return reply({ ...thread, messages: [...thread.messages,
            { id: 3, role: 'assistant', content: '已取消请求的迟到回复', created_at: now, actions: [] }] });
        }
        thread.messages = [
          { id: 1, role: 'user', content: turn.message, created_at: now, actions: [] },
          { id: 2, role: 'assistant', content: '请审阅这一段。', created_at: now, actions: [action] },
        ];
        return route.fulfill({ contentType: 'application/x-ndjson',
          body: JSON.stringify({ t: '请审阅' }) + '\n' + JSON.stringify({ thread }) + '\n' });
      } else if (path === 'threads/17/actions/8/apply') {
        writes.push(req.postDataJSON().payload);
        action.status = 'applied';
        action.payload = writes[0];
      } else if (path === 'threads/17/cancel') cancelled = req.postDataJSON().request_id;
      else if (path !== 'threads/17') return route.fulfill({ status: 404 });
      return reply(thread);
    });
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(origin + '/chat');
    const prompt = '参考长街灯未眠的语调，续写这一章。';
    await input.fill(prompt);
    await button('选择作品').click();
    await p.getByRole('checkbox', { name: '山海来信' }).check();
    await p.getByRole('checkbox', { name: '长街灯未眠' }).check();
    await button('加入对话').click();
    await button('选章节').click();
    await p.getByRole('menuitem').filter({ hasText: '山城来信' }).click();
    await p.waitForURL(url => url.searchParams.get('chapter') === '901' && url.searchParams.get('also') === '905');
    await p.reload();
    check(await input.inputValue() === prompt, 'Changing scope or reloading lost the unsent prompt');
    await button('发送消息').click();
    await p.getByText('请审阅这一段。').waitFor();
    check(scope(thread, 901) && scope(turns[0].expected_scope, 901) && turns[0].message === prompt, 'Incorrect book or chapter scope');
    await button('查看草稿').click();
    const edited = '林照把信夹进地图，推开了北门。';
    await p.getByRole('textbox', { name: '从这里开始续写' }).fill(edited);
    check(writes.length === 0, 'Draft was applied before approval');
    await p.getByRole('button', { name: /确认写入/ }).click();
    await p.locator('.studio-review').waitFor({ state: 'hidden' });
    check(writes.length === 1 && writes[0].content === edited, 'Approval must use the author’s edited version exactly once');
    await p.locator('.studio-top strong').filter({ hasText: title }).waitFor();
    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: 780 });
      const clipped = await p.evaluate(() => [...document.querySelectorAll('.studio-page, .studio-top, .studio-log, .studio-input-actions, .studio-threads')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      check(!clipped.length, 'Long title caused horizontal overflow at ' + width + ' in ' + clipped.join(', '));
      await button('选章节').click({ trial: true });
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await button('选章节').click();
    await p.getByRole('menuitem').filter({ hasText: '失落的驿路' }).click();
    await button('选章节').filter({ hasText: '失落的驿路' }).waitFor();
    check(scope(patch, 902) && scope(patch.expected_scope, 901), 'Changing chapters must send the previous scope');
    await input.fill('概括第二章。');
    const sending = p.waitForRequest(req => req.url().endsWith('/threads/17/messages'));
    await button('发送消息').click();
    const request = await sending;
    const next = '下一条输入还没有写完。';
    await input.fill(next);
    await button('停止生成').click();
    await button('发送消息').waitFor();
    check(scope(turns[1].expected_scope, 902) && cancelled === turns[1].request_id, 'Cancelled the wrong turn or used the wrong chapter');
    release();
    // Cancelling may abort the connection before the response reaches the tab.
    const late = await request.response();
    if (late) await late.finished();
    else check(/aborted|cancel/i.test(request.failure()?.errorText), 'Unexpected failure for the cancelled request');
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check(await input.inputValue() === next && !await p.getByText('已取消请求的迟到回复').isVisible(), 'Cancellation or late completion overwrote the next draft');
    await p.reload();
    await p.getByText(edited).waitFor();
    check(await input.inputValue() === next, 'Reload lost the thread draft');
    await p.locator('.studio-new').click();
    await p.waitForURL(origin + '/chat');
    await p.locator('.studio-empty h1').waitFor();
    check(!await input.inputValue() && !await p.getByRole('log').isVisible(), 'New chat inherited the old conversation');
    await p.locator('.studio-topic').click();
    await p.getByText(edited).waitFor();
    check(await input.inputValue() === next, 'Returning to history lost the unfinished input');
    return 'PASS: multi-book scope, editable review, thread history, narrow layouts, cancellation and late completion';
  } finally {
    release();
    await p.close();
  }
}
