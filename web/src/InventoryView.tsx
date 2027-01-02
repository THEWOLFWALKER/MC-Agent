import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, commissionPair, equipmentSlots, expiredBag, firstBagKey, hasPairToken, inventorySnapshot, inventoryKey, inventoryProfile, inventoryScope, proposalWindow, type InventoryItem, type InventorySnapshot, type Status } from './api';
import { Icon } from './onboarding/ui';
import { boards, boardStock } from '../../src/skills/board-stock';

const lifetime = 10_000;
export function bagLeaseLeft(limit:number,wall:number,mono:number,now=Date.now(),tick=performance.now()) {
  const elapsed = [now-wall,tick-mono];
  if (elapsed.some(n=>!Number.isFinite(n) || n < 0)) return 0;
  return Math.max(0,Math.floor(limit - Math.max(...elapsed)));
}
type Failure = 'unknown' | 'lost' | 'denied' | 'expired' | 'read-expired';
type View = { state: 'loading' | Failure } | ({ state: 'complete'; queried: number } & InventorySnapshot);
type Request = { key: string; dedicated: boolean; managed: boolean; loading: boolean; controller: AbortController; timeout: number; expired?: () => boolean; boardLease?: Lease };

type Lease = { scope: string; wall: number; mono: number; samePair: () => boolean };
type Sample = Lease & { revision: string; items: InventoryItem[] };
function difference(before: InventoryItem[], after: InventoryItem[]) {
  const counts = new Map(before.map(row => [row.item, -row.count]));
  for (const {item,count} of after) counts.set(item, (counts.get(item) ?? 0) + count);
  return Array.from(counts, ([item,count]) => ({item,count})).filter(row => row.count !== 0);
}
function remaining(sample: Lease) {
  const wall = Date.now() - sample.wall, mono = performance.now() - sample.mono;
  return wall >= 0 && mono >= 0 && sample.samePair() ? Math.max(0, lifetime - Math.max(wall, mono)) : 0;
}

/** Only validated manual reads enter here. Background status can invalidate a
 * sample, but can never add items, change its revision or renew its lease. */
export function inventoryComparison() {
  let pending: Lease | undefined, last: Sample | undefined, previous: Sample | undefined;
  function clear() { pending = last = previous = undefined; }
  function check(scope?: string) {
    if (!scope || (pending && (pending.scope !== scope || !remaining(pending)))
      || (last && last.scope !== scope)) { clear(); return; }
    if (last && !remaining(last)) last = previous = undefined;
    if (previous && !remaining(previous)) previous = undefined;
  }
  return {
    clear, check,
    begin(scope: string, wall: number, mono: number) {
      if (pending) clear();
      check(scope);
      previous = undefined;
      // The existing pairing guard also has a longer upper bound. Both
      // inventory clocks above independently impose the original 10s limit.
      pending = { scope, wall, mono, samePair: proposalWindow() };
    },
    complete(scope: string, revision: string, items: InventoryItem[]) {
      check(scope);
      if (!pending) return;
      if (last?.revision === revision) {
        pending = undefined;
        if (difference(last.items, items).length) clear();
        return;
      }
      previous = last;
      last = { ...pending, revision, items };
      pending = undefined;
    },
    expiresIn() {
      const first = previous ?? last;
      return first && remaining(first);
    },
    changes() {
      if (!previous || !last || pending || !remaining(previous) || !remaining(last)) return;
      return difference(previous.items, last.items);
    },
  };
}

export function firstBagAccess(status?: Status, paired?: boolean) {
  const key = firstBagKey(status);
  if (!key || inventoryKey(status)) return key;
  return (paired ?? hasPairToken()) ? key : undefined;
}

/** Each manual read owns one lease, including time spent in flight. Revocation is
 * synchronous: even a reconnect batched into the same React render can't revive it. */
