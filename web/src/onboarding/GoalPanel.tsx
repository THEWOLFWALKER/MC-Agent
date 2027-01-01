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
  skills?: string[] | boolean;
  inspect: () => void;
  zh: boolean;
};

export function GoalPanel({ target, model, body, chooseModel, chooseBody, text, edit, busy, ready, submit, response, history, skills, inspect, zh }: Props) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const send = () => { if (ready && !busy && text.trim()) submit(); };
  const name = tr('描述目标', 'Describe your goal');
  const turn = ({goal, message}: NonNullable<Props['response']>) => <>
    <p className="user-turn">{goal}</p>
    <div className="agent-turn"><Icon name="cube" /><div><strong>MC-Agent</strong><p>{translate(message, zh)}</p></div></div>
  </>;
  return <section className="goal-panel" aria-label={tr('发送目标', 'Run a goal')}>
    <div className="transcript" role="log" aria-label={tr('本次对话', 'Session messages')}>
      {!response && <div className="welcome">
        <span className="welcome-symbol"><Icon name="cube" /></span>
        <h2>{tr('接下来，想做什么？', 'What’s next?')}</h2>
        <p>{tr('用自己的话描述目标。你可以随时暂停，或在下一轮改变方向。', 'Describe your goal in your own words. Pause at any time or change direction in your next message.')}</p>
      </div>}
      {history.map((item, index) => <div key={index} className="turn">{turn(item)}</div>)}
      {response && <section aria-label={tr('目标回复', 'Goal response')} className="turn">
        {turn(response)}
        <p className="verification">{tr('游戏结果未经核实，请对照操作前后的独立观测。', 'Game outcome not verified. Compare independent observations before and after the action.')}</p>
        <button className="text-action" onClick={inspect}>{tr('查看任务与效果', 'Inspect tasks and effects')}</button>
      </section>}
    </div>
    <div className="compose-area">
      <div className="goal-options">
        <label>
          <input type="checkbox" aria-label={tr('已配置模型', 'Configured model')} disabled={!target.model || busy} checked={Boolean(model && model === target.model)} onChange={e => chooseModel(e.target.checked ? target.model : '')} />
          <span><span className="option-title">{tr('模型', 'Model')}</span><span>{target.model || translate(target.modelReason ?? '', zh)}</span></span>
        </label>
        <label>
          <input type="checkbox" aria-label={tr('游戏连接', 'Game connection')} disabled={!target.body || busy} checked={Boolean(body && body === target.body)} onChange={e => chooseBody(e.target.checked ? target.body : '')} />
          <span><span className="option-title">{tr('游戏连接', 'Game connection')}</span>{target.live && <span>{tr('Minecraft 26.1 · 候选连接', 'Minecraft 26.1 · candidate')}</span>}
            {target.bodyReason && <span>{translate(target.bodyReason, zh)}</span>}
          </span>
        </label>
      </div>
      <div className="composer">
        <textarea aria-label={name} rows={3} value={text} onChange={e => edit(e.target.value)} placeholder={tr('描述目标或补充要求…', 'Describe a goal or add instructions…')}
          onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
        <div className="composer-actions">
          <span>{!target.key ? tr('暂时无法发送，可先起草目标', 'Sending unavailable. You can still draft a goal.') : !ready ? tr('请先确认模型和游戏连接', 'Confirm the model and connection first') : tr('⌘ / Ctrl + Enter 发送', '⌘ / Ctrl + Enter to send')}</span>
          <button className="primary" aria-keyshortcuts="Control+Enter Meta+Enter" disabled={busy || !ready || !text.trim()} onClick={send}><Icon name="send" />{tr('发送目标', 'Run goal')}</button>
        </div>
      </div>
      <p className="permission-note">{tr('发送后，模型会收到目标，并可能操作游戏。', 'Sending shares the goal with the model and may change the game world.')}</p>
      {target.live && <p className="skills">{tr('服务报告的技能：', 'Reported skills: ')}{Array.isArray(skills) ? skills.join(' · ') || tr('暂无', 'none') : tr('未知', 'unavailable')}</p>}
    </div>
  </section>;
}
