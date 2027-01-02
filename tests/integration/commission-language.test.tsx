import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { PlayerCommission } from '../../web/src/PlayerCommission.js';
import { singleDirtRequest } from '../../src/server/commission-intent.js';

function render(zh: boolean, state: 'ready' | 'declined', fixed = false) {
  const entry = { scope: {}, fixed, view: {state}, live: true, question: '', linked: true, consent: false } as unknown as React.ComponentProps<typeof PlayerCommission>['entry'];
  return renderToStaticMarkup(<PlayerCommission entry={entry} zh={zh} />);
}

it.each([true, false])('explains the single goal and does not attribute every refusal to the model (zh=%s)', zh => {
  const ready = render(zh, 'ready');
  expect(ready).toContain(zh ? '只写一个要求' : 'Make just one request');
  expect(ready).toContain(zh ? '另行确认' : 'separate approval');
  expect(ready).toContain(zh ? '可能计费' : 'charges may apply');
  // Keep both visible examples usable without importing server code into the UI.
  const example = zh ? '再采集 1 块泥土。' : 'collect 1 more dirt block.';
  const placeholder = zh ? '帮我再采集 1 块泥土' : 'Collect 1 more dirt for me';
  expect(ready).toContain(example);
  expect(ready).toContain(`placeholder="${placeholder}"`);
  expect(singleDirtRequest(example)).toBe(true);
  expect(singleDirtRequest(placeholder)).toBe(true);
  const declined = render(zh, 'declined');
  expect(declined).not.toMatch(/模型未接受|Model declined|<button|<textarea/);
  expect(declined).toContain(zh ? '未能确认' : 'could not confirm');
  expect(declined).toContain(zh ? '未执行游戏操作' : 'No game action');
  expect(declined).toContain(zh ? '机会已用完' : 'attempt is spent');
  expect(render(zh, 'ready', true)).not.toMatch(/只写一个要求|Make just one request|laneai/);
});
