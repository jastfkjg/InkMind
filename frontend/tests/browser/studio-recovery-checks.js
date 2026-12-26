async (page) => {
  const origin = 'http://127.0.0.1:5198';
  const api = 'http://127.0.0.1:18991';
  if (!page.url().startsWith(origin + '/')) throw Error('Use only the isolated --demo fixture');
  const fixture = await (await page.request.get(api + '/__test/state')).json();
  if (fixture.chapters[0].id !== 901) throw Error('Demo chapter required');
  const p = await page.context().newPage();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const button = name => p.getByRole('button', { name, exact: true });
  const input = p.locator('.studio-composer textarea');
  const original = ('山脚下传来清脆的铃声。\n'.repeat(40) + '是盐。\n').repeat(5);
  const detail = '指尖沾着细碎的白色晶粒。';
  const action = { id: 5, kind: 'revise_chapter', status: 'pending', novel_id: 901, chapter_id: 901,
    before: { title: '山城来信', content: original }, payload: { content: original.replaceAll('是盐。', '是盐。' + detail) } };
  const thread = { id: 33, title: '山城来信', novel_ids: [901], chapter_id: 901, updated_at: new Date().toISOString(),
    messages: [{ id: 6, role: 'assistant', content: '请审阅。', actions: [action] }] };
  let release, applied;
  const suspended = new Promise(resolve => { release = resolve; });
  try {
    p.setDefaultTimeout(8000);
    await p.route(api + '/studio/**', async route => {
      const req = route.request(), path = req.url().slice(api.length);
      if (path === '/studio/threads' && req.method() === 'GET') return route.fulfill({ json: [thread] });
      if (path === '/studio/threads' && req.method() === 'POST') {
        await suspended;
        return route.fulfill({ json: { ...thread, id: 34, messages: [] } });
      }
      if (path === '/studio/threads/33/actions/5/apply') {
        applied = req.postDataJSON().payload;
        action.status = 'applied';
        action.payload = applied;
      }
      return route.fulfill({ json: thread });
    });
    await p.setViewportSize({ width: 390, height: 780 });
    await p.goto(origin + '/chat?thread=33');
    await p.locator('.studio-excerpt ins').filter({ hasText: detail }).first().waitFor();
    await button('查看草稿').click();
    const active = p.locator('.studio-change.is-current');
    const visibleChange = () => p.waitForFunction(() => {
      const target = document.querySelector('.studio-change.is-current')?.getBoundingClientRect();
      const nav = document.querySelector('.studio-review-nav')?.getBoundingClientRect();
      const body = document.querySelector('.studio-review .ant-drawer-body')?.getBoundingClientRect();
      return target && nav && body && target.top >= nav.bottom - 1 && target.bottom <= body.bottom + 1;
    });
    await visibleChange();
    await button('下一处变更').click();
    await p.getByText('第 2 / 5 处', { exact: true }).waitFor();
    await visibleChange();
    await active.getByText('保留原文').click();
    await p.reload();
    await button('查看草稿').click();
    await p.getByText('已恢复你上次的修改').waitFor();
    await p.getByText('第 2 / 5 处', { exact: true }).waitFor();
    await visibleChange();
    check(await active.locator('[aria-pressed=true]').innerText() === '保留原文', 'Lost the retained paragraph');
    await button('确认写入').click();
    await p.locator('.studio-review').waitFor({ state: 'hidden' });
    let index = 0;
    check(applied.content === original.replaceAll('是盐。', m => ++index === 2 ? m : m + detail), 'Submitted the wrong paragraphs');
    await p.setViewportSize({ width: 1360, height: 840 });
    await p.goto(origin + '/chat');
    const message = '先聊聊那条失落的邮路。';
    await input.fill(message);
    await p.locator('.studio-new').click();
    await p.getByRole('dialog').filter({ hasText: '清空还没发送的内容？' }).waitFor();
    await p.keyboard.press('Escape');
    await p.getByRole('dialog').waitFor({ state: 'hidden' });
    check(await input.inputValue() === message, 'New chat discarded an unsent prompt');
    const creating = p.waitForRequest(req => req.method() === 'POST' && req.url() === api + '/studio/threads');
    await button('发送消息').click();
    await creating;
    await p.goto(origin + '/library');
    release();
    await p.goto(origin + '/chat');
    check(await input.inputValue() === message, 'Navigating during thread creation discarded the prompt');
    return 'PASS: late-edit excerpt, mobile navigation, recovery, exact partial acceptance and interrupted draft';
  } finally {
    release();
    await p.close();
  }
}
