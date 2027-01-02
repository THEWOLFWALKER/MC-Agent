import { expect, test } from '@playwright/test';
import { cleanupAll, startServer } from './support.js';

test.afterEach(cleanupAll);
test.use({ locale: 'zh-CN' });

test('drag release follows the closest tab, never posts a command or clears the draft', async ({ page }) => {
  const server = await startServer();
  const commands: string[] = [];
  page.on('request', r => { if (r.url().endsWith('/api/v1/commands')) commands.push(r.method()); });
  await page.goto(server.url);
  await page.getByLabel('配对码').fill(server.pairingCode);
  await page.getByRole('dialog').getByRole('button').click();
  const draft = page.getByLabel('描述目标');
  await draft.fill('仅保留草稿');
  const rail = page.getByRole('navigation', { name: '工作区' });
  const tabs = rail.getByRole('button');
  const selected = (i: number) => expect(tabs.nth(i)).toHaveAttribute('aria-pressed','true');
  for (const [width, height] of [[800,1120], [1120,800]] as const) {
    await page.setViewportSize({width,height});
    await expect(rail).toBeInViewport();
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    const horizontal = await rail.evaluate(el => getComputedStyle(el).flexDirection === 'row');
    expect(horizontal).toBe(width < height);
    const box = (await rail.boundingBox())!;
    const end = horizontal ? box.x + box.width + 2 : box.y + box.height + 2;
    const center = async (i: number) => {
      const b = (await tabs.nth(i).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const gesture = async (reverse: boolean, cancel: boolean) => {
      const from = await center(1), to = await center(3);
      await page.mouse.move(from.x,from.y);
      await page.mouse.down();
      await page.mouse.move(horizontal ? end : from.x,horizontal ? from.y : end,{steps: 6});
      if (reverse) await page.mouse.move(to.x,to.y,{steps: 4});
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    };
    await gesture(false,false); await selected(4);
    await gesture(true,false); await selected(3);
    await gesture(false,true); await selected(3);
    await tabs.nth(1).click();
    await expect(page.getByRole('button',{name:'修改目标',exact:true})).toBeVisible();
    await tabs.first().click();
    await expect(draft).toHaveValue('仅保留草稿');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({width:320,height:640});
  await page.getByRole('button',{name:'English', exact:true}).click();
  const compact = page.getByRole('navigation').getByRole('button');
  for (let i = 0; i < 5; i++) {
    await expect(compact.nth(i)).toHaveAccessibleName((await compact.nth(i).textContent())!.trim(), {timeout:1200});
  }
  expect(commands).toEqual([]);
});
