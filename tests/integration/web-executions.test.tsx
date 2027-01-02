import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createControlServer } from '../../src/server/index.js';
import App from '../../web/src/App.js';

// The real App, fetch client, SSE parser and React markup run without a browser.
// Emulate hook scheduling and browser lifecycle/EventSource delivery in Node.
type Button = React.ReactElement<{ children?: React.ReactNode; onClick: () => void; disabled: boolean }>;
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, effects: [] as (() => unknown)[], buttons: [] as Button[] }));
// Observe real JSX elements without calling App outside React's renderer.
vi.mock('react/jsx-dev-runtime', async importActual => {
  const jsx = await importActual<typeof import('react/jsx-dev-runtime')>();
  return { ...jsx, jsxDEV(...args: Parameters<typeof jsx.jsxDEV>) {
    const element = jsx.jsxDEV(...args);
    if (element.type === 'button') hooks.buttons.push(element as Button);
    return element;
  } };
});
vi.mock('react', async importActual => {
  const react = await importActual<typeof import('react') & { default: typeof React }>();
  const useLayoutEffect = (effect: () => unknown) => { hooks.effects.push(effect); };
  return {
    ...react,
    default: { ...react.default, useLayoutEffect },
    useState(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === 'function' ? initial() : initial;
      return [hooks.slots[i], (next: unknown) => {
        hooks.slots[i] = typeof next === 'function' ? next(hooks.slots[i]) : next;
      }];
    },
    useRef(initial: unknown) {
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = { current: initial };
      return hooks.slots[i];
    },
    useEffect(effect: () => unknown) { hooks.effects.push(effect); },
    useLayoutEffect,
    useMemo(compute: () => unknown) { return compute(); },
    useCallback(callback: unknown) { return callback; },
  };
});

class Source extends EventTarget {
  static latest: Source;
  constructor(readonly path: string) { super(); Source.latest = this; }
  close() {}
  async connect(base: string, resume?: string, bearer?: string) {
    const response = await fetch(new URL(this.path, base), {
      signal: AbortSignal.timeout(3_000), headers: { Connection: 'close', ...(resume ? { 'Last-Event-ID': resume } : {}), ...(bearer ? { Authorization: bearer } : {}) },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('SSE ended before snapshot');
        pending += decoder.decode(chunk.value, { stream: true });
        let end: number;
        while ((end = pending.indexOf('\n\n')) !== -1) {
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          const data = /^data: (.+)$/m.exec(frame)?.[1];
          const id = /^id: (.+)$/m.exec(frame)?.[1];
          if (type && data) this.dispatchEvent(new MessageEvent(type, { data, lastEventId: id }));
          if (type === 'snapshot' && id) return id;
        }
      }
    } finally { await reader.cancel(); }
  }
}

