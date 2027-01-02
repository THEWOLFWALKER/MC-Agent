import { expect, test } from '@playwright/test';
import { cleanupAll, startServer } from './support.js';

test.afterEach(cleanupAll);
test.use({ locale: 'zh-CN' });

test('a lost pairing retires private drafts and late agent receipts, not just the visible DOM', async ({ page }) => {
  const server = await startServer();
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  const commands: string[] = [];
  page.on('request', r => { if (r.url().endsWith('/api/v1/commands')) commands.push(r.postDataJSON().command); });
  await page.goto(server.url);
  const code = page.getByLabel('配对码');
  await code.fill(server.pairingCode);
  await page.getByRole('dialog').getByRole('button').click();
  const draft = page.getByLabel('描述目标');
  await draft.fill('private-overview');
  await button('控制').click();
  const message = page.getByLabel('发送给智能体的消息');
  const goal = page.getByLabel('目标内容');
  await goal.fill('private-goal');
  await message.fill('private-message');
  // Real response from the offline provider. Delay only its delivery to the page.
  let release!: () => void, received!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { received = r; });
  await page.route('**/api/v1/commands', async route => {
    const response = await route.fetch();
    received(); await gate; await route.fulfill({ response });
  });
  await button('发送消息').click();
  await ready;
  try {
    await page.route('**/api/v1/status', route => route.fulfill({ status:401, json:{error:{code:'unauthorized'}} }),{times:1});
    await expect(code).toBeVisible({timeout:6000});
    await expect(code).not.toBeVisible({timeout:6000});
    expect(await message.inputValue()).toBe('');
    expect(await goal.inputValue()).toBe('');
    await message.fill('new-owner');
  } finally { release(); }
  // A subsequent authorized poll must not restore local data from the retired pairing.
  await expect(message).toBeVisible({timeout:6000});
  await expect(button('发送消息')).toBeEnabled();
  expect(await message.inputValue()).toBe('new-owner');
  await expect(page.locator('body')).not.toContainText('private-message');
  await button('会话').click();
  expect(await draft.inputValue()).toBe('');
  await expect(page.locator('body')).not.toContainText('private-message');
  expect(commands).toEqual(['message']);
});

test('a transient read error preserves local text; an explicit refusal retires it', async ({ page }) => {
  const server = await startServer();
  await page.goto(server.url);
  const code = page.getByLabel('配对码');
  await code.fill(server.pairingCode);
  await page.getByRole('dialog').getByRole('button').click();
  const draft = page.getByLabel('描述目标');
  await draft.fill('not-sent');
  for (const status of [503, 403]) {
    const seen = page.waitForResponse(r => r.url().endsWith('/api/v1/status') && r.status() === status);
    await page.route('**/api/v1/status', route => route.fulfill({status,json:{error:{code:'unavailable'}}}),{times:1});
    await page.getByRole('button',{name:'刷新',exact:true}).click();
    await seen;
    if (status === 403) await expect(code).toBeVisible();
    await expect(code).not.toBeVisible({timeout:6000});
    await expect(draft).toHaveValue(status === 403 ? '' : 'not-sent');
  }
});
