async (page) => {
  if (!page.url().startsWith('http://127.0.0.1:5198/')) throw Error('Use only the isolated --demo fixture');
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const button = name => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: '章节正文', exact: true });
  const state = async () => (await page.request.get('http://127.0.0.1:18991/__test/state')).json();
  const type = page.getByRole('complementary', { name: '阅读与排版' });
  const original = await editor.inputValue();
  const { writes } = await state();
  const preferenceKeys = ['inkmind_write_body_font_size', 'inkmind_write_line_height', 'inkmind_write_line_width', 'inkmind_write_font', 'inkmind_write_shortcut', 'inkmind_read_gap'];
  const prefs = await page.evaluate(keys => keys.map(key => [key, localStorage.getItem(key)]), preferenceKeys);
  try {
    await button('阅读与排版').click();
    await type.getByRole('radio', { name: /舒展阅读/ }).check();
    await button('黑体').click();
    await type.getByRole('combobox', { name: '行宽' }).selectOption('md');
    await button('宽松').click();
    await type.getByRole('combobox', { name: '固定快捷操作' }).selectOption('append');
    const style = await editor.evaluate(el => {
      const s = getComputedStyle(el);
      return [s.fontFamily, s.fontSize, s.lineHeight, el.clientWidth];
    });
    check(style[0].includes('sans-serif') && style[1] === '19px' && style[2] === '38px' && style[3] === 660, 'Typography was not applied ' + style);
    await button('阅读预览').click();
    const preview = page.getByRole('region', { name: '阅读预览' });
    await preview.waitFor();
    check(await preview.locator('p').first().evaluate(p => getComputedStyle(p).marginBottom === '26px'), 'Paragraph gap missing in preview');
    await page.keyboard.press('Escape');
    check(!await type.isVisible() && await preview.isVisible(), 'First Escape should only close settings');
    await page.keyboard.press('Escape');
    check(await editor.inputValue() === original, 'Reading changed the manuscript');
    await page.reload();
    await editor.waitFor();
    check(await editor.evaluate(el => getComputedStyle(el).fontSize === '19px'), 'Lost the reading preset');
    await button('阅读与排版').click();
    await page.locator('.desk-pinned').click();
    await page.locator('.write-command-panel--append').waitFor();
    check(!await type.isVisible(), 'Pinned command and typography should not overlap');
    await button('创作资料').click();
    await page.locator('.write-reference-panel').waitFor();
    check(!await page.locator('.write-ai-drawer').isVisible(), 'Reference and AI panels should not overlap');
    await button('阅读与排版').click();
    check(!await page.locator('.write-reference-panel').isVisible(), 'Reference and typography should not overlap');
    await page.keyboard.press('Escape');
    for (const width of [940, 390, 320]) {
      await page.setViewportSize({ width, height: 780 });
      if (width < 900) await page.locator('#write-chapter-pane').waitFor({ state: 'hidden' });
      const next = button('下一章');
      await next.waitFor();
      const bounds = await next.boundingBox();
      check(bounds && bounds.x + bounds.width <= width, 'Next chapter clipped at ' + width + ' ' + JSON.stringify(bounds));
      const chat = button('创作对话');
      const entry = await chat.boundingBox();
      check(entry && entry.x >= 0 && entry.x + entry.width <= width, 'Chat clipped at ' + width + ' ' + JSON.stringify(entry));
      await chat.click({ trial: true });
      await button('AI 工具').click();
      await page.locator('.desk-commands').waitFor();
      check(await page.locator('.desk-commands').evaluate(el => el.scrollWidth <= el.clientWidth), 'Clipped AI tools at ' + width);
      await page.locator('.write-ai-drawer .write-ai-close').click();
    }
    check((await state()).writes.length === writes.length, 'Changing layout saved a chapter');
    return 'PASS: live typography, reading without modification, shortcuts, persistence, exclusive tools and responsive navigation';
  } finally {
    await page.evaluate(values => {
      for (const [key, value] of values) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, prefs);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
  }
}
