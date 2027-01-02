import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, commissionPair, commissionPreview, commissionReceipt, commissionRecord, currentPlayer, hasFixedGrant, hasPairToken, inventoryProfile, inventoryScope,
  playerModel, proposalCheckpoint, proposalWindow, type Capabilities, type CommissionPlan, type CommissionPreview, type CommissionRecord, type Config,
  type Provider, type Status } from './api';

export function commissionMode(config?: Config) {
  const mode = config?.playerCommission;
  if (!mode || config?.playerReadonly !== undefined || config?.playerInventory !== undefined || config?.playerLandmark !== undefined) return;
  if (Object.hasOwn(mode,'fixed')) return config?.setupManaged === true && mode.fixed === true && Object.keys(mode).length === 1 ? 'fixed' : undefined;
  if (Object.keys(mode).length === 3 && mode.provider === 'openai' && mode.endpointHost === 'laneai.dev' && mode.model === playerModel) return 'model';
}

export const fixedConflict = (locked: boolean, config?: Config) => locked && commissionMode(config) !== 'fixed';

// Reading the durable record requires the same paired player, not an available
// dig, fresh live view or permission to issue another action.
function readScope(status?: Status, caps?: Capabilities, provider?: Provider, config?: Config) {
  const mode = commissionMode(config);
  if (config?.playerReadonly !== undefined || config?.playerInventory !== undefined || config?.pairing !== true || config.profile !== inventoryProfile || caps?.profile !== inventoryProfile
    || !mode
    || !provider || [provider, caps.provider, config.provider].some(p => p !== undefined &&
      (p?.configured !== false || p.networkEnabled !== false || (p.transport !== undefined && p.transport !== 'unavailable')))) return;
  return inventoryScope(status?.context);
}

type Attempt = { requestId: string; source: Record<string, unknown>; controller: AbortController; acting: boolean; fixed: boolean; samePair: () => boolean };
// During the approved return jump a live peek can briefly be missing. Only
// the server checks physical motion; this must not waive an identity change.
function stillRunning(s?: Status) {
  return s?.state === 'running' && s.session?.state === 'running' && !s.closed && s.paused === false && s.stopping === false
    && (s.session.clientState === undefined || s.session.clientState === 'ready')
    && (!s.body?.context || inventoryScope(s.body.context) === inventoryScope(s.context));
}
type View = CommissionRecord | CommissionPreview | { state: 'checking' | 'proposing' | 'acting' };
const valid = (text: string) => !!text.trim() && new TextEncoder().encode(text).length <= 1024;
const forbidden = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403);
const coords = ({ x, y, z }: CommissionPlan['target']) => `(${x}, ${y}, ${z})`;
const fingerprint = (p: CommissionPlan) => [p.block, coords(p.target), coords(p.from), coords(p.stand), p.dirtBefore].join(':');

