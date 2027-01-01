import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, hasPairToken, playerModel, questionScope, validQuestion,
  type Capabilities, type Config, type PlayerAnswer, type Provider, type Status } from './api';

type Result = 'asking' | 'canceled' | 'unknown' | PlayerAnswer;

export function useQuestion(visible: boolean, connected: boolean, status?: Status, caps?: Capabilities,
  provider?: Provider, config?: Config, inventoryDenied?: boolean) {
  const [question, edit] = useState('');
  const generation = useRef(0);
  const [composer, resetComposer] = useState(0);
  const retire = useCallback(() => { resetComposer(++generation.current); edit(''); }, []);
  const [approved, setApproved] = useState(false);
  const permission = useRef<string>();
  const resetApproval = useCallback(() => { permission.current = undefined; setApproved(false); }, []);
  const [result, show] = useState<Result>();
  const [denied, deny] = useState(false);
  const paired = config?.pairing === true && hasPairToken() && !denied;
  const scope = visible && connected && paired ? questionScope(status, caps, provider, config) : undefined;
  const current = useRef<string>();
  const lastConfig = useRef(config);
  const pending = useRef<AbortController>();
  const abort = useCallback(() => {
    const controller = pending.current;
    pending.current = undefined;
    controller?.abort();
  }, []);
  // A reconnect or pause/resume pair can arrive before React renders. Revoke
  // synchronously in event handlers, not only when the new scope is painted.
  const revoke = useCallback(() => {
    abort(); resetApproval(); retire(); show(undefined);
  }, [abort, resetApproval, retire]);
  const reject = useCallback(() => { revoke(); deny(true); }, [revoke]);
  const check = useCallback((next: Status, nextCaps?: Capabilities, nextProvider?: Provider, nextConfig?: Config) => {
    if (current.current && current.current !== questionScope(next, nextCaps, nextProvider, nextConfig ?? lastConfig.current)) revoke();
  }, [revoke]);
  useLayoutEffect(() => {
    if (current.current !== scope) revoke();
    current.current = scope;
    lastConfig.current = config;
  }, [scope, config, revoke]);
  useLayoutEffect(() => { if (inventoryDenied) reject(); }, [inventoryDenied, reject]);
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const hide = () => { if (document.hidden) revoke(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', revoke);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', revoke);
      abort();
    };
  }, [abort, revoke]);

  const ask = async () => {
    if (generation.current !== composer || !scope || current.current !== scope || !status?.context || !approved || permission.current !== question || pending.current || document.hidden || !validQuestion(question)) return;
    const controller = new AbortController();
    pending.current = controller;
    resetApproval(); retire(); show('asking');
    try {
      const answer = await api.askPlayer(question, status.context, controller.signal);
      if (pending.current === controller) show(answer ?? 'unknown');
    } catch (error) {
      if (pending.current !== controller) return;
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) reject();
      else show('unknown');
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  };
  return { scope, paired, question, composer, approved, result, ask, revoke, check, reject, denied,
    approve: (value: boolean) => {
      if (generation.current !== composer || pending.current || !scope || current.current !== scope || document.hidden || !hasPairToken()) return;
      permission.current = value ? question : undefined; setApproved(value);
    },
    pairedAgain: () => { revoke(); deny(false); },
    change: (value: string) => {
      if (generation.current !== composer) return;
      if (!scope || current.current !== scope || document.hidden || !hasPairToken()) { revoke(); return; }
      resetApproval(); if (!pending.current) show(undefined); edit(value);
    },
    cancel: () => {
      if (!pending.current) return;
      if (!scope || current.current !== scope || document.hidden || !hasPairToken()) { revoke(); return; }
      abort(); resetApproval(); show('canceled');
    } };
}

