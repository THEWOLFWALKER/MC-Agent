import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, inventoryItems, inventoryKey, inventoryProfile, type InventoryItem, type Status } from './api';
import { Icon } from './onboarding/ui';

const lifetime = 10_000;
type Failure = 'unknown' | 'lost' | 'denied' | 'expired';
type View = { state: 'loading' | Failure } | { state: 'complete'; items: InventoryItem[]; queried: number };
type Request = { key: string; controller: AbortController; timeout: number };

/** Each manual read owns one lease, including time spent in flight. Revocation is
 * synchronous: even a reconnect batched into the same React render can't revive it. */
export function useInventory(visible: boolean, connected: boolean, status?: Status) {
  const [view, setView] = useState<View>();
  const active = useRef<Request>();
  const key = visible && connected ? inventoryKey(status) : undefined;
  const cancel = useCallback(() => {
    const request = active.current;
    if (!request) return;
    active.current = undefined;
    window.clearTimeout(request.timeout);
    request.controller.abort();
  }, []);
  const invalidate = useCallback((state: Failure = 'lost') => {
    cancel();
    setView(previous => previous && { state });
  }, [cancel]);
  const check = useCallback((next: Status, profile: unknown) => {
    if (active.current && (profile !== inventoryProfile || inventoryKey(next) !== active.current.key)) invalidate('unknown');
  }, [invalidate]);
  useLayoutEffect(() => {
    if (!visible) { cancel(); setView(undefined); }
    else if (active.current && active.current.key !== key) invalidate(connected ? 'unknown' : 'lost');
  }, [visible, connected, key, cancel, invalidate]);
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const leave = () => invalidate('expired');
    const visibility = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
      cancel();
    };
  }, [cancel, invalidate]);

  const load = async () => {
    cancel();
    if (!key || document.hidden) { setView({ state: connected ? 'unknown' : 'lost' }); return; }
    const queried = Date.now(), start = performance.now();
    const request: Request = { key, controller: new AbortController(), timeout: window.setTimeout(() => {
      if (active.current === request) invalidate('expired');
    }, lifetime) };
    active.current = request;
    setView({ state: 'loading' });
    try {
      const result = await api.inventory(request.controller.signal);
      if (active.current !== request) return;
      const items = inventoryItems(result, key);
      if (document.hidden || Date.now() - queried >= lifetime || performance.now() - start >= lifetime) invalidate('expired');
      else if (!items) invalidate('unknown');
      else setView({ state: 'complete', items, queried });
    } catch (error) {
      if (active.current !== request) return;
      invalidate(error instanceof ApiError && [401, 403].includes(error.status) ? 'denied' : 'lost');
    }
  };
  const close = () => { cancel(); setView(undefined); };
  const total = view?.state === 'complete' && active.current?.key === key && key
    ? view.items.reduce((sum, row) => sum + row.count, 0) : undefined;
  return { view, total, load, close, invalidate, check };
}

const names = new Map<string, [string, string]>([
  ['oak_log', ['橡木原木', 'Oak Log']], ['oak_planks', ['橡木木板', 'Oak Planks']],
  ['cobblestone', ['圆石', 'Cobblestone']], ['stone', ['石头', 'Stone']], ['dirt', ['泥土', 'Dirt']],
  ['grass_block', ['草方块', 'Grass Block']], ['sand', ['沙子', 'Sand']], ['gravel', ['沙砾', 'Gravel']],
  ['stick', ['木棍', 'Stick']], ['coal', ['煤炭', 'Coal']], ['torch', ['火把', 'Torch']],
  ['crafting_table', ['工作台', 'Crafting Table']], ['furnace', ['熔炉', 'Furnace']], ['chest', ['箱子', 'Chest']],
  ['wooden_pickaxe', ['木镐', 'Wooden Pickaxe']], ['stone_pickaxe', ['石镐', 'Stone Pickaxe']],
  ['iron_pickaxe', ['铁镐', 'Iron Pickaxe']], ['raw_iron', ['粗铁', 'Raw Iron']], ['iron_ingot', ['铁锭', 'Iron Ingot']],
  ['diamond', ['钻石', 'Diamond']], ['apple', ['苹果', 'Apple']], ['bread', ['面包', 'Bread']],
]);

export function InventoryView({ inventory, zh }: { inventory: ReturnType<typeof useInventory>; zh: boolean }) {
  const { view, close, load } = inventory;
  const tr = (cn: string, en: string) => zh ? cn : en;
  const messages = {
    loading: tr('正在查询背包…', 'Checking inventory…'),
    unknown: tr('暂时无法核验完整背包，请稍后刷新。', 'Unable to verify the full inventory. Refresh to try again.'),
    lost: tr('连接中断，恢复后请刷新背包。', 'Connection lost. Refresh inventory after reconnecting.'),
    denied: tr('无权查看背包，请检查浏览器配对。', 'Access denied. Check browser pairing.'),
    expired: tr('快照已过期，请刷新背包。', 'Snapshot expired. Refresh inventory.'),
  };
  return <section className="inventory" aria-label={tr('背包', 'Inventory')}>
    <div className="actions">
      <button className="text-action" aria-expanded={!!view} onClick={view ? close : load}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinejoin="round">
          <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M4 12a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 22v-8h8v8M8 10h8" />
        </svg>
        {view ? tr('收起背包', 'Hide inventory') : tr('查看背包', 'View inventory')}
      </button>
      {view && <button className="text-action" onClick={load}><Icon name="refresh" />{tr('刷新背包', 'Refresh inventory')}</button>}
    </div>
    {view && <>
      <p className="muted">{tr('热栏、主背包、装备和副手，不含容器。', 'Hotbar, main inventory, armor and offhand. Excludes containers.')}</p>
      <p role="status">{view.state === 'complete'
        ? <>{tr('上次核验快照 · 查询时间 ', 'Last verified snapshot · Queried at ')}<time dateTime={new Date(view.queried).toISOString()}>{new Date(view.queried).toLocaleTimeString(zh ? 'zh-CN' : 'en')}</time>{!view.items.length && tr(' · 背包为空', ' · Inventory is empty')}</>
        : messages[view.state]}</p>
      {view.state === 'complete' && view.items.length > 0 && <ul>{view.items.map(({ item, count }) => {
        const label = names.get(item)?.[zh ? 0 : 1];
        return <li key={item}><span>{label}<code>{item}</code></span><strong>{count}</strong></li>;
      })}</ul>}
    </>}
  </section>;
}