export function useInventory(visible: boolean, connected: boolean, status?: Status, compare = false, managed = false, firstBag = false) {
  const [view, setView] = useState<View>();
  const [history] = useState(inventoryComparison);
  const [tick, update] = useState(0);
  const active = useRef<Request>();
  const key = !visible || !connected ? undefined : !firstBag ? inventoryKey(status)
    : compare && managed ? firstBagAccess(status) : undefined;
  const uncertain = firstBag && !!key && !inventoryKey(status);
  const lastUncertain = useRef(uncertain);
  const injured = uncertain && view?.state === 'complete' && !!view.injuryLease;
  const scope = compare && key && !uncertain ? inventoryScope(status?.context) : undefined;
  const cancel = useCallback(() => {
    const request = active.current;
    if (!request) return;
    active.current = undefined;
    window.clearTimeout(request.timeout);
    request.controller.abort();
  }, []);
  const invalidate = useCallback((state: Failure = 'lost') => {
    history.clear();
    cancel();
    setView(previous => previous && { state });
  }, [cancel, history]);
  // The first authenticated config selects the inventory variant. Updating
  // the checker must not restart both the polling effect and the event stream.
  const variant = useRef({ compare, firstBag });
  useLayoutEffect(() => { variant.current = { compare, firstBag }; }, [compare, firstBag]);
  const check = useCallback((next: Status, profile: unknown) => {
    const { compare, firstBag } = variant.current;
    if (active.current?.boardLease && !remaining(active.current.boardLease)) active.current.boardLease=undefined;
    if (active.current?.expired?.()) return invalidate('expired');
    const nextKey = profile !== inventoryProfile ? undefined : !firstBag ? inventoryKey(next) : firstBagAccess(next);
    const unknownPoll = firstBag && !inventoryKey(next);
    history.check(compare && nextKey && !unknownPoll ? inventoryScope(next.context) : undefined);
    // A repeated unknown frame neither revokes this same-scope read nor renews its lease.
    if (active.current && nextKey !== active.current.key) {
      if (firstBag) {
        if (active.current.loading) history.clear();
        cancel(); setView(undefined); return;
      }
      if (!compare || !nextKey || active.current.loading) return invalidate('unknown');
      cancel(); setView({state:'unknown'});
    }
  }, [cancel, history, invalidate]);
  useLayoutEffect(() => {
    history.check(scope);
    const changed = lastUncertain.current !== uncertain;
    lastUncertain.current = uncertain;
    if (!visible || changed) { cancel(); setView(undefined); }
    else if (active.current && (active.current.dedicated !== compare || active.current.managed !== managed)) invalidate('unknown');
    else if (active.current && active.current.key !== key) {
      if (scope && !active.current.loading) { cancel(); setView({state:'unknown'}); }
      else invalidate(connected ? 'unknown' : 'lost');
    }
  }, [visible, connected, compare, managed, uncertain, key, scope, history, cancel, invalidate]);
  useLayoutEffect(() => {
    if (!scope) return;
    const left = history.expiresIn();
    if (left === undefined) return;
    const timer = window.setTimeout(() => { history.check(scope); update(n => n+1); }, Math.ceil(left));
    return () => window.clearTimeout(timer);
  }, [history, scope, view, tick]);
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const leave = () => invalidate('expired');
    const visibility = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
      history.clear();
      cancel();
    };
  }, [cancel, history, invalidate]);

  const load = async () => {
    if (active.current?.loading) history.clear();
    cancel();
    if (active.current) { invalidate('unknown'); return; }
    if (!key || document.hidden) { history.clear(); setView({ state: connected ? 'unknown' : 'lost' }); return; }
    const queried = Date.now(), start = performance.now();
    if (scope) history.begin(scope, queried, start);
    const request: Request = { key, dedicated: compare, managed, loading: true, controller: new AbortController(), timeout: window.setTimeout(() => {
      if (active.current === request) invalidate('expired');
    }, lifetime) };
    if (scope && hasPairToken()) request.boardLease={scope,wall:queried,mono:start,samePair:proposalWindow()};
    active.current = request;
    setView({ state: 'loading' });
    try {
      const result = await api.inventory(request.controller.signal,uncertain,key);
      if (active.current !== request) return;
      const snapshot = inventorySnapshot(result, key, compare, managed, firstBag ? status?.observation?.revision : undefined);
      if (active.current !== request) return;
      const left = bagLeaseLeft(snapshot?.injuryLease ?? lifetime,queried,start);
      if (document.hidden || !left) invalidate('expired');
      else if (result === expiredBag) {
        // Keep only the existing request guard, not any inventory data. This
        // retires the notice on a new body, a new pair or the original timeout.
        history.clear();
        request.loading = false;
        const samePair = commissionPair();
        request.expired = () => !samePair();
        setView({state:'read-expired'});
      }
      else if (!snapshot) invalidate('unknown');
      else {
        request.loading = false;
        if (snapshot.injuryLease) {
          const limit = snapshot.injuryLease;
          request.expired = () => bagLeaseLeft(limit,queried,start) === 0;
          window.clearTimeout(request.timeout);
          request.timeout = window.setTimeout(() => { if (active.current === request) invalidate('expired'); },left);
        }
        if (scope) history.complete(scope, (result as Status).observation!.revision!, snapshot.items);
        setView({ state: 'complete', ...snapshot, queried });
      }
    } catch (error) {
      if (active.current !== request) return;
      invalidate(error instanceof ApiError && [401, 403].includes(error.status) ? 'denied' : 'lost');
    }
  };
  const close = () => { history.clear(); cancel(); setView(undefined); };
  const total = view?.state === 'complete' && active.current?.key === key && key
    ? view.items.reduce((sum, row) => sum + row.count, 0) : undefined;
  const changes = scope && total !== undefined ? history.changes() : undefined;
  const sample = active.current;
  const canCountBoards = () => !!scope && !!key && !!sample && active.current===sample && sample.key===key
    && !sample.loading && view?.state==='complete' && !!view.equipment && !view.injuryLease
    && !document.hidden && sample.boardLease?.scope===scope && remaining(sample.boardLease)>0;
  return { view, total, load, close, invalidate, check, changes, managed: compare && managed && !uncertain,
    firstBag, uncertain, injured, canCountBoards, readable: !!key && view?.state !== 'denied' };
}

