import React, { useLayoutEffect, useRef, useState } from 'react';
import { consultNote } from './api';

// The launcher offered the paired operator a reference note, not instructions.
export function WorkspaceHint({ zh }: { zh: boolean }) {
  const [state, setState] = useState<'pending' | 'unavailable' | Awaited<ReturnType<typeof consultNote>>>();
  const pending = useRef<AbortController>();
  const tr = (cn: string, en: string) => zh ? cn : en;
  useLayoutEffect(() => () => { pending.current?.abort(); }, []);
  async function read() {
    if (state || pending.current || document.hidden) return;
    const request = new AbortController();
    pending.current = request; setState('pending');
    const timer = setTimeout(() => request.abort(), 4000);
    try {
      const result = await consultNote(request.signal).catch(() => undefined);
      setState(!request.signal.aborted && !document.hidden && result ? result : 'unavailable');
    } finally { clearTimeout(timer); }
  }
  const category = state === 'gather' ? tr('采集', 'gather') : state === 'explore' ? tr('探索', 'explore') : tr('未指定', 'unspecified');
  return state ? <p role="status">{state === 'pending' ? tr('正在查阅本地便签…', 'Reading local note…')
    : state === 'unavailable' ? tr('未能确认便签类别。', 'Note category unavailable.')
    : tr(`便签类别：${category}。仅供参考，未执行。`, `Note category: ${category}. Reference only; no action taken.`)}</p>
    : <div className="actions"><button onClick={() => void read()}>{tr('查阅本次便签', 'Check session note')}</button>
      <span className="muted">{tr('仅查看启动时提供的活动类别。', 'Only shows the activity category provided at startup.')}</span></div>;
}
