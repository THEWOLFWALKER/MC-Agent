import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, bindLandmark, hasLandmarkGrant, inventoryKey, inventoryScope, landmarkLease, type LandmarkResult, type Status } from './api';

function footCell(status?: Status) {
  const body = status?.body;
  if (!inventoryKey(status) || !body?.pose || body.legacy2d === true || body.dimension !== 'minecraft:overworld') return;
  const {x,y,z,pose} = body;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number'
    || x !== pose.x || y !== pose.y || z !== pose.z || ![x,y,z].every(n => Number.isSafeInteger(Math.floor(n)))) return;
  return JSON.stringify([inventoryScope(status?.context),Math.floor(x),Math.floor(y),Math.floor(z)]);
}

// Only observed changes are evidence. Heartbeats cannot renew the request's deadline.
export function distanceWindow(status?:Status, wall=Date.now(), mono=performance.now()) {
  const cell = footCell(status);
  if (!cell) return;
  let retired = false;
  return (next?:Status, now=Date.now(), tick=performance.now()) => {
    const elapsed = Math.max(now-wall,tick-mono);
    if (now < wall || tick < mono || !Number.isFinite(elapsed) || elapsed >= 10000 || footCell(next) !== cell) retired = true;
    return retired ? 0 : Math.floor(10000-elapsed);
  };
}

// Keep the spent flag at page lifetime even when the inventory panel disappears.
export function useLandmark(enabled: boolean, status?: Status) {
  const [lease] = useState(landmarkLease);
  const [denied, deny] = useState(false);
  const [confirmed, confirm] = useState(false);
  const [pending, wait] = useState(false);
  const [result, display] = useState<LandmarkResult>();
  const context = status?.context;
  const scope = enabled && !denied && context?.dimension === 'minecraft:overworld' && inventoryKey(status) && hasLandmarkGrant()
    ? inventoryScope(context) : undefined;
  const active = useRef<string>();
  const known = useRef(false);
  const distance = useRef<{remaining: NonNullable<ReturnType<typeof distanceWindow>>; timer:number}>();
  const retireDistance = useCallback(() => {
    if (distance.current) window.clearTimeout(distance.current.timer);
    distance.current = undefined;
  }, []);
  const clear = useCallback(() => {
    retireDistance();
    lease.clear(); confirm(false); wait(false); display(undefined);
  }, [lease,retireDistance]);
  const check = useCallback((next: Status) => {
    const nextScope = inventoryScope(next.context);
    if (nextScope && hasLandmarkGrant() && !bindLandmark(nextScope)) { deny(true); clear(); }
    else if (active.current && (!inventoryKey(next) || nextScope !== active.current || !hasLandmarkGrant())) clear();
    else if (distance.current && !distance.current.remaining(next)) clear();
  }, [clear]);
  useLayoutEffect(() => {
    if (!scope) return;
    if (!bindLandmark(scope)) { deny(true); return; }
    active.current = scope;
    const hide = () => { if (document.hidden) clear(); };
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', hide);
    return () => {
      active.current = undefined; clear();
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [scope, clear]);
  const available = () => !!scope && active.current === scope && !document.hidden && hasLandmarkGrant();
  function allow(value: boolean) {
    if (pending || !available()) return;
    lease.allow(value ? scope : undefined); confirm(value);
  }
  async function request(op: 'save' | 'distance') {
    if (!available() || !context || !scope || !confirmed || (op === 'save' && known.current)) return;
    const remaining = op === 'distance' ? distanceWindow(status) : undefined;
    if (op === 'distance' && !remaining) { clear(); display({state:'unavailable'}); return; }
    const signal = lease.take(op, scope);
    if (!signal) return;
    retireDistance();
    if (remaining) {
      const timer = window.setTimeout(() => { if (distance.current?.remaining === remaining) clear(); },remaining(status));
      distance.current = {remaining,timer};
    }
    confirm(false); wait(true); display(undefined);
    try {
      const reply = await api.landmark(op, context, signal);
      if (!lease.finish(signal)) return;
      if (reply.state === 'distance') known.current = true;
      if (!available() || (remaining && !remaining(status))) { clear(); return; }
      if (reply.state !== 'distance') retireDistance();
      wait(false);
      display(reply);
    } catch (error) {
      if (!lease.finish(signal)) return;
      retireDistance();
      wait(false);
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) deny(true);
      else if (available()) display({ state: 'unavailable' });
    }
  }
  return { clear, check, scope, confirmed, allow, pending, request, result, spent: lease.spent, known:known.current,
    restart: enabled && (denied || !hasLandmarkGrant()) };
}

export function PlayerLandmark({ entry, zh }: { entry: ReturnType<typeof useLandmark>; zh: boolean }) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const { result, confirmed, pending, spent } = entry;
  const title = tr('记点和查距', 'Landmark and distance');
  return <section className="panel" aria-label={title}>
    <h2>{title}</h2>
    <p id="landmark-warning">{tr('本机长期保存一个脚格，本版不能覆盖或删除。反复查距可能推断位置。换服、改映射、重置或替换存档后请停用。',
      'One foot cell is kept locally long term. This version cannot overwrite or delete it. Repeated checks may reveal location. Disable after a server, mapping or save change or reset.')}</p>
    <p>{tr('请站稳。仅估算脚格间的三维直线距离。同格不代表姿态相同，距离不代表可达，不会移动。',
      'Stand still. This is a 3D straight-line estimate between foot cells. The same cell does not mean the same pose. Distance does not imply reachability. No movement.')}</p>
    <label><input type="checkbox" checked={confirmed} autoComplete="off" disabled={pending} aria-describedby="landmark-warning"
      onChange={e => entry.allow(e.target.checked)} />{tr('我确认是同一服务器、同一存档，未重置或替换（仅本次）', 'I confirm the same server and save, with no reset or replacement (this request only)')}</label>
    <div className="actions">
      {!spent && !entry.known && result?.state !== 'distance' && <button disabled={pending || !confirmed} onClick={() => void entry.request('save')}>{tr('保存当前脚格', 'Save current foot cell')}</button>}
      <button disabled={pending || !confirmed} onClick={() => void entry.request('distance')}>{tr('查询距离', 'Check distance')}</button>
    </div>
    <p role="status">{pending ? tr('正在检查…', 'Checking…') : result?.state === 'saved' ? tr('已保存。', 'Saved.')
      : result?.state === 'empty' ? tr('未保存。', 'No landmark saved.')
      : result?.state === 'distance' ? tr(`查询时，三维直线距离约为 ${Number(result.blocks.toFixed(2))} 格。`, `At query time, estimated 3D distance: ${Number(result.blocks.toFixed(2))} blocks.`)
      : result?.state === 'unavailable' ? tr('本次不可用，结果未确认。', 'Unavailable. Outcome unconfirmed.') : null}</p>
    {spent && !pending && (!result || result.state === 'unavailable') && <p>{tr('不要重新记点，请重新确认后仅查询距离。', 'Do not save again. Confirm again to check distance only.')}</p>}
  </section>;
}
