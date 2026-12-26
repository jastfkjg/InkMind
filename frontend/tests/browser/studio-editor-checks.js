async (page) => {
  const origin = 'http://127.0.0.1:5198';
  const api = 'http://127.0.0.1:18991';
  if (!page.url().startsWith(origin + '/')) throw Error('Use only the isolated --demo fixture');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const control = data => page.request.post(api + '/__test/control', { data });
  const chapter = async () => (await (await page.request.get(api + '/__test/state')).json()).chapters[0];
  const save = content => page.request.patch(api + '/novels/901/chapters/901', { data: { content } });
  const original = await chapter();
  check(original.id === 901 && original.title === '山城来信', 'Demo chapter required');
  const editor = page.getByRole('textbox', { name: '章节正文', exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const dock = page.locator('#write-studio');
  const input = dock.locator('textarea');
  const send = dock.getByRole('button', { name: '发送消息' });
  const turns = [];
  const now = new Date().toISOString();
  const thread = { id: 77, novel_ids: [901], chapter_id: 901, title: '下一段', updated_at: now, messages: [] };
  const proposal = '林照循着潮声走下石阶。';
  const action = { id: 99, kind: 'append_chapter', status: 'pending', novel_id: 901, chapter_id: 901, payload: { content: proposal } };
  let writes = 0, failRefresh = false;
  const chapterUrl = api + '/novels/901/chapters/901';
  const interceptRefresh = route => failRefresh && route.request().method() === 'GET'
    ? route.fulfill({ status: 503, json: { detail: '章节读取失败' } })
    : route.continue();
  const pattern = api + '/studio/**';
  const handle = async route => {
    const req = route.request();
    const path = req.url().slice(api.length);
    if (path === '/studio/preferences') return route.fulfill({ json: { instructions: '' } });
    if (path === '/studio/threads') return route.fulfill({ json: [thread] });
    if (path === '/studio/threads/77/messages') {
      const saved = await chapter();
      const turn = req.postDataJSON();
      turns.push({ turn, saved, scope: thread.chapter_id });
      action.before = { content: saved.content, title: saved.title };
      thread.messages.push(
        { id: thread.messages.length + 1, role: 'user', created_at: now, content: turn.message, actions: [] },
        { id: thread.messages.length + 2, role: 'assistant', created_at: now, content: '已读第' + turns.length + '段', actions: turns.length === 1 ? [action] : [] }
      );
    } else if (path === '/studio/threads/77/actions/99/apply') {
      await save(action.before.content + '\n　　' + req.postDataJSON().payload.content);
      writes++;
      failRefresh = true;
      action.status = 'applied';
    } else if (path === '/studio/threads/77/actions/99/undo') {
      await save(action.before.content);
      action.status = 'undone';
    } else if (path === '/studio/threads/77' && req.method() === 'PATCH') Object.assign(thread, req.postDataJSON());
    return route.fulfill({ json: thread });
  };
  await page.route(pattern, handle);
  await page.route(chapterUrl, interceptRefresh);
  const manuscript = origin + '/novels/901/write?chapter=901&thread=77';
  try {
    await page.goto(manuscript + '&studio=0');
    await editor.waitFor();
    check(!await dock.isVisible(), 'Manual mode should remember the thread with the panel closed');
    await editor.focus();
    await editor.evaluate(el => el.setSelectionRange(1, 5));
    await editor.dispatchEvent('mouseup');
    await button('问这段').click();
    await dock.getByRole('button', { name: '移除' }).click();
    check(await editor.evaluate(el => el.selectionStart === el.selectionEnd), 'Removing must collapse the old selection');
    await button('问助手').click();
    await page.locator('.ai-assistant-panel').waitFor();
    check(!await page.locator('.agent-selection-context').isVisible(), 'Removed text must not leak into the legacy assistant');
    await page.locator('.ai-assistant-header__close').click();
    await button('创作对话').click();
    await input.waitFor();
    await page.reload();
    await input.waitFor();
    check(!await dock.locator('.studio-quote').isVisible(), 'Removed selection must stay removed after returning');
    await input.press('Escape');
    await dock.waitFor({ state: 'hidden' });
    check(await editor.evaluate(el => el.selectionStart === el.selectionEnd), 'Closing must collapse the old selection');
    await control({ failSaves: true });
    const selected = '新的短句。';
    const text = await editor.inputValue() + '\n　　🌊' + selected;
    await editor.fill(text);
    await editor.evaluate((el, n) => el.setSelectionRange(el.value.length - n, el.value.length), selected.length);
    await editor.dispatchEvent('mouseup');
    await button('问这段').click();
    await input.fill('请接着写');
    await send.click();
    await dock.getByText(/测试网络错误/).first().waitFor();
    check(turns.length === 0 && await editor.inputValue() === text && await input.inputValue() === '请接着写',
      'Save failure must keep both drafts and block sending');
    await control({ failSaves: false });
    await send.click();
    await dock.getByText('已读第1段').waitFor();
    const { turn, saved } = turns[0];
    check(saved.content === text && turn.expected_revision === saved.revision, 'Chat must use the latest saved revision');
    check(turn.selection === selected && turn.selection_start === text.indexOf(selected), 'Exact passage and UTF-16 offset required');
    check(await editor.inputValue() === text && (await chapter()).content === text, 'Proposal modified the manuscript before confirmation');
    await control({ failSaves: true });
    const extra = text + '作者临时又写了几个字。';
    await editor.fill(extra);
    await dock.getByText('查看草稿', { exact: true }).click();
    await page.getByRole('button', { name: /确认写入/ }).click();
    await dock.getByText(/测试网络错误/).first().waitFor();
    check(action.status === 'pending' && await editor.inputValue() === extra, 'Applying must respect save failures and later edits');
    await page.keyboard.press('Escape');
    await page.locator('.studio-review').waitFor({ state: 'hidden' });
    check(await dock.isVisible(), 'Closing a review drawer must keep the conversation open');
    await control({ failSaves: false });
    await editor.fill(text);
    await dock.getByText('查看草稿', { exact: true }).click();
    await page.getByRole('button', { name: /确认写入/ }).click();
    await page.locator('.studio-review').waitFor({ state: 'hidden' });
    await dock.getByRole('button', { name: '重新加载' }).waitFor();
    check(await editor.evaluate(el => el.readOnly) && (await chapter()).content === text + '\n　　' + proposal,
      'A failed reload after confirmation must leave the stale text read-only');
    await input.press('Escape');
    await dock.waitFor({ state: 'hidden' });
    check(await editor.evaluate(el => el.readOnly) && await button('问助手').isDisabled(),
      'Closing chat must preserve the lock after a failed reload');
    failRefresh = false;
    await button('重新加载').click();
    await page.waitForFunction(value => {
      const body = document.querySelector('.editor-body');
      return body?.value === value && !body.readOnly;
    }, text + '\n　　' + proposal);
    check(writes === 1, 'Reloading must not write the action twice');
    await button('创作对话').click();
    await dock.getByRole('button', { name: /撤\s*销/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /撤\s*销/ }).click();
    await page.waitForFunction(value => document.querySelector('.editor-body')?.value === value, text);
    check((await chapter()).content === text, 'Undo must restore the editor and saved chapter together');
    await editor.focus();
    await editor.evaluate((el, n) => el.setSelectionRange(el.value.length - n, el.value.length), selected.length);
    await editor.dispatchEvent('mouseup');
    await dock.locator('.studio-quote').waitFor();
    await button('下一章').click();
    await page.waitForURL(url => url.searchParams.get('chapter') === '902' && url.searchParams.get('thread') === '77');
    await dock.locator('.studio-quote').waitFor({ state: 'hidden' });
    await input.fill('聊聊这一章');
    await send.click();
    await dock.getByText('已读第2段').waitFor();
    check(turns[1].scope === 902 && !turns[1].turn.selection, 'Changing chapter must change scope and clear selection');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.reload();
    await dock.waitFor();
    const rect = await dock.boundingBox();
    check(rect && rect.x === 0 && rect.width === 390 && rect.height === 780, 'Mobile chat must use the available viewport');
    await dock.getByRole('button', { name: '在对话页打开' }).click();
    await page.waitForURL(url => url.pathname === '/chat' && url.searchParams.get('novel') === '901'
      && url.searchParams.get('chapter') === '902' && url.searchParams.get('thread') === '77');
    const composer = page.locator('.studio-composer');
    await composer.waitFor();
    check(!await composer.locator('.studio-quote').isVisible(), 'Expanding without selection must not restore a previous quote');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(manuscript);
    await input.waitFor();
    const repeated = text + '\n　　🕯️' + selected;
    await editor.fill(repeated);
    await editor.evaluate((el, n) => el.setSelectionRange(el.value.length - n, el.value.length), selected.length);
    await editor.dispatchEvent('mouseup');
    await dock.locator('.studio-quote').waitFor();
    await input.fill('只改第二个短句');
    await dock.getByRole('button', { name: '在对话页打开' }).click();
    await page.waitForURL(url => url.pathname === '/chat' && url.searchParams.get('chapter') === '901');
    await composer.locator('.studio-quote').waitFor();
    check(await composer.locator('textarea').inputValue() === '只改第二个短句', 'Expansion must keep the unsent instruction');
    await composer.getByRole('button', { name: '发送消息' }).click();
    await page.getByText('已读第3段').waitFor();
    const expanded = turns[2];
    check(expanded.scope === 901 && expanded.turn.selection === selected &&
      expanded.turn.selection_start === repeated.lastIndexOf(selected) && expanded.saved.content === repeated &&
      expanded.turn.expected_revision === expanded.saved.revision,
      'Full-page handoff must save first and keep the exact occurrence, chapter and revision');
    return 'PASS: chat, save failures, quotes, reload recovery, apply and undo, chapter scope, mobile and full-page handoff';
  } finally {
    await page.unroute(chapterUrl, interceptRefresh);
    await control({ failSaves: false });
    await save(original.content);
    await page.unroute(pattern, handle);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + '/novels/901/write?chapter=901');
  }
}
