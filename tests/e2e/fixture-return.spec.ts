import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test.use({ locale: 'zh-CN' });

for (const disconnect of [false, true]) test(`paired loopback: ${disconnect ? 'reject previous epoch mark' : 'return once to non-spawn mark'}`, async ({ page }) => {
  const code = randomBytes(20).toString('hex');
  const fault = disconnect ? ['--fixture-disconnect-on-walk', '2'] : [];
  const child = spawn(process.execPath, ['dist/cli/main.js', 'serve', '--loopback-player', ...fault, '--port', '0'], {
    env: { PATH: process.env.PATH, MINECRAFT_AGENT_PAIRING_CODE: code }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const ready = JSON.parse(line);
    expect(ready).toMatchObject({ profile: 'simulated', fixture: 'loopback-player', db: ':memory:', pairing: true });
    expect(ready.listening).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const api = `${ready.listening}/api/v1/`;
    const commands: string[] = [];
    page.on('request', req => {
      if (req.url() === `${api}commands` && req.method() === 'POST') commands.push(req.postDataJSON().command);
    });
    const read = async (path: string) => {
      const response = await page.request.get(api + path);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const send = async (text: string) => {
      await page.getByRole('textbox', { name: '发送给智能体的消息' }).fill(text);
      const receipt = page.waitForResponse(res => res.url() === `${api}commands` && res.request().method() === 'POST');
      await button('发送消息').click();
      const reply = await (await receipt).json();
      expect(reply.state, `${text}: ${reply.code}`).toBe(disconnect && text === 'walk 0 4' ? 'rejected' : 'terminal');
      return reply;
    };
    await page.goto(ready.listening);
    await page.getByRole('dialog').locator('input').fill(code);
    await page.getByRole('dialog').getByRole('button').click();
    await button('控制').click();
    const before = await read('status');
    const at = async (z: number) => {
      const status = await read('status');
      expect(status.context).toEqual(before.context);
      expect(status.body.source).toBe('simulated');
      expect(Math.abs(status.body.z - (z + 0.5))).toBeLessThanOrEqual(0.25);
    };
    expect(await read('places')).toEqual([]);
    if (!disconnect) await send('walk 0 2');
    const z = disconnect ? 0 : 2;
    await at(z);
    await send('mark here');
    const saved = await read('places');
    expect(saved).toMatchObject([{ placeId: expect.any(String), status: 'known', fresh: true, payload: { x: 0, y: 64, z } }]);
    await send('walk 0 4');
    if (disconnect) {
      await expect(button('恢复会话')).toBeEnabled();
      expect((await read('status')).session.clientState).toBe('disconnected');
      await expect.poll(async () => (await read('events')).events.map((e: { kind: string }) => e.kind)).toContain('fixture.input-released');
      await expect.poll(() => read('executions')).toMatchObject([{ skillId: 'navigate_to', status: 'canceled' }]);
      await button('恢复会话').click();
      await expect.poll(async () => (await read('status')).session.clientState).toBe('ready');
      expect((await read('status')).context.connectionEpoch).not.toBe(before.context.connectionEpoch);
    } else {
      await at(4);
      await send('mark here');
      expect(await read('places')).toEqual(saved);
      await at(4);
      await send('return here');
      await at(2);
      const runs = await read('executions');
      expect(runs).toHaveLength(3);
      expect(runs.filter((r: { skillId: string }) => r.skillId === 'return_to_place')).toMatchObject([{ status: 'succeeded' }]);
      expect(runs.filter((r: { skillId: string }) => r.skillId === 'navigate_to')).toMatchObject([{ status: 'succeeded' }, { status: 'succeeded' }]);
    }
    // Both the consumed mark and a previous connection's mark must be inert.
    const prior = await read('status');
    const executions = await read('executions');
    const effects = await read('effects');
    const ignored = await send('return here');
    expect(ignored.result.trace.flatMap((step: { toolCalls?: unknown[] }) => step.toolCalls ?? [])).toEqual([]);
    expect(await read('executions')).toEqual(executions);
    expect(await read('effects')).toEqual(effects);
    const after = await read('status');
    expect(after.context).toEqual(prior.context);
    expect(after.body).toMatchObject({ source: 'simulated', x: prior.body.x, y: prior.body.y, z: prior.body.z });
    await button('停止').click();
    await button('确认停止').click();
    await expect.poll(() => child.exitCode).toBe(0);
    expect(commands).toEqual(disconnect ? ['message', 'message', 'recover', 'message', 'stop'] : [...Array(6).fill('message'), 'stop']);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    await exited;
  }
});
