import React, { useRef, useState } from 'react';

// Deliberately has no access to the agent message, goal or conversation.
export function GameChat({ zh, send }: { zh: boolean; send: (text: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const [approved, setApproved] = useState(false);
  const submitting = useRef(false);
  const tr = (cn: string, en: string) => zh ? cn : en;
  if (draft === undefined) return <button onClick={() => setDraft('')}>{tr('游戏聊天', 'Game chat')}</button>;
  const valid = Boolean(draft.trim()) && !draft.trimStart().startsWith('/') && draft.length <= 256
    && !/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(draft);
  function close() { setApproved(false); setPreview(undefined); setDraft(undefined); }
  return <div className="confirmation" role="group" aria-label={tr('游戏聊天', 'Game chat')}>
    <label>{tr('游戏聊天内容', 'Game chat text')}<textarea rows={2} value={draft} autoComplete="off" onChange={event => {
      setApproved(false); setPreview(undefined); setDraft(event.target.value);
    }} /></label>
    <p className="muted">{tr('其他玩家可能看到。限单行普通文字，不要输入命令或秘密。', 'Other players may see this. One line of plain text only. No commands or secrets.')}</p>
    {draft && !valid && <p role="alert">{tr('请检查开头的斜线、换行、控制字符或长度（最多 256）。', 'Check for a leading slash, line breaks, control characters or a length over 256.')}</p>}
    {preview !== undefined && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{tr('将发到游戏：', 'To game chat: ')}<bdi>{preview}</bdi></p>}
    {preview !== undefined && <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />
      {tr('我确认发送到游戏聊天', 'I confirm sending this to game chat')}</label>}
    <div className="actions">
      <button onClick={close}>{tr('取消聊天', 'Cancel chat')}</button>
      {preview === undefined ? <button key="preview" disabled={!valid} onClick={() => { if (valid) setPreview(draft); }}>{tr('预览游戏聊天', 'Preview game chat')}</button>
        : <button key="send" className="danger" disabled={!approved} onClick={event => {
          if (!approved || event.detail > 1 || submitting.current || !valid || preview !== draft) return;
          submitting.current = true; close();
          void send(preview).finally(() => { submitting.current = false; });
        }}>{tr('发送到游戏聊天', 'Send game chat')}</button>}
    </div>
  </div>;
}