it.each([200, 500, 401])('renders scoped SSE totals and ignores a delayed HTTP %i from the old boot', async staleStatus => {
  const nativeFetch = globalThis.fetch;
  const oldBridge = new FakeClientBridge(12, { context: { accountId: 'web-total-old' } });
  const newBridge = new FakeClientBridge(12, { context: { accountId: 'web-total-new' } });
  const oldRuntime = createRuntime({ bridge: oldBridge });
  const newRuntime = createRuntime({ bridge: newBridge });
  const oldServer = createControlServer(oldRuntime, staleStatus === 401 ? { pairing: true, cliBearer: 'offline-fixture-token' } : {});
  const newServer = createControlServer(newRuntime, staleStatus === 401 ? { pairing: true, cliBearer: 'offline-fixture-token' } : {});
  const cleanup: (() => unknown)[] = [];
  const readFailures: string[] = [];
  try {
    for (let i = 0; i < 125; i++) oldRuntime.store.saveExecution({ executionId: `web-${i}`, proposalId: `p-${i}`,
      proposalHash: `h-${i}`, status: 'succeeded', goalId: 'test', skillId: 'observe_ui', skillVersion: '1', context: oldBridge.context });
    const oldBase = await oldServer.listen({ host: '127.0.0.1', port: 0 });
    const newBase = await newServer.listen({ host: '127.0.0.1', port: 0 });
    let base = oldBase;
    let hold = false;
    const fixtureBearer = staleStatus === 401 ? 'Bearer offline-fixture-token' : undefined;
    let authorizeNew = false;
    let unblock!: () => void;
    let received!: (response: Response) => void;
    const gate = new Promise<void>(resolve => { unblock = resolve; });
    const receivedStatus = new Promise<Response>(resolve => { received = resolve; });
    const requests: Promise<unknown>[] = [];
    vi.stubGlobal('fetch', (path: string | URL, options?: RequestInit) => {
      const relative = typeof path === 'string' && path.startsWith('/');
      const defer = hold && path === '/api/v1/status';
      const headers = new Headers(options?.headers);
      headers.set('Connection', 'close');
      if (relative && fixtureBearer && !defer && (base === oldBase || authorizeNew)) headers.set('Authorization', fixtureBearer);
      if (path === '/api/v1/commands') headers.set('Origin', 'http://denied.invalid');
      const response = nativeFetch(relative ? new URL(path, base) : path, {
        ...options, headers, signal: options?.signal ?? AbortSignal.timeout(3_000),
      }).then(async res => {
        if (relative && !res.ok) readFailures.push(String(path));
        if (defer) { received(res.clone()); await gate; }
        return res;
      });
      // A failed poll aborts its sibling reads. Observe that cancellation only
      // on the test tracker; the application still receives the original promise.
      if (relative) requests.push(response.catch(error => {
        if (!options?.signal?.aborted || error?.name !== 'AbortError') throw error;
      }));
      return response;
    });
    vi.stubGlobal('EventSource', Source);
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      hidden: false, documentElement: { dataset: {}, lang: 'en' }, getElementById: () => null,
    }));
    vi.stubGlobal('window', new EventTarget());
    // Keep the English selectors deterministic even on a non-English Node host.
    vi.stubGlobal('navigator', { language: 'en-US' });
    const callInterval = vi.spyOn(globalThis, 'setInterval');
    const html = () => {
      hooks.index = 0; hooks.effects = []; hooks.buttons = [];
      return renderToStaticMarkup(<App />);
    };
    const button = (label: string) => {
      html();
      return hooks.buttons.find(node => React.Children.toArray(node.props.children).filter(child => typeof child === 'string').join('') === label);
    };
    const metric = () => /<span class="metric-value">([^<]+)<\/span><span class="metric-label">Executions<\/span>/.exec(html())?.[1];
    const settled = async () => {
      await Promise.all(requests.splice(0));
      await vi.waitFor(() => expect(html()).toContain('aria-busy="false"'));
    };
    expect(metric()).toBe('—');
    for (const effect of hooks.effects) { const stop = effect(); if (typeof stop === 'function') cleanup.push(stop as () => void); }
    const poll = callInterval.mock.calls.find(([, ms]) => ms === 2500)?.[0] as () => void;
    expect(poll).toBeTypeOf('function');
    await settled();
    await vi.waitFor(() => expect(metric()).toBe('125'));
    const oldId = await Source.latest.connect(oldBase, undefined, fixtureBearer);
    const afterOldSnapshot = metric();
    if (staleStatus === 401) {
      button('Conversation')!.props.onClick();
      button('Stop')!.props.onClick();
      expect(button('Confirm stop')?.props.disabled).toBe(false);
      button('Overview')!.props.onClick();
    }
    if (staleStatus === 200) {
      const landed = vi.spyOn(oldRuntime.store, 'countExecutions').mockImplementation(() => { throw new Error('fixture-landed-old-count-failed'); });
      try {
        poll();
        await settled();
        expect(html()).toContain('The latest data could not be read');
        expect(metric()).toBe('—');
      } finally { landed.mockRestore(); }
    }
    const oldCount = staleStatus === 500 ? vi.spyOn(oldRuntime.store, 'countExecutions').mockImplementation(() => { throw new Error('fixture-old-count-failed'); }) : undefined;
    hold = true;
    poll();
    const withheld = await receivedStatus;
    expect(withheld.status).toBe(staleStatus);
    const withheldBody = await withheld.json();
    if (staleStatus === 200) expect(withheldBody).toMatchObject({ executions: 125 });
    if (staleStatus === 401) expect(withheldBody).toMatchObject({ error: { code: 'pairing-session-required' } });
    oldCount?.mockRestore();
    base = newBase;
    const newId = await Source.latest.connect(newBase, oldId, fixtureBearer);
    expect(newId.split(':')[0]).not.toBe(oldId.split(':')[0]);
    const afterNewSnapshot = metric();
    expect(afterOldSnapshot).toBe('125');
    expect(afterNewSnapshot).toBe('0');
    expect(html()).not.toMatch(/Read failed:|id="pair-title"/);
    unblock(); hold = false;
    await settled();
    const afterLateRefresh = metric();
    expect(html()).not.toMatch(/The latest data could not be read|id="pair-title"/);
    expect(afterLateRefresh).toBe('0');
    if (staleStatus === 401) {
      poll();
      await settled();
      expect(html()).toContain('id="pair-title"');
      // Pairing hides the complete overview, not just the previous boot's count.
      expect(html()).not.toMatch(/class="overview-grid"|class="metric-value"/);
      expect(requests).toHaveLength(0);
      await Source.latest.connect(newBase, newId, fixtureBearer);
      expect(requests).toHaveLength(0);
      expect(html()).toContain('id="pair-title"');
      expect(html()).not.toMatch(/class="overview-grid"|class="metric-value"/);
      button('Conversation')!.props.onClick();
      expect(button('Save checkpoint')?.props.disabled).toBe(true);
      expect(button('Confirm stop')?.props.disabled).toBe(true);
      // Only a fresh authorized HTTP read may restore the overview and writes.
      button('Overview')!.props.onClick();
      expect(html()).toContain('id="pair-title"');
      expect(requests).toHaveLength(0);
      authorizeNew = true;
      poll();
      await settled();
      expect(html()).not.toContain('id="pair-title"');
      expect(metric()).toBe('0');
      button('Conversation')!.props.onClick();
      expect(button('Save checkpoint')?.props.disabled).toBe(false);
      return;
    }
    if (staleStatus === 500) return;

    newBridge.context.accountId = undefined;
    await Source.latest.connect(newBase, newId);
    const afterUnresolved = metric();
    newBridge.context.accountId = 'web-total-new';
    await Source.latest.connect(newBase, newId);
    const countExecutions = newRuntime.store.countExecutions.bind(newRuntime.store);
    const failCount = () => { throw new Error('fixture-count-failed'); };
    const count = vi.spyOn(newRuntime.store, 'countExecutions').mockImplementation(failCount);
    let afterReadError: string | undefined;
    let afterClosedSnapshot: string | undefined;
    try {
      poll();
      await settled();
      await vi.waitFor(() => expect(html()).toContain('The latest data could not be read'));
      expect(readFailures).toContain('/api/v1/status');
      afterReadError = metric();
      count.mockImplementation(countExecutions);
      expect(requests).toHaveLength(0);
      await Source.latest.connect(newBase, newId);
      expect(requests).toHaveLength(0);
      expect(html()).not.toContain('The latest data could not be read');
      expect(metric()).toBe('0');

      button('Conversation')!.props.onClick();
      expect(button('Save checkpoint')?.props.disabled).toBe(true);
      poll();
      await settled();
      const save = button('Save checkpoint');
      expect(save?.props.disabled).toBe(false);
      save!.props.onClick();
      await vi.waitFor(() => expect(html()).toContain('This action could not be completed'));
      expect(readFailures).toContain('/api/v1/commands');
      button('Overview')!.props.onClick();
      expect(metric()).toBe('0');
      await settled();
      expect(html()).toContain('This action could not be completed');
      count.mockImplementation(failCount);
      await Source.latest.connect(newBase, newId);
      afterClosedSnapshot = metric();
    } finally { count.mockRestore(); }

    expect({ afterOldSnapshot, afterNewSnapshot, afterLateRefresh, afterUnresolved, afterReadError, afterClosedSnapshot }).toEqual({
      afterOldSnapshot: '125', afterNewSnapshot: '0', afterLateRefresh: '0', afterUnresolved: '—', afterReadError: '—', afterClosedSnapshot: '—',
    });
  } finally {
    for (const stop of cleanup.reverse()) stop();
    hooks.slots = [];
    hooks.effects = []; hooks.buttons = [];
    vi.unstubAllGlobals(); vi.restoreAllMocks();
    // An aborted batch may leave a speculative, idle HTTP socket in Node's pool.
    // Release only these test servers' sockets after the UI has unmounted.
    oldServer.server.closeAllConnections(); newServer.server.closeAllConnections();
    try { await Promise.all([oldServer.close(), newServer.close()]); }
    finally { await Promise.all([oldRuntime.close(), newRuntime.close()]); }
  }
});