export function PlayerReadonly({ entry, zh }: { entry: ReturnType<typeof useQuestion>; zh: boolean }) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const { question, result, approved, paired, scope } = entry;
  const asking = result === 'asking';
  const valid = validQuestion(question);
  const title = tr('只读提问', 'Read-only question');
  const answer = tr('模型回答', 'Model answer');
  const consent = tr('仅本次允许外发问题和两类游戏数据', 'Allow this question and both types of game data to be sent once');
  return <section className="player-question" aria-label={title}>
    <h2>{title}</h2>
    <p className="muted">{tr('Minecraft 26.1 独立角色 · 不执行游戏操作', 'Independent Minecraft 26.1 character · No game actions')}</p>
    <p role="status" className={scope ? 'muted' : 'notice'}>{!paired
      ? tr('提问需要有效配对。请重启服务并重新配对。', 'To ask questions, restart the service and pair again.')
      : !scope ? tr('连接中断或只读条件不满足。请检查连接、暂停状态和服务配置。', 'Connection interrupted or read-only mode unavailable. Check the connection, pause state and service configuration.')
      : asking ? tr('正在等待模型回答。可以先写下一题，不会自动发送。', 'Waiting for the model. Draft the next question here. It won’t be sent automatically.')
      : result === 'unknown' ? tr('未获得可核验的回答。请检查连接后重新提问。', 'No verified answer. Check the connection before asking again.')
      : result === 'canceled' ? tr('已取消提问。已发内容无法撤回。', 'Question canceled. Already sent data cannot be recalled.')
      : tr('浏览器已配对 · 每次只发送一个问题，不附带历史。', 'Browser paired · Each question is sent without history.')}</p>
    <div className="compose-area composer">
      {!asking && result && question && <p className="muted">{tr('结果或状态属于上一题。草稿尚未发送。','The answer or status is for the previous question. This draft is unsent.')}</p>}
      <textarea key={entry.composer} aria-label={tr('问题', 'Question')} value={question} disabled={!scope} autoComplete="off" spellCheck={false}
        placeholder={tr('背包里有多少橡木木板？', 'How many oak planks are in the inventory?')}
        onChange={event => entry.change(event.target.value)} rows={2} />
      {question.trim() && !valid && <p role="alert" className="notice">{tr('问题不能超过 1024 个 UTF-8 字节。', 'Limit: 1024 UTF-8 bytes.')}</p>}
      <div id="question-disclosure" className="disclosure">
        <p><strong>{tr('发送至 ', 'Sent to ')}laneai.dev · {playerModel}</strong></p>
        <p>{tr('模型会收到问题原文，你填写的身份信息不保证脱敏。即便只问背包，也可能发送以下两类数据：', 'The model receives your question as written. Personal details may not be redacted. Even an inventory question can send both:')}</p>
        <ul>
          <li>{tr('背包：全部物品 ID 和数量。', 'Inventory: all item IDs and counts.')}</li>
          <li>{tr('附近环境：维度、绝对位置、朝向和附近已观察格，每次最多 64 格，半径不超过 4 格。', 'Nearby blocks: dimension, absolute position, orientation and up to 64 observed blocks per read within radius 4.')}</li>
        </ul>
        <p>{tr('每题最多 3 次模型请求、2 次读取，可能计费。取消不能撤回已发内容。', 'Up to 3 model requests and 2 reads per question; charges may apply. Canceling cannot recall data already sent.')}</p>
      </div>
      <div className="composer-actions">
        <label><input type="checkbox" autoComplete="off" aria-describedby="question-disclosure" checked={approved}
          onChange={event => entry.approve(event.target.checked)} disabled={!scope || !valid || asking} />{consent}</label>
        {asking ? <button className="danger-quiet" onClick={entry.cancel}>{tr('取消提问', 'Cancel question')}</button>
          : <button className="primary" disabled={!scope || !approved || !valid} onClick={entry.ask}>{tr('发送问题', 'Send question')}</button>}
      </div>
    </div>
    <div aria-live="polite">
      {scope && typeof result === 'object' && <section aria-label={answer}>
        <h3>{answer}</h3>
        <p className="muted">{tr('本次已读取：', 'Reads: ')}{result.reads.map(read => read === 'inventory' ? tr('背包', 'Inventory') : tr('附近方块', 'Nearby blocks')).join(' · ')}
          {tr(` · 模型请求 ${result.requests} 次`, ` · ${result.requests} model requests`)}</p>
        <p className="notice">{tr('仅依据当时的有限观测，可能有误，不能证明当前状态或操作结果。', 'Limited to earlier observations; this may be wrong and is not proof of current state or game outcomes.')}</p>
        <p className="answer-text" dir="auto">{result.text}</p>
      </section>}
    </div>
  </section>;
}
