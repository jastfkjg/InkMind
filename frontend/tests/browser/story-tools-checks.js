async (page) => {
  const origin = 'http://127.0.0.1:5198/';
  const api = 'http://127.0.0.1:18991';
  if (!page.url().startsWith(origin)) throw Error('Use only the isolated --demo fixture');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const memories = page.locator('.story-memory');
  const items = memories.locator('article');
  const context = page.locator('.story-context');
  const fresh = [
    ['character', '林照的发现', '林照尝出银杏叶上白色的颗粒是盐。'],
    ['foreshadow', '北门的警告', '送信老人提醒林照今天别走北门，原因尚不明。'],
    ['chapter', '迟到的潮声', '林照在山城听见了潮水声。'],
  ].map(([layer, title, content], i) => ({
    layer, title, content, source_chapter_id: 901, status: 'pending', stale: false, volume: '',
    id: 10 + i, novel_id: 901, secret: false, reveal_chapter_id: null,
  }));
  let list = [{ ...fresh[0], source_chapter_id: 902, title: '其他章节', id: 20 }];
  const extraction = [];
  const reviews = [];
  const route = api + '/novels/901/memories**';
  const handler = async route => {
    const req = route.request();
    const body = req.method() === 'GET' ? null : req.postDataJSON();
    if (req.url().endsWith('/extract')) {
      extraction.push(body);
      list = [...fresh, ...list];
      return route.fulfill({ json: fresh });
    }
    if (req.url().endsWith('/review')) {
      reviews.push(body);
      if (body.action === 'ignore') list = list.filter(row => !body.ids.includes(row.id));
      else list = list.map(row => body.ids.includes(row.id) ? { ...row, status: 'confirmed' } : row);
    } else if (req.method() === 'POST') {
      const entry = { ...body, id: 27, novel_id: 901, status: 'confirmed', stale: false };
      list.unshift(entry);
      return route.fulfill({ json: entry });
    }
    await route.fulfill({ json: list });
  };
  await page.route(route, handler);
  try {
    await page.goto(origin + 'novels/901/write?chapter=901');
    const editor = page.getByRole('textbox', { name: '章节正文', exact: true });
    await button('续一句').waitFor();
    await editor.fill((await editor.inputValue()) + '她屏住了呼吸。');
    await page.locator('.write-summary-toggle').click();
    await page.locator('.story-finish').click();
    await page.getByRole('dialog').waitFor();
    check(extraction.length === 0, 'A save or opening the review started extraction');
    await button('保存并提取').click();
    await button('全部确认 · 3').waitFor();
    check(extraction.length === 1 && extraction[0].chapter_id === 901 &&
      extraction[0].expected_revision.startsWith('saved-'), 'Did not extract the saved revision');
    check(reviews.length === 0 && await items.count() === 3, 'Auto approval or unscoped suggestions');
    await page.locator('.write-summary-toggle').click();
    await page.screenshot({ path: '/tmp/inkmind-memory.png' });
    await button('忽略', items.last()).click();
    await button('全部确认 · 2').waitFor();
    await button('确认', items.first()).click();
    await button('全部确认 · 1').click();
    await memories.getByText('没有待确认的建议。').waitFor();
    check(reviews.map(r => r.ids.join()).join() === '12,10,11', 'Review changed another chapter');
    await button('新增', memories).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('如 北门失踪案').fill('父亲的去向');
    await dialog.locator('textarea').fill('他从未离开山城。');
    await dialog.getByRole('checkbox').check();
    await dialog.locator('select').last().selectOption('904');
    await dialog.locator('.ant-btn-primary').click();
    await memories.getByText('父亲的去向').waitFor();
    check(list[0].secret && list[0].reveal_chapter_id === 904, 'Wrong release boundary');
    await button('AI 工具').click();
    await context.getByText('约 472 Tokens').waitFor();
    await context.locator('.story-context-toggle').click();
    await context.getByRole('checkbox', { name: '林照' }).uncheck();
    await button('固定在本章 · 旧驿路路线').click();
    await context.getByText('约 464 Tokens').waitFor();
    await context.getByText('旧驿路路线', { exact: true }).click();
    await context.getByText('沿山谷向东，过石桥。').waitFor();
    await page.screenshot({ path: '/tmp/inkmind-context.png' });
    await page.reload();
    await button('续一句').waitFor();
    await button('AI 工具').click();
    await context.getByText('约 464 Tokens').waitFor();
    const [request] = await Promise.all([
      page.waitForRequest(r => r.url().endsWith('/chapters/generate') && r.method() === 'POST'),
      button('生成预览').click(),
    ]);
    check(request.postDataJSON().context_keys.join() === 'background:v1,style:v1,memo:v1,memory:v1', 'Generation ignored persisted choices');
    await button('放弃预览').click();
    if (await page.locator('.write-ai-drawer').isVisible()) await page.locator('.write-ai-drawer .write-ai-close').click();
    await editor.focus();
    await editor.evaluate(el => { el.setSelectionRange(2, 15); el.dispatchEvent(new Event('select', { bubbles: true })); });
    await editor.dispatchEvent('mouseup');
    await button('选文参考资料').click();
    const modal = page.getByRole('dialog', {name: '选文参考资料'});
    await modal.getByText('约 464 Tokens').waitFor();
    await button('清空选择', modal).click();
    await modal.getByText('约 326 Tokens').waitFor();
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    const selectionRoute = api + '/novels/901/chapters/901/selection-ai';
    await page.route(selectionRoute, r => r.fulfill({ contentType: 'application/x-ndjson', body: '{"text":"候选改写"}\n' }), { times: 1 });
    const [selected] = await Promise.all([page.waitForRequest(selectionRoute), button('润色').click()]);
    check(selected.postDataJSON().context_keys.length === 0, 'Clearing a selection fell back to automatic references');
    await page.getByText('候选改写', { exact: true }).first().waitFor();
    await page.evaluate(() => localStorage.setItem('inkmind_global_theme', 'dark'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await editor.waitFor();
    await page.locator('.desk-reference:visible').click();
    await button('记忆').click();
    await memories.getByText('父亲的去向').waitFor();
    check(await memories.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Mobile memory overflow');
    await page.screenshot({ path: '/tmp/inkmind-memory-mobile.png' });
    return 'PASS: saved revision, scoped review, secret release, preview, pin/exclude, token estimate, reload and generated payload';
  } finally {
    await page.unroute(route, handler);
  }
}
