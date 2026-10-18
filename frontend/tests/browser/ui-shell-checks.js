// Run against the isolated --demo fixture, before retrying its failed task elsewhere.
async (page) => {
  if (!page.url().startsWith('http://127.0.0.1:5198/')) throw new Error('Fixture only');
  const base = 'http://127.0.0.1:18991';
  const p = await page.context().newPage();
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  try {
    p.setDefaultTimeout(12000);
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto('http://127.0.0.1:5198/settings');
    await p.locator('.ai-model-role').first().waitFor();
    const roles = await p.locator('.ai-model-role').evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
    check(roles.length === 2 && Math.abs(roles[0] - roles[1]) < 2, 'Desktop model roles must align');
    await p.getByRole('button', { name: 'DeepSeek · 更多', exact: true }).click();
    await p.getByRole('menuitem').filter({ hasText: '移除自定义' }).click();
    await p.getByRole('dialog').getByRole('button', { name: /^取\s*消$/ }).click();
    const initial = await (await p.request.get(base + '/__test/state')).json();
    check(initial.customLlms.some(connection => connection.provider === 'deepseek'), 'Cancel must retain connection');

    await p.getByRole('button', { name: '写作偏好', exact: true }).click();
    await p.getByRole('switch', { name: '生成后预览确认', exact: true }).click();
    await p.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '用量', exact: true }).click();
    const leave = p.getByRole('dialog', { name: '保存修改后再离开？' });
    await leave.getByRole('button', { name: '留在此页', exact: true }).click();
    check(p.url().endsWith('/settings'), 'New navigation must honor unsaved preferences');
    await p.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '用量', exact: true }).click();
    await leave.getByRole('button', { name: '放弃修改', exact: true }).click();
    await p.waitForURL('http://127.0.0.1:5198/usage');
    await p.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '任务', exact: true }).click();
    await p.getByRole('heading', { name: '后台任务', exact: true }).waitFor();
    const failed = p.locator('tbody tr').filter({ hasText: '失落的邮袋' });
    await failed.getByRole('button', { name: '失落的邮袋 · 更多', exact: true }).click();
    await p.getByRole('menuitem', { name: '查看详情', exact: true }).click();
    await p.getByRole('dialog').waitFor();
    await p.getByRole('dialog').getByRole('button', { name: /^关\s*闭$/ }).click();
    await p.getByRole('dialog').waitFor({ state: 'hidden' });
    const completed = p.locator('tbody tr').filter({ hasText: '旧驿站的来客' });
    await completed.getByRole('button', { name: '旧驿站的来客 · 更多', exact: true }).click();
    await p.getByRole('menuitem', { name: '删除', exact: true }).click();
    await p.getByRole('dialog').getByRole('button', { name: /^取\s*消$/ }).click();
    check((await (await p.request.get(base + '/__test/state')).json()).tasks.length === initial.tasks.length, 'Cancel must retain task');
    await p.request.post(base + '/__test/control', { data: { failRetry: true } });
    await failed.getByRole('button', { name: '重试未完成内容', exact: true }).click();
    await p.getByRole('alert').filter({ hasText: '测试重试失败' }).waitFor();
    await p.request.post(base + '/__test/control', { data: { failRetry: false } });
    await failed.getByRole('button', { name: '重试未完成内容', exact: true }).click();
    await failed.getByText('运行中', { exact: true }).waitFor();
    check((await (await p.request.get(base + '/__test/state')).json()).retries.includes(2), 'Retry must reach the existing API');
    return 'PASS: aligned model roles, connection deletion cancel, guarded global navigation, task detail/delete cancel, failed retry and successful retry';
  } finally {
    await p.request.post(base + '/__test/control', { data: { failRetry: false } });
    await p.close();
  }
}