export function useCommission(visible: boolean, connected: boolean, denied: boolean, status?: Status, caps?: Capabilities,
  provider?: Provider, config?: Config) {
  const [rejected, reject] = useState(false);
  const [view, show] = useState<View>({ state: 'checking' });
  const [question, edit] = useState('');
  const [consent, setConsent] = useState(false);
  const [interrupted, warn] = useState(false);
  const permission = useRef<string>();
  const consentPair = useRef<() => boolean>();
  const current = useRef<Attempt>();
  // Correlation only; never retain a ticket, prompt or consent for a retry.
  const sent = useRef<{ scope: string; requestId: string; plan?: string }>();
  const reading = useRef<AbortController>();
  const identity = useRef<string>();
  const generation = useRef(0);
  const passive = useRef<CommissionRecord>();
  const lastConfig = useRef(config);
  const deadline = useRef(0);
  const mode = commissionMode(config);
  const lockedMode = useRef<typeof mode>();
  const fixed = mode === 'fixed';
  const scope = visible && !denied && !rejected && (!lockedMode.current || lockedMode.current === mode)
    ? readScope(status, caps, provider, config) : undefined;
  useLayoutEffect(() => { if (scope) lockedMode.current = mode; }, [scope, mode]);
  // A cookie can authenticate GET. It cannot grant this tab permission to POST.
  const [readOnly, lock] = useState(false);
  const historyOnly = readOnly || !hasPairToken() || (fixed && !hasFixedGrant());
  useLayoutEffect(() => { if (scope && historyOnly) lock(true); }, [scope, historyOnly]);
  const live = !!scope && !historyOnly && connected && (view.state === 'acting' ? stillRunning(status) : currentPlayer(status) === scope);
  const clear = useCallback(() => { permission.current = undefined; consentPair.current = undefined; setConsent(false); }, []);
  const revoke = useCallback(() => {
    generation.current++;
    const hint = passive.current;
    passive.current = undefined;
    if (hint) show(old => old === hint ? { state: 'unknown' } : old);
    clear(); edit('');
    const attempt = current.current;
    if (!attempt) return;
    current.current = undefined;
    warn(true); show({ state: 'unknown' });
    attempt.controller.abort();
    // Never promise delivery: keepalive is best effort even during pagehide.
    void api.commission(undefined, { path: 'cancel', requestId: attempt.requestId, source: attempt.source,
      ...(attempt.fixed ? {fixed:'dirt-one' as const} : {}) }).catch(() => {});
  }, [clear]);
  const invalidate = useCallback(() => {
    reading.current?.abort(); reading.current = undefined;
    revoke(); show({ state: 'checking' });
  }, [revoke]);
  const check = useCallback((next: Status, nextCaps?: Capabilities, nextProvider?: Provider, nextConfig?: Config) => {
    if (!identity.current) return;
    if (commissionMode(nextConfig ?? lastConfig.current) !== lockedMode.current
      || identity.current !== readScope(next, nextCaps, nextProvider, nextConfig ?? lastConfig.current)) invalidate();
    else if (current.current?.acting ? !stillRunning(next) : currentPlayer(next) !== identity.current) revoke();
  }, [invalidate, revoke]);
  const lookup = useCallback(async () => {
    if (!scope || current.current || reading.current) return;
    generation.current++; passive.current = undefined;
    const controller = new AbortController();
    reading.current = controller;
    clear(); show({ state: 'checking' });
    // Only the record GET: the original tab may hold the sole fixed grant.
    // Release the read even if the transport never settles after abort.
    const expire = () => {
      if (reading.current !== controller) return;
      reading.current = undefined;
      show({ state: 'unknown' });
      controller.abort();
    };
    const started = performance.now();
    const timer = window.setTimeout(expire, 4000);
    try {
      const expected = sent.current?.scope === scope ? sent.current : undefined;
      const phase = expected && (expected.plan ? 'approval' : 'proposal');
      const record = commissionRecord(await api.commission(controller.signal), expected?.requestId, phase, fixed);
      if (controller.signal.aborted) return;
      if (performance.now() - started >= 4000) return expire();
      const mismatch = expected && record && (expected.plan
        ? record.state === 'declined' || record.state === 'no-target' || (record.plan && expected.plan !== fingerprint(record.plan))
        : record.state === 'observed');
      show(!record || mismatch || (sent.current && record.state === 'ready') ? { state: 'unknown' } : record);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (forbidden(error)) reject(true);
      show({ state: 'unknown' });
    } finally {
      window.clearTimeout(timer);
      if (reading.current === controller) reading.current = undefined;
    }
  }, [scope, clear, fixed]);
  useLayoutEffect(() => { lastConfig.current = config; }, [config]);
  useLayoutEffect(() => {
    identity.current = scope;
    if (scope) void lookup();
    return invalidate;
  }, [scope, lookup, invalidate]);
  useLayoutEffect(() => { if (!live) revoke(); }, [live, revoke]);
  useLayoutEffect(() => {
    if (!scope) return;
    const hide = () => { if (document.hidden) revoke(); };
    document.addEventListener('visibilitychange', hide);
    const leave = () => { revoke(); if (fixed) lock(true); };
    window.addEventListener('pagehide', leave, true);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', leave, true); };
  }, [scope, revoke]);
  useLayoutEffect(() => {
    if (view.state !== 'preview') return;
    const timer = setTimeout(revoke, Math.min(deadline.current - performance.now(), view.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [view, revoke]);

  const submit = async () => {
    if (!live || !scope || !status?.context || !consent || !permission.current || document.hidden || reading.current) return;
    if (!consentPair.current?.() || (current.current && !current.current.samePair())) { revoke(); reject(true); return; }
    const review = view.state === 'preview' ? view : undefined;
    if (review) {
      if (permission.current !== review.previewId || current.current?.requestId !== review.requestId) return;
      if (Date.now() >= review.expiresAt || performance.now() >= deadline.current) return revoke();
      sent.current = { scope, requestId: review.requestId, plan: fingerprint(review.plan) };
      current.current.acting = true;
    } else {
      if (view.state !== 'ready' || current.current || (fixed ? permission.current !== 'dirt-one' : permission.current !== question || !valid(question))) return;
      current.current = { requestId: crypto.randomUUID(), source: status.context, controller: new AbortController(), acting: false, fixed, samePair: consentPair.current };
      sent.current = { scope, requestId: current.current.requestId };
    }
    const attempt = current.current;
    const { requestId, source, controller } = attempt;
    const submitted = generation.current, fresh = !review && proposalWindow();
    clear(); show({ state: review ? 'acting' : 'proposing' });
    try {
      const response = await api.commission(controller.signal, review
        ? { requestId, source, path: 'approve', previewId: review.previewId, ...(attempt.fixed ? {fixed:'dirt-one' as const} : {}) }
        : fixed ? { requestId, source, path: 'propose', fixed:'dirt-one' } : { requestId, source, path: 'propose', question });
      if (current.current !== attempt) return;
      if (!attempt.samePair()) { revoke(); reject(true); return; }
      const now = Date.now();
      const preview = !review && commissionPreview(response, requestId, now);
      if (preview) {
        deadline.current = performance.now() + preview.expiresAt - now;
        show(preview); return;
      }
      const record = commissionReceipt(response, requestId, fixed);
      if (!review) {
        if (record?.state !== 'declined' && record?.state !== 'no-target') return revoke();
        show(record);
      } else {
        const matched = record?.state === 'observed' && record.plan && fingerprint(record.plan) === fingerprint(review.plan);
        show(matched ? record : { state: 'unknown' });
      }
    } catch (error) {
      if (current.current !== attempt) return;
      if (forbidden(error)) { revoke(); reject(true); return; }
      if (!review) {
        revoke();
        if (fixed) return;
        // Only our own revoke may have intervened. Both cancel and header access
        // can synchronously trigger navigation, invalidation or a manual lookup.
        const validHint = () => fresh && fresh() && !document.hidden && identity.current === scope
          && sent.current?.requestId === requestId && sent.current.scope === scope && !sent.current.plan
          && !current.current && !reading.current && generation.current === submitted + 1;
        if (!validHint()) return;
        const checkpoint = proposalCheckpoint(error, requestId);
        if (checkpoint && validHint()) {
          passive.current = { state: 'unknown', requestId, checkpoint };
          show(passive.current);
        }
        return;
      }
      // Losing the approval response does not authorize another POST.
      show({ state: 'unknown' });
    }
    current.current = undefined; edit('');
  };
  const linked = !!scope && sent.current?.scope === scope && 'requestId' in view && view.requestId === sent.current.requestId
    && (view.state !== 'observed' || (!!view.plan && fingerprint(view.plan) === sent.current.plan));
  const approvalUnconfirmed = view.state === 'unknown' && !!scope && sent.current?.scope === scope && !!sent.current.plan;
  return { fixed, view, question, consent, scope, live, interrupted, submit, revoke, check, lookup, rejected, historyOnly, linked, approvalUnconfirmed,
    deny: useCallback(() => { invalidate(); reject(true); }, [invalidate]),
    pairedAgain: () => { invalidate(); reject(false); warn(false); },
    change: (value: string) => { if (current.current) revoke(); else { clear(); edit(value); } },
    allow: (value: boolean) => {
      consentPair.current = value ? commissionPair() : undefined;
      permission.current = value ? (view.state === 'preview' ? view.previewId : fixed ? 'dirt-one' : question) : undefined;
      setConsent(value);
    } };
}

export const updateStatusLabel = (zh: boolean) => zh ? '更新状态（不重载）' : 'Update status (no reload)';

export function FixedRecoveryNotice({zh}: {zh:boolean}) {
  return <div className="panel notice">
    <strong>{zh ? '请保留首次配对的玩家页。' : 'Keep the original paired player tab open.'}</strong>{' '}
    {zh ? `关闭或整页刷新会失去操作权限，即使未使用也无法恢复。请用页内“${updateStatusLabel(zh)}”。重开只能查记录；查不到不代表未发送，请勿补发。`
      : `Closing or reloading it permanently removes action permission, even if unused. Use ${updateStatusLabel(zh)}. Reopening only allows history checks. A missing record does not mean the request was not sent. Do not resend.`}
  </div>;
}

export function PlayerCommission({ entry, zh }: { entry: ReturnType<typeof useCommission>; zh: boolean }) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const { fixed, view, scope, question, live, consent, historyOnly, linked } = entry;
  const state = !scope ? 'unavailable' : fixed && view.state === 'declined' ? 'unknown' : view.state;
  const plan = 'plan' in view && view.plan;
  const review = state === 'preview' && plan;
  const moving = review && coords(review.from) !== coords(review.stand);
  const title = fixed ? tr('固定目标 · 非模型', 'Fixed goal · No model') : tr('单次委托', 'One-time commission');
  const checkpoint = state === 'unknown' && view.state === 'unknown' && view.checkpoint
    && (!fixed || ['inspection','revoked','action-unconfirmed'].includes(view.checkpoint)) && view.checkpoint;
  const hint = checkpoint && {
    preflight: tr('准备委托时未能完成本地检查。', 'The local check could not be completed while preparing the request.'),
    'transport-unconfirmed': tr('判断意图时，网络请求的结果无法确认。', 'The network result of the intent check is unconfirmed.'),
    'response-invalid': tr('判断意图时收到的回复未通过校验。', 'The reply to the intent check did not pass validation.'),
    revoked: tr('撤销授权时，无法确认取消是否送达或操作是否发生。', 'During revocation, cancellation delivery and whether any action occurred could not be confirmed.'),
    inspection: tr('检查附近方块时未得到可核实的结果。', 'Inspection of nearby blocks produced no verifiable result.'),
    'action-unconfirmed': tr('批准后的操作结果无法确认。', 'The outcome after approval is unconfirmed.'),
  }[checkpoint];
  const label = {
    checking: tr('正在查询委托记录…', 'Checking the commission record…'),
    ready: historyOnly ? tr('暂无委托记录。', 'No saved commission record.') : fixed ? tr('目标：背包里再多 1 块泥土。', 'Goal: gain 1 more dirt.') : tr('请只写一个要求：再采集 1 块泥土。模型和本地检查都通过后才能预览，游戏操作需另行确认。', 'Make just one request: collect 1 more dirt block. Both the model and local checks must agree before preview. Game actions require separate approval.'),
    proposing: fixed ? tr('正在检查附近方块，尚未授权采集…', 'Checking nearby blocks. Digging is not authorized…') : tr('正在判断意图并检查附近方块…', 'Checking intent and nearby blocks…'),
    preview: tr('请核对本次操作', 'Review this action'),
    acting: tr('正在尝试采集，结果未确认。', 'Attempting collection. Outcome unconfirmed.'),
    pending: tr('委托尚未结束。只能查询，不能再次授权。', 'Commission pending. Check the record without issuing another request.'),
    unavailable: tr('委托不可用，请检查配对、模式与连接。', 'Commission unavailable. Check pairing, mode and connection.'),
    unknown: tr('结果未确认。请查询委托记录，不要重复发送。', 'Outcome unconfirmed. Check the record instead of sending again.'),
    declined: tr('未能确认你的要求只是再采集 1 块泥土。未执行游戏操作，本次机会已用完。', 'We could not confirm a request to collect just 1 more dirt block. No game action was taken. This attempt is spent.'),
    'no-target': tr('没有安全的目标，未执行游戏操作。本次机会已用完。', 'No safe target. No game action. This attempt is spent.'),
    observed: linked ? tr(`协议记录显示泥土 ${plan && plan.dirtBefore} → ${plan && plan.dirtBefore + 1}，已回到原位。未经过独立服侧核验。`,
      `Protocol record: dirt ${plan && plan.dirtBefore} → ${plan && plan.dirtBefore + 1}, back at the start. Not independently verified on the server.`)
      : tr('保存的历史记录：协议曾报告采集结果。本页无法核实原连接代次、当前背包、站位或操作是否成功。未经过独立服侧核验。',
        'Saved history: the protocol reported a collection result. This page cannot confirm the original connection, current inventory, position or success. Not independently verified on the server.'),
  }[state];
  return <section className="player-question" aria-label={title}>
    <h2>{title}</h2>
    {scope && historyOnly && <p className="notice">{tr('本页仅可查询历史记录，没有操作权限。查询不会重发委托或恢复授权。', 'Read-only history. This tab has no action permission. Checking the record will not resend the request or restore permission.')}</p>}
    {fixed && scope && historyOnly && view.state === 'ready' && <p className="notice">{tr('暂无记录不代表请求未发送，请勿补发。', 'A missing record does not mean the request was not sent. Do not resend.')}</p>}
    {scope && !linked && ['pending', 'declined', 'no-target', 'unknown'].includes(state) && 'requestId' in view && <p className="muted">{tr('保存的历史记录，无法核实原连接代次。','Saved history. The original connection is unconfirmed.')}</p>}
    <p role="status">{label}</p>
    {(hint || entry.approvalUnconfirmed) && <p className="notice">{hint}{entry.approvalUnconfirmed || checkpoint === 'action-unconfirmed' || checkpoint === 'revoked'
      ? tr('请人工核实现场，不能只凭当前背包判断成功。', ' Check the site manually. Current inventory alone cannot prove success.')
      : tr('请保留此页，仅查询记录。', ' Keep this page open and only check the record.')}</p>}
    {entry.interrupted && <p className="notice">{tr('取消是否送达未确认。服务可能继续到中断或超时，已发送的内容和操作无法撤回。', 'Cancellation delivery unconfirmed. Work may continue until interrupted or expired. You cannot undo data or actions already sent.')}</p>}
    {!historyOnly && (state === 'ready' || review || state === 'proposing') && <div className="compose-area composer">
      {!fixed && <textarea aria-label={tr('委托内容', 'Request')} rows={2} autoComplete="off" spellCheck={false} value={question}
        placeholder={tr('帮我再采集 1 块泥土', 'Collect 1 more dirt for me')} disabled={!live} onChange={event => entry.change(event.target.value)} />}
      {state === 'ready' && <>
        {!live && <p className="notice">{tr('请等待连接和实时观测恢复。', 'Wait for a live connection and current observations.')}</p>}
        {!fixed && question.trim() && !valid(question) && <p role="alert">{tr('最多 1024 个 UTF-8 字节，含空格。', 'Limit: 1024 UTF-8 bytes including spaces.')}</p>}
        {fixed ? <div className="disclosure" id="commission-disclosure">
          <strong>{tr('先预览，不执行。另批一次才允许采集。','Preview only. Digging requires separate approval.')}</strong>
          <p>{tr('预览即用掉唯一机会。取消、过期、没有目标或未收到结果均不恢复。不会自动改用另一种方式。','Preview spends the only attempt, even on cancellation, expiry, no target or a lost response. No automatic fallback.')}</p>
        </div> : <div className="disclosure" id="commission-disclosure">
          <strong>laneai.dev · {playerModel}</strong>
          <p>{tr('只外发上方原文，不附游戏数据或历史。请勿填写隐私信息。仅一次请求，可能计费；拒绝、超时或失败后均不能重试。', 'Your text only, exactly as entered. No game data or history. Omit private details. One model request; charges may apply. No retries after refusal, expiry or failure.')}</p>
        </div>}
      </>}
      {review && <div className="disclosure" id="commission-disclosure">
        <strong>{tr('挖掘', 'Dig')} 1 × {review.block === 'dirt' ? tr('泥土', 'Dirt') : tr('草方块', 'Grass block')} {coords(review.target)}</strong>
        <p>{tr('现有泥土', 'Dirt before')}: {review.dirtBefore} · {tr('目标', 'Goal')}: {review.dirtBefore + 1}</p>
        <p>{tr('起点', 'Start')} {coords(review.from)} · {tr('站位', 'Stand')} {coords(review.stand)}</p>
        <p>{moving ? tr('最多前进一步，再尝试原路返回一步，即使未挖掘也可能返回。', 'At most one step out and one step back along the same path, even if no dig occurs.') : tr('原地挖掘，不走动。', 'Dig in place without walking.')}</p>
        {review.from.y > review.stand.y && <p>{tr('前方有一格落差，返回需跳回原位，可能失败。', 'One-block drop. The jump back to the start may fail.')}</p>}
        <p>{tr('可能改变地形，工具可能损耗 1 点。移动有风险，不保证拾取或返回。', 'Terrain may change. Tool wear up to 1. Movement carries risk; pickup and return are not guaranteed.')}{!fixed && tr('修改内容将取消委托。',' Editing cancels this commission.')}</p>
        {view.state === 'preview' && <p>{tr('授权截止', 'Approve by')} {new Date(view.expiresAt).toLocaleTimeString()}</p>}
      </div>}
      {(review || state === 'ready') && <div className="composer-actions" key={state}>
        <label><input type="checkbox" aria-describedby="commission-disclosure" autoComplete="off" checked={consent}
          disabled={!live || (!fixed && !valid(question))} onChange={event => entry.allow(event.target.checked)} />
          {review ? tr('仅允许上述游戏操作一次', 'Allow only this game action once') : fixed ? tr('仅允许预览一次','Allow one preview only') : tr('仅允许本次外发原文', 'Allow sending this text once')}</label>
        <button className="primary" disabled={!live || !consent || (!fixed && !valid(question))} onClick={entry.submit}>
          {review ? tr('授权一次', 'Approve once') : fixed ? tr('预览固定目标','Preview fixed goal') : tr('发送委托', 'Send request')}</button>
      </div>}
    </div>}
    {!historyOnly && (review || state === 'proposing' || state === 'acting') && <button className="danger-quiet" onClick={entry.revoke}>{tr('取消委托', 'Cancel commission')}</button>}
    {scope && (['unknown', 'pending', 'unavailable'].includes(state) || (historyOnly && state === 'ready')) && <button onClick={entry.lookup}>{tr('查询结果', 'Check result')}</button>}
  </section>;
}
