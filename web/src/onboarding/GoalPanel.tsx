import React from 'react';
import type { connection } from './connection';
import { Icon, translate } from './ui';

type Props = {
  target: ReturnType<typeof connection>;
  model: string;
  body: string;
  chooseModel: (model: string) => void;
  chooseBody: (body: string) => void;
  text: string;
  edit: (text: string) => void;
  busy: boolean;
  ready: boolean;
  submit: () => void;
  response?: { goal: string; message: string };
  history: { goal: string; message: string }[];
  activeGoal?: string;
  executing?: { name: string; count: number };
  modelName?: string;
  bodyIssue?: string;
  inspectExecution: () => void;
  inspect: () => void;
  zh: boolean;
};

export function GoalPanel({ target, model, body, chooseModel, chooseBody, text, edit, busy, ready, submit, response, history, activeGoal, executing, modelName, bodyIssue, inspectExecution, inspect, zh }: Props) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const send = () => { if (ready && !busy && text.trim()) submit(); };
  const name = tr('描述目标', 'Describe your goal');
  const connectionLabel = tr('游戏连接', 'Game connection');
  const permissionLabel = tr('授权游戏操作', 'Allow game actions');
  const turn = ({goal, message}: NonNullable<Props['response']>) => <>
    <p className="user-turn">{goal}</p>
    <div className="agent-turn"><Icon name="cube" /><div><strong>MC-Agent</strong>
      {message.startsWith('Model reply: ') && <span className="verification">{tr('结果未确认', 'Game outcome not verified')}</span>}
      <p>{translate(message, zh)}</p></div></div>
  </>;
  return <section className="goal-panel" aria-label={tr('发送目标', 'Run a goal')}>
    <div className="transcript" role="log" aria-label={tr('本次对话', 'Session messages')}>
      {(activeGoal || executing) && <div className="current-goal">
        {activeGoal && <><span>{tr('当前目标', 'Current goal')}</span><h2 className="hero-explain">{activeGoal}</h2></>}
        {executing && <button className="text-action" onClick={inspectExecution}><Icon name="tasks" />{executing.name}{executing.count > 1 && ` +${executing.count - 1}`}</button>}
      </div>}
      {!response && !history.length && !activeGoal && !executing && <div className="welcome">
        <span className="welcome-symbol"><Icon name="cube" /></span>
        <h2>{tr('接下来，想做什么？', 'What’s next?')}</h2>
      </div>}
      {history.map((item, index) => <div key={index} className="turn">{turn(item)}</div>)}
      {response && <section aria-label={tr('目标回复', 'Goal response')} className="turn">
        {turn(response)}
        {!busy && <button className="text-action" onClick={inspect}>{tr('查看任务与效果', 'Inspect tasks and effects')}</button>}
      </section>}
    </div>
    <div className="compose-area">
      <div className="goal-options">
        <label>
          <input type="checkbox" aria-label={tr('已配置模型', 'Configured model')} aria-describedby="model-identity" disabled={!target.model || busy} checked={Boolean(model && model === target.model)} onChange={e => chooseModel(e.target.checked ? target.model : '')} />
          <span id="model-identity"><span className="option-title">{tr('模型', 'Model')}</span><span>{target.model || modelName}</span>
            {target.modelReason && target.modelReason !== target.bodyReason && <span>{translate(target.modelReason, zh)}</span>}
          </span>
        </label>
        <label>
          <input type="checkbox" aria-label={target.body ? `${permissionLabel} (${connectionLabel})` : connectionLabel} aria-describedby="connection-identity" disabled={!target.body || busy} checked={Boolean(body && body === target.body)} onChange={e => chooseBody(e.target.checked ? target.body : '')} />
          <span id="connection-identity"><span className="option-title">{target.body ? permissionLabel : connectionLabel}</span>{target.live && <span>{tr('Minecraft 26.1 · 候选连接', 'Minecraft 26.1 · candidate')}</span>}
            {bodyIssue && <span>{translate(bodyIssue, zh)}</span>}
          </span>
        </label>
      </div>
      <div className="composer">
        <textarea aria-label={name} rows={3} value={text} onChange={e => edit(e.target.value)} placeholder={tr('描述目标或补充要求…', 'Describe a goal or add instructions…')}
          onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
        <div className="composer-actions">
          <span>{!target.key ? tr('仅可起草', 'Sending unavailable') : !ready ? tr('发送给模型并允许操作游戏', 'Sending to the model may change the game world.') : tr('⌘ / Ctrl + Enter 发送', '⌘ / Ctrl + Enter to send')}</span>
          <button className="primary" aria-keyshortcuts="Control+Enter Meta+Enter" disabled={busy || !ready || !text.trim()} onClick={send}><Icon name="send" />{tr('发送目标', 'Run goal')}</button>
        </div>
      </div>
    </div>
  </section>;
}
