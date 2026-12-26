async (page) => {
  const base = 'http://127.0.0.1:5198/';
  if (!page.url().startsWith(base)) throw Error('Use only the isolated --demo fixture');
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const button = name => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: '章节正文', exact: true });
  const suggestion = page.locator('.inline-suggestion-text');
  const mode = page.getByRole('combobox', { name: '行内续写' });
  const choose = async value => {
    await button('阅读与排版').click();
    await mode.selectOption(value);
    await page.keyboard.press('Escape');
    await mode.waitFor({ state: 'hidden' });
  };
  const moveTo = async offset => {
    await editor.focus();
    await editor.evaluate((el, at) => el.setSelectionRange(at, at), offset);
  };
  const pattern = '**/chapters/*/inline-completion';
  const received = [];
  let delay;
  const respond = async route => {
    const body = route.request().postDataJSON();
    received.push(body);
    if (delay) await delay;
    await route.fulfill({ json: { text: body.variation ? '信封上没有邮票。' : '纸页还带着潮气。' } }).catch(() => {});
  };
  await page.goto(base + 'novels/901/write?chapter=901', { timeout: 90000 });
  await button('续一句').waitFor();
  const original = await editor.inputValue();
  const key = 'inkmind_inline_mode:901';
  const preference = await page.evaluate(k => localStorage.getItem(k), key);
  let release;
  await page.route(pattern, respond);
  try {
    await choose('auto');
    await moveTo(original.length);
    await page.keyboard.insertText('风来了。');
    await suggestion.waitFor();
    check(received.length === 1 && received[0].prefix.endsWith('风来了。'), 'Auto mode failed to use unsaved text');
    check((await editor.inputValue()) === original + '风来了。', 'Suggestion edited text before acceptance');
    await page.keyboard.press('Escape');
    await suggestion.waitFor({ state: 'hidden' });
    await choose('manual');
    await editor.fill(original);
    const at = original.indexOf('。') + 1;
    await moveTo(at);
    await page.keyboard.press('Control+Enter');
    await suggestion.waitFor();
    check(received[1].prefix === original.slice(0, at) && received[1].suffix === original.slice(at, at + 200), 'Wrong cursor excerpts');
    await page.keyboard.press('Alt+ArrowRight');
    await page.getByText('信封上没有邮票。', { exact: true }).waitFor();
    await page.keyboard.press('Tab');
    check(await editor.inputValue() === original.slice(0, at) + '信封上没有邮票。' + original.slice(at), 'Tab overwrote surrounding text');
    await page.keyboard.press('ControlOrMeta+z');
    check(await editor.inputValue() === original, 'Could not undo the insertion');
    await moveTo(12);
    await button('续一句').click();
    await suggestion.waitFor();
    await page.keyboard.press('ArrowLeft');
    await suggestion.waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+Enter');
    await suggestion.waitFor();
    await editor.dispatchEvent('compositionstart', { data: '' });
    await suggestion.waitFor({ state: 'hidden' });
    await editor.dispatchEvent('keydown', { isComposing: true, key: 'Enter', ctrlKey: true });
    await editor.dispatchEvent('compositionend', { data: '' });
    check(await editor.inputValue() === original && received.length === 5, 'IME handled as a writing command');

    await moveTo(11);
    delay = new Promise(resolve => { release = resolve; });
    await Promise.all([page.waitForRequest(pattern), page.keyboard.press('Control+Enter')]);
    await page.keyboard.insertText('继续');
    release();
    await page.locator('.inline-action[data-stage="idle"]').waitFor();
    const updated = await editor.inputValue();
    check(updated === original.slice(0, 11) + '继续' + original.slice(11), 'Stale completion changed text at ' + updated.indexOf('继续'));
    await editor.fill(original);
    await choose('off');
    check(await page.evaluate(k => localStorage.getItem(k), key) === 'off', 'Off mode was not persisted');
    await moveTo(12);
    await page.keyboard.insertText('关闭后');
    await page.waitForTimeout(1700);
    check(!await button('续一句').isVisible() && received.length === 6, 'Off mode requested a suggestion');
    return 'Pause, caret context, Esc, alternate, Tab, native undo, IME, cancellation and off mode passed';
  } finally {
    release?.();
    await page.unroute(pattern, respond);
    await page.evaluate(([k, value]) => value == null ? localStorage.removeItem(k) : localStorage.setItem(k, value), [key, preference]);
    if (await editor.isEditable()) await editor.fill(original);
  }
}
