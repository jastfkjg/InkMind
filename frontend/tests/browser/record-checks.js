// Run with the Chinese --demo fixture. All edits are reverted or discarded.
async (page) => {
  const origin = 'http://127.0.0.1:5198';
  if (!page.url().startsWith(origin + '/')) throw new Error('Use only the isolated UI fixture');
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const p = await page.context().newPage();
  try {
    p.setDefaultTimeout(10000);
    const visit = route => p.goto(origin + '/novels/901/' + route);
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const directory = p.locator('.record-directory');
    const form = p.locator('.novel-form-surface');
    const title = form.locator('.record-title input');
    const waitForTitle = text => p.waitForFunction(value =>
      document.querySelector('.record-title input')?.value === value, text);

    await p.setViewportSize({ width: 1440, height: 900 });
    await visit('settings');
    await waitForTitle('山海来信');
    await button(directory, '写作风格').click();
    await p.waitForFunction(() => document.activeElement?.id === 'novelSettings_writingStyle');
    await title.fill('校验临时书名');
    await button(form, '撤销更改').click();
    await button(p.locator('.ant-popconfirm'), '撤销更改').click();
    await waitForTitle('山海来信');
    check(await button(form, '保存设置').isDisabled(), 'Reverted settings should be clean');

    await visit('people');
    const find = button(directory, '搜索姓名、人物设定或描述');
    const query = directory.getByRole('searchbox');
    await find.click();
    await query.fill('不存在的角色');
    await p.locator('.novel-search-empty').waitFor();
    await query.fill('父亲');
    await p.getByRole('heading', { name: '林照' }).waitFor();
    await p.locator('.novel-entry__edit').click();
    await waitForTitle('林照');
    check(await button(form, '保存修改').isDisabled(), 'Unchanged character must not submit');
    await title.fill('林照临时修改');
    await find.click();
    await query.fill('父亲');
    await button(directory, '林照').waitFor();
    check(!await p.getByRole('dialog').count(), 'Searching during an edit must not trigger navigation');
    await directory.getByRole('link', { name: '添加人物' }).click();
    const leave = p.getByRole('dialog', { name: '保存修改后再离开？' });
    await button(leave, '留在此页').click();
    await leave.waitFor({ state: 'hidden' });
    check(await title.inputValue() === '林照临时修改', 'Cancelled navigation lost the draft');
    await p.getByRole('link', { name: '返回列表' }).click();
    await button(leave, '放弃修改').click();
    await p.getByRole('heading', { name: '林照' }).waitFor();
    check(await query.inputValue() === '父亲', 'Returning must restore the list search');

    await visit('memos/901/edit');
    await waitForTitle('北门与旧邮路');
    await p.setViewportSize({ width: 390, height: 844 });
    const openDirectory = p.locator('.workspace-open');
    await openDirectory.click();
    await button(directory, '北门与旧邮路').click();
    await openDirectory.waitFor();
    check(await title.inputValue() === '北门与旧邮路', 'Drawer toggle lost the memo');
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Memo overflows mobile');
    return 'PASS: settings focus and reset, character search and draft guards, restored filter, mobile memo drawer';
  } finally {
    await p.close();
  }
}