const names = new Map<string, [string, string]>([
  ['oak_log', ['橡木原木', 'Oak Log']], ['oak_planks', ['橡木木板', 'Oak Planks']],
  ['birch_planks', ['白桦木板', 'Birch Planks']], ['spruce_planks', ['云杉木板', 'Spruce Planks']],
  ['jungle_planks', ['丛林木板', 'Jungle Planks']], ['acacia_planks', ['金合欢木板', 'Acacia Planks']],
  ['dark_oak_planks', ['深色橡木木板', 'Dark Oak Planks']], ['mangrove_planks', ['红树木板', 'Mangrove Planks']],
  ['cherry_planks', ['樱花木板', 'Cherry Planks']], ['pale_oak_planks', ['苍白橡木木板', 'Pale Oak Planks']],
  ['cobblestone', ['圆石', 'Cobblestone']], ['stone', ['石头', 'Stone']], ['dirt', ['泥土', 'Dirt']],
  ['grass_block', ['草方块', 'Grass Block']], ['sand', ['沙子', 'Sand']], ['gravel', ['沙砾', 'Gravel']],
  ['stick', ['木棍', 'Stick']], ['coal', ['煤炭', 'Coal']], ['torch', ['火把', 'Torch']],
  ['crafting_table', ['工作台', 'Crafting Table']], ['furnace', ['熔炉', 'Furnace']], ['chest', ['箱子', 'Chest']],
  ['wooden_pickaxe', ['木镐', 'Wooden Pickaxe']], ['stone_pickaxe', ['石镐', 'Stone Pickaxe']],
  ['iron_pickaxe', ['铁镐', 'Iron Pickaxe']], ['raw_iron', ['粗铁', 'Raw Iron']], ['iron_ingot', ['铁锭', 'Iron Ingot']],
  ['diamond', ['钻石', 'Diamond']], ['apple', ['苹果', 'Apple']], ['bread', ['面包', 'Bread']],
]);

