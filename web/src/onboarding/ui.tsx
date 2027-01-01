import React from 'react';

const paths = {
  overview: 'M5 18a3 3 0 0 1-2-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7l-6 4z M8 9h8 M8 13h5',
  conversation: 'M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  tasks: 'M9 6h12M9 12h12M9 18h12M3 5l1.5 1.5L7 3M3 11l1.5 1.5L7 9M3 18h2',
  world: 'M12 2a10 10 0 1 0 .01 0M2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20',
  settings: 'M10 2h4l.8 3 2 .8 2.7-1.1 2 3.5-2.2 2.2v3.2l2.2 2.2-2 3.5-2.7-1.1-2 .8-.8 3h-4l-.8-3-2-.8-2.7 1.1-2-3.5 2.2-2.2v-3.2L2.5 8.2l2-3.5 2.7 1.1 2-.8z M12 9a3 3 0 1 0 .01 0',
  send: 'M12 20V4M5 11l7-7 7 7',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4v16l13-8z',
};
export function Icon({name}: {name: keyof typeof paths | 'cube'}) {
  if (name === 'cube') return <svg className="agent-mark" aria-hidden="true" width="32" height="32" viewBox="0 0 48 48">
    <path fill="#0753ac" d="M2 11 27 3l19 9v25l-19 8-25-9z" />
    <path fill="#68bcff" d="M2 11 27 3l19 9-19 8z" />
    <path fill="#2791ec" d="m16 6.5 6-2 6 3-6 2zM32 13l6-2 5 2-6 2z" />
    <path fill="var(--primary)" d="m2 11 25 9v25L2 36z" />
    <path fill="#fff" d="m8 22 4 1.5v7L8 29zm11 4 4 1.5v7L19 33z" />
    <path fill="#1475d5" d="m35 26 5-2v5l-5 2zm5 3 6-2.5v5L40 34z" />
  </svg>;
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
export function initialChinese() {
  if (typeof document === 'undefined') return false;
  try {
    const locale = localStorage.getItem('mc-agent.locale');
    if (locale) return locale === 'zh-CN';
  } catch { /* Use browser locale when storage is disabled. */ }
  return !navigator.language.toLowerCase().startsWith('en');
}

const messages: Record<string, string> = {
  'Model unavailable. Configure a model in the control service.': '没有可用模型，请先在控制服务中配置。',
  'Model status changed. Refresh before selecting a model.': '模型配置有变化，请刷新后重新选择。',
  'Model unavailable. The service has no enabled network provider.': '控制服务未开启模型网络访问。',
  'Connection unavailable. Start the service with the Minecraft 26.1 candidate enabled.': '未连接游戏，请先在服务端启用 Minecraft 26.1 候选连接。',
  'The candidate session is not running.': '游戏会话尚未运行。',
  'Waiting for a current server observation without gaps.': '等待服务器更新完整的世界状态。',
  'Read only. Game actions are disabled by the service.': '当前只读，服务未授权游戏操作。',
  'Pair this browser first': '请先配对浏览器。', 'Current status is unavailable': '暂时无法读取连接状态。',
  'Runtime is closed': '服务已关闭。', 'Runtime is stopping': '服务正在停止。', 'Waiting for HTTP status': '正在读取连接状态。',
  'Checking the selected connection…': '正在确认连接…', 'Waiting for the agent…': '正在等待回复…',
  'The service rejected this request. Check your session and settings.': '服务拒绝了请求，请检查会话和设置。',
  'Request accepted. No final response yet.': '服务已收到目标，暂时没有最终回复。',
  'Outcome unknown. Check Tasks before retrying.': '结果未知。重试前请先查看任务。',
  'The turn limit was reached. Check Tasks before continuing.': '已达到本轮上限。继续前请先查看任务。',
  'The turn ended without a model reply. Check Tasks for recorded actions.': '本轮没有模型回复。请在任务中查看操作记录。',
  'Connection or availability changed. Check Tasks for the prior turn.': '连接或权限已变化，请在任务中查看上一轮记录。',
  'Interruption requested. Check runtime status and Tasks before continuing.': '已请求中断。继续前请核对状态和任务。',
  'Outcome unknown.': '结果未知。',
  'Paused': '已暂停', 'Running': '运行中', 'Idle': '空闲', 'Closed': '已关闭', 'Stopping': '正在停止',
  'Pairing required': '等待配对', 'Status unavailable': '无法读取状态', 'Awaiting status': '等待连接',
  'Client disconnected': '客户端已断开', 'Recovery required': '需要恢复会话', 'Client diagnostics · read only': '客户端诊断 · 只读',
  'Client recovery suspended': '客户端恢复已暂停', 'Waiting for client observation': '等待客户端观测',
  'Select the model and connection in Overview': '请先在会话中选择模型和游戏连接', 'Waiting for the current turn': '等待本轮结束',
  'A command is in flight': '正在执行命令', 'Goal id and text are required': '请输入目标编号和内容', 'No active goal to revise': '没有可修改的目标',
  'Runtime is already paused': '已暂停', 'Runtime is not paused and has no recoverable failure': '未暂停且无可恢复的故障',
  'Select an execution first': '请先选择执行记录', 'Message text is required': '请输入消息',
};
export function translate(text: string, zh: boolean) {
  if (!zh) return text;
  if (text.startsWith('Model reply: ')) return text.slice('Model reply: '.length);
  return messages[text] ?? text;
}

export function dimensionLabel(dimension: unknown, zh: boolean) {
  if (typeof dimension !== 'string') return;
  switch (dimension.replace(/^minecraft:/, '')) {
    case 'overworld': return zh ? '主世界' : 'Overworld';
    case 'the_nether': return zh ? '下界' : 'Nether';
    case 'the_end': return zh ? '末地' : 'End';
    default: return dimension;
  }
}

export function skillLabel(id: string, zh: boolean) {
  switch (id) {
    case 'look_at': return zh ? '正在转向' : 'Looking at target';
    case 'dig_one': return zh ? '正在挖掘方块' : 'Mining a block';
    case 'gather_blocks': return zh ? '正在采集方块' : 'Gathering blocks';
    case 'collect_nearby': return zh ? '正在拾取掉落物' : 'Picking up nearby items';
    case 'return_to_place': return zh ? '正在返回标记点' : 'Returning to a saved place';
    case 'send_chat': return zh ? '正在发送游戏消息' : 'Sending game chat';
    case 'navigate_to': return zh ? '正在前往目的地' : 'Navigating';
    case 'place_one': return zh ? '正在放置方块' : 'Placing a block';
    default: return zh ? `正在执行 ${id}` : `Running ${id}`;
  }
}
