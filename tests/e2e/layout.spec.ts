import { expect, test } from '@playwright/test';
import { cleanupAll, startServer } from './support.js';

test.afterEach(cleanupAll);
test.use({ locale: 'zh-CN' });

test('Chinese pairing and workspace keep diagnostics secondary; keyboard navigation and locale switching retain the draft', async ({ page }) => {
  const server = await startServer();
  await page.goto(server.url);
  await expect(page).toHaveTitle('MC-Agent');
  await page.getByLabel('配对码').fill(server.pairingCode);
  await page.keyboard.press('Enter');
  await expect(page.getByText(/离线模拟/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '发送目标' })).toBeDisabled();
  await expect(page.locator('body')).not.toContainText('FUREVERCRAFT', {ignoreCase: true});
  await expect(page.locator('.app-bar')).not.toContainText(/cursor|gap:|profile simulated/);
  const nav = page.getByRole('navigation', { name: '工作区' });
  await expect(nav).toBeVisible();
  await page.getByLabel('描述目标').fill('保留这段中文草稿');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByLabel('Describe your goal')).toHaveValue('保留这段中文草稿');
  await page.getByRole('button', { name: '简体中文' }).click();
  await page.reload();
  await expect(nav).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: '跳到主要内容' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#workspace')).toBeFocused();
  await expect(skip).not.toBeInViewport();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 420 });
    for (const name of ['会话', '控制', '任务', '世界', '设置']) {
      const tab = nav.getByRole('button', { name, exact: true });
      await tab.focus(); await page.keyboard.press('Enter');
      await expect(tab).toHaveAttribute('aria-pressed', 'true');
      if (name === '控制') await expect(page.getByRole('button', { name: '修改目标' })).toBeVisible();
      if (name === '任务') await expect(page.getByRole('heading', { name: '执行记录' })).toBeVisible();
      if (name === '世界') await expect(page.getByRole('heading', { name: '世界观测' })).toBeVisible();
      if (name === '设置') await expect(page.getByRole('button', { name: '重新连接事件流' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    }
  }
});