export function InventoryView({ inventory, zh }: { inventory: ReturnType<typeof useInventory>; zh: boolean }) {
  const { view, close, load, changes } = inventory;
  const [counted, setCounted] = useState<View>();
  React.useEffect(()=>{setCounted(undefined);},[view]);
  const tr = (cn: string, en: string) => zh ? cn : en;
  const equipment = view?.state === 'complete' ? view.equipment : undefined;
  const canCount = inventory.canCountBoards?.();
  const stock = canCount && counted===view && view?.state==='complete' ? boardStock(view.items,equipment) : undefined;
  const vitalsTitle = tr('最近收到的生命/饥饿值（非实时）','Last received health and hunger (not live)');
  const equipmentTitle = tr('装备槽和副手槽','Equipment and offhand slots');
  const labels = { head:tr('头部槽','Head slot'), chest:tr('胸部槽','Chest slot'), legs:tr('腿部槽','Legs slot'), feet:tr('脚部槽','Feet slot'), offhand:tr('副手槽','Offhand slot') };
  const messages = {
    loading: tr('正在查询背包…', 'Checking inventory…'),
    unknown: tr('暂时无法核验完整背包，请稍后刷新。', 'Unable to verify the full inventory. Refresh to try again.'),
    lost: tr('连接中断，恢复后请刷新背包。', 'Connection lost. Refresh inventory after reconnecting.'),
    denied: tr('无权查看背包，请检查浏览器配对。', 'Access denied. Check browser pairing.'),
    expired: tr('快照已过期，请刷新背包。', 'Snapshot expired. Refresh inventory.'),
    'read-expired': tr('上次只读背包快照已过期，无法确认当前物品。', 'The last read-only inventory snapshot expired. Current items are unknown.'),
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
        : inventory.uncertain && view.state !== 'loading' ? <>
          {view.state === 'read-expired' && messages[view.state] + ' '}
          {tr('未能确认有效清单，请回设置页停止玩家。','No verified inventory. Return to setup and select Stop.')}
        </> : messages[view.state]}</p>
      {canCount && <button className="text-action" aria-expanded={!!stock}
        onClick={()=>setCounted(!stock && inventory.canCountBoards() ? view : undefined)}>
        {tr('算一张工作台还差多少木板','Check planks for one crafting table')}</button>}
      {stock && <section aria-label={tr('木板数量','Plank counts')} aria-live="polite">
        <strong>{tr('本地按 4 块同种木板计算','Local estimate: 4 planks of one kind')}</strong>
        <p className="muted">{tr('只算查询时主背包和热栏中的 9 种木板，逐种计算，不混用、不折算原木。不核验配方或解锁状态，不执行合成。',
          'Nine supported plank types in the main inventory and hotbar at query time. No mixing or log conversion. Not a recipe or unlock check. Nothing is crafted.')}</p>
        {!stock.length && <p>{tr('未见这 9 种木板，按任一种还差 4 块。','No listed planks. Need 4 of a single supported type.')}</p>}
        {stock.map(({item,have,missing})=><div className="kv-row" key={item}>
          <span>{names.get(item)?.[zh ? 0 : 1]}<code>{item}</code></span>
          <strong>{tr(`已有 ${have} · 还差 ${missing}`,`${have} · need ${missing}`)}</strong>
        </div>)}
      </section>}
      {inventory.managed && view.state === 'complete' && equipment && <section className="vitals" aria-label={vitalsTitle}>
        <strong>{vitalsTitle}</strong>
        <div className="kv-row"><span className="kv-key">{tr('生命值','Health')}</span><span className="kv-value">{view.vitals?.health ?? tr('未知','Unknown')}</span></div>
        <div className="kv-row"><span className="kv-key">{tr('饥饿值','Hunger')}</span><span className="kv-value">{view.vitals?.food ?? tr('未知','Unknown')}</span></div>
        {view.effectCount !== undefined && <p>{tr(`本地记录了 ${view.effectCount} 条状态效果，可能不完整。`,
          `Locally recorded effects: ${view.effectCount} (may be incomplete).`)}</p>}
      </section>}
      {equipment && <section className="equipment" aria-label={equipmentTitle}>
        <strong>{equipmentTitle}</strong>
        <p className="muted">{tr('物品已计入清单，无需重复相加。','Already included in the inventory counts. Do not add twice.')}</p>
        {equipmentSlots.map(slot => {
          const row = equipment[slot];
          return <div className="kv-row" key={slot} data-slot={slot}>
            <span className="kv-key">{labels[slot]}</span>
            <span className="kv-value">{row ? <>{boards.includes(row.item) && names.get(row.item)?.[zh ? 0 : 1]}<code>{row.item}</code> × {row.count}</> : tr('空','Empty')}</span>
          </div>;
        })}
      </section>}
      {changes && <div role="status">
        <p>{tr('与上次手动查询相比', 'Since the previous manual check')}{!changes.length && tr('：数量无变化', ': no quantity changes')}</p>
        {changes.length > 0 && <ul>{changes.map(({item,count}) => <li key={item}>
          <span>{names.get(item)?.[zh ? 0 : 1]}<code>{item}</code></span><strong>{count > 0 ? '+' : ''}{count}</strong>
        </li>)}</ul>}
        <p className="muted">{tr('仅比较两次查询的快照，不能证明游戏操作的效果。', 'Two inventory snapshots only. This does not prove the effect of a game action.')}</p>
      </div>}
      {view.state === 'complete' && view.items.length > 0 && <ul>{view.items.map(({ item, count }) => {
        const label = names.get(item)?.[zh ? 0 : 1];
        return <li key={item}><span>{label}<code>{item}</code></span><strong>{count}</strong></li>;
      })}</ul>}
    </>}
  </section>;
}
