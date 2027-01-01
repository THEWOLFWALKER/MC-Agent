import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { parseSession, parseView, post, previewLease, valid, validCode, type Op, type Selection, type SetupView } from './protocol';
import './setup.css';

const zh = navigator.language.toLowerCase().startsWith('zh');
const t = (cn: string, en: string) => zh ? cn : en;
document.documentElement.lang = zh ? 'zh-CN' : 'en';
document.title = t('MC-Agent · 玩家设置','MC-Agent · Player setup');
const modes = {
  fixed: t('固定目标 · 非模型','Fixed goal · No model'),
  inventory: t('仅背包','Inventory only'), questions: t('只读提问','Read-only questions'), commission: t('单次委托','One-time commission'),
};
const reasons = new Map([
  ['setup-selection-invalid', t('请核对玩家名、世界标签和指定端口。','Check the player name, world label and pinned port.')],
  ['setup-model-unavailable', t('未配置模型，不能使用此模式。','This mode requires a model configured by the operator.')],
  ['setup-selection-locked', t('只能使用上次保存的设置。','Use the previously saved settings.')],
  ['setup-preflight-failed', t('本地检查未通过。请核对 26.1 安装、运行环境和保存的状态。','Local check failed. Check the 26.1 installation, runtime and saved state.')],
  ['setup-ticket-invalid', t('预览已失效，请重新预览。','Preview expired. Make a new preview.')],
  ['setup-source-changed', t('安装或状态已改变，请重新预览。','Installation or state changed. Preview again.')],
  ['setup-child-exited', t('玩家进程意外退出。','The player process exited unexpectedly.')],
  ['setup-stop-uncertain', t('未确认已停止。','Stop not confirmed.')],
  ['setup-start-uncertain', t('未确认是否已启动。','Start not confirmed.')],
  ['unauthorized', t('授权无效。请在启动器终端确认状态。','Authorization failed. Check the launcher terminal.')],
]);
const unknown = t('结果未确认。不会自动重试，请查询状态。','Outcome unconfirmed. Check status. Nothing will be retried automatically.');
const recovery = t('若设置页失联或配对码已用过，请回到原终端按 Ctrl+C，等看到 Stopped 后再启动。','If the setup page lost contact or the code was already used, press Ctrl+C in the original terminal and wait for Stopped before restarting.');
const expired = reasons.get('setup-ticket-invalid')!;
const hiddenPreview = t('此页不再使用该预览。取消不保证送达，请重新预览。','This page discarded the preview. Cancellation delivery is not guaranteed. Preview again.');
const blank: Selection = {version:'26.1', auth:'offline', port:0, username:'', world:'', mode:'inventory', approach:false};
const landmarkNote = t('开启不等于保存。仅在本机长期保留一个脚格，本版不能覆盖或删除。多次查距可能推断位置。换服、改映射、重置或替换存档后请停用。',
  'Enabling does not save a point. One foot cell is kept locally long term. This version cannot overwrite or delete it. Repeated checks may reveal location. Disable after a server, mapping or save change or reset.');
const withoutLandmark = ({landmark, ...rest}: Selection): Selection => rest;

export function RunningPlayer({child,mode,inventoryOnly,show,setShow}: {
  child: NonNullable<SetupView['child']>; mode: Selection['mode']; inventoryOnly:boolean; show:boolean; setShow:(value:boolean)=>void;
}) {
  const link = <><a target="_blank" rel="noreferrer noopener" href={child.url}>{t('打开玩家页面','Open player page')}</a><p>{child.url}</p></>;
  return <>
    {mode === 'fixed' && <p>{t('请保留首次配对的玩家页。关闭或整页刷新会失去操作权限，即使未使用也无法恢复。请用页内“更新状态（不重载）”。重开只能查记录，查不到不代表未发送，请勿补发。要停止玩家，请点击本页顶部的“停止”。',
      'Keep the original paired player tab open. Closing or reloading it permanently removes action permission, even if unused. Use Update status (no reload). Reopening only allows history checks. A missing record does not mean the request was not sent. Do not resend. To stop the player, select Stop above.')}</p>}
    {!inventoryOnly && link}
    <p>{inventoryOnly ? t('点击“显示配对码”，在玩家页手动配对，再点击“查看背包”。关闭此页不会停止玩家，请使用顶部的停止按钮。','Select Show pairing code, pair manually on the player page, then select View inventory. Closing this page does not stop the player. Use Stop above.') : t('请在新页面手动配对，查看背包或可用记录。关闭此页不会停止玩家，请使用顶部的停止按钮。','Pair manually on the new page to see inventory or available history. Closing this page does not stop the player. Use Stop above.')}</p>
    <button aria-expanded={show} onClick={()=>setShow(!show)}>{show?t('隐藏配对码','Hide pairing code'):t('显示配对码','Show pairing code')}</button>
    {show && <code>{child.code}</code>}
    {inventoryOnly && link}
  </>;
}

function Setup() {
  const session = useRef(''), sequence = useRef(0), inflight = useRef<Op>(), deadline = useRef(0);
  const optIn = useRef(false);
  const pairSubmitted = useRef(false);
  const lease = useRef<ReturnType<typeof previewLease>>();
  const [view,setView] = useState<SetupView>();
  const [busy,setBusy] = useState<Op>();
  const [draft,setDraft] = useState(blank);
  const [code,setCode] = useState(''), [show,setShow] = useState(false), [notice,setNotice] = useState('');
  const [uncertain,setUncertain] = useState(false);
  const [seconds,setSeconds] = useState(0);
  const phase = view?.phase, preview = view?.preview, saved = view?.saved;
  const inventoryOnly = view?.inventoryOnly === true;
  const canStop = !!session.current && (uncertain || busy === 'start' || phase === 'starting' || phase === 'running');
  const canEdit = phase === 'idle' && !busy && !uncertain;
  const current = preview?.selection ?? saved ?? draft;
  const remaining = () => Math.min((preview?.expiresAt ?? 0) - Date.now(), deadline.current - performance.now());

  // Never persist a permission across document navigation, including back/forward cache.
  useEffect(() => {
    const leave = () => { lease.current?.hide(); optIn.current=false; sequence.current++; session.current=''; document.getElementById('root')!.hidden=true; };
    const restore = (e: PageTransitionEvent) => { if (e.persisted) location.reload(); };
    const hide = () => {
      if (!document.hidden) return;
      setShow(false);
      if (!optIn.current) return;
      if (lease.current && inflight.current !== 'start' && inflight.current !== 'cancel') {
        lease.current.hide(); setNotice(hiddenPreview);
      }
      optIn.current=false; setDraft(withoutLandmark);
      setView(old => old?.preview?.selection.landmark ? {...old,phase:'idle',preview:undefined} : old);
    };
    window.addEventListener('pagehide',leave); window.addEventListener('pageshow',restore); document.addEventListener('visibilitychange',hide);
    return () => { window.removeEventListener('pagehide',leave); window.removeEventListener('pageshow',restore); document.removeEventListener('visibilitychange',hide); };
  },[]);
  useEffect(() => {
    if (!preview || busy || uncertain) return;
    const tick = () => {
      const left=remaining();
      if (left <= 0 || left > 60000) {
        optIn.current=false;setDraft(withoutLandmark);setView({...view!,phase:'idle',preview:undefined});setNotice(expired);
      } else setSeconds(Math.ceil(left/1000));
    };
    tick(); const timer = setInterval(tick,200); return () => clearInterval(timer);
  },[preview,busy,uncertain]);

  async function run(op: Op) {
    if (op!=='pair' && !session.current) return;
    if ((op==='preview' && draft.landmark || op==='start' && preview?.selection.landmark) && (!optIn.current || document.hidden)) return;
    if (inflight.current && !(op==='stop' && ['start','status'].includes(inflight.current))) return;
    if (op==='pair' && (!validCode(code) || session.current || pairSubmitted.current)) return;
    if (op==='preview' && (!canEdit || !valid(draft,view!))) return;
    if (op==='start' && (!preview || !valid(preview.selection,view!) || uncertain || remaining()<=0 || remaining()>60000)) return;
    if ((op==='start'||op==='cancel') && preview?.selection.landmark && !lease.current?.consume(preview.ticket)) return;
    if (op==='preview') lease.current = draft.landmark ? previewLease(session.current) : undefined;
    const requestedLease = op==='preview' ? lease.current : undefined;
    const id = ++sequence.current;
    inflight.current=op;setBusy(op);setNotice('');setShow(false);
    try {
      if(op==='pair') {
        pairSubmitted.current=true; // A denied code and a consumed code are indistinguishable.
        setCode('');
        const paired = await post('pair',{code},'');
        if(id!==sequence.current)return;
        session.current=parseSession(paired);op='status';inflight.current=op;setBusy(op);
      }
      const body = op==='preview' ? draft : op==='start'||op==='cancel' ? {ticket:preview!.ticket} : {};
      const result = await post(op,body,session.current);
      if(id!==sequence.current && !requestedLease)return; // Stop supersedes even a late successful launch.
      const v = parseView(result,view,op==='preview'?draft:undefined);
      if (requestedLease && v.preview) {
        if (document.hidden || id!==sequence.current || !optIn.current) requestedLease.hide();
        const retained = requestedLease.receive(v.preview.ticket);
        if (id!==sequence.current) return;
        if (!retained) {
          optIn.current=false; setDraft(withoutLandmark); setView({...v,phase:'idle',preview:undefined}); setNotice(hiddenPreview); return;
        }
      }
      if (op==='start' && v.phase!=='running' || (op==='stop'||op==='cancel') && v.phase!=='idle' && v.phase!=='blocked') throw Error();
      if (v.preview) {
        // A read may find a ticket whose response was lost. It never grants Start.
        if(op!=='preview' || (v.preview.selection.landmark && !optIn.current)) {setView({...v,phase:'idle',preview:undefined});setNotice(expired);setUncertain(false);return;}
        const left=v.preview.expiresAt-Date.now();
        if(left<=0 || left>60000)throw Error('setup-ticket-invalid');
        deadline.current=performance.now()+left;setSeconds(Math.ceil(left/1000));
      }
      setView(v);setUncertain(false);
      if (!v.preview) optIn.current=false;
      setDraft(old=>v.saved ?? {...withoutLandmark(old),port:v.port});
    } catch(error) {
      if(id!==sequence.current)return;
      optIn.current=false;setDraft(withoutLandmark);
      const detail = reasons.get(error instanceof Error ? error.message : '');
      const lost = op!=='pair' && (op!=='preview' || !detail);
      setUncertain(lost);
      setNotice(op==='pair' ? t('设置配对未确认，请勿补发。先核对是否已有配对页。要结束当前会话和向导，请在原终端按 Ctrl+C，看到 Stopped 后再启动并使用新码。','Setup pairing unconfirmed. Do not resend. Check for an already paired tab. To stop the current session and wizard, press Ctrl+C in the original terminal. Wait for Stopped before restarting with a new code.')
        : lost ? (detail ?? unknown) + ' ' + recovery : detail ?? unknown);
    } finally {
      if(id===sequence.current){inflight.current=undefined;setBusy(undefined);}
    }
  }
  const busyText = busy==='start'?t('正在连接…','Connecting…'):busy==='stop'?t('正在停止…','Stopping…'):t('正在检查…','Checking…');
  const title = !session.current ? t('连接本地启动器','Pair with the local launcher') : busy ? busyText : uncertain ? t('状态未确认','Status unconfirmed') :
    phase==='blocked'?t('已阻止连接','Connection blocked'):phase==='running'?t('玩家进程已启动','Player process running'):
    phase==='starting'?t('正在连接','Connecting'):phase==='stopping'?t('正在停止','Stopping'):
    preview?t('确认连接','Review connection'):saved?t('上次保存的设置','Saved setup'):t('设置玩家','Set up a player');
  const modeNote = inventoryOnly ? t('只查背包。连接后需在玩家页手动配对，点击“查看背包”才会查询。不调用模型，不执行游戏操作。','Inventory only. After connecting, pair on the player page and select View inventory to check it. No model requests or game actions.') :
    current.mode==='inventory' && (draft.landmark || preview?.selection.landmark) ? t('背包只读，记点和查距需另行确认。不调用模型，不执行游戏操作。','Read-only inventory. Landmark requests need separate confirmation. No model requests or game actions.') :
    current.mode==='inventory' ? t('只查看本地背包，不调用模型，不执行游戏操作。','Local inventory only. No model requests or game actions.') :
    current.mode==='fixed' ? saved ? t('重新连接只能查记录，即使之前未使用也不能再预览或批准。','Reconnect to view records only. Preview and approval cannot be restored, even if unused.') :
      t('固定目标：再收集 1 块泥土。仅首次启动时配对的原玩家页可操作。关闭、刷新或停止，即使未使用也不恢复。玩家页先预览，不执行；另批一次才允许采集。预览只发一次，取消、过期、没有目标或未收到回复都不能重试。不会自动切换方式。',
        'Fixed goal: gain 1 more dirt. Only the original player tab paired on first launch can act. Closing, refreshing or stopping forfeits access even if unused. Preview once without digging; approval is separate. No retries after cancellation, expiry, no target or lost reply. No automatic fallback.') :
    current.mode==='questions' ? t('每次提问都需单独同意向 laneai.dev 发送问题原文，还可能发送完整背包（全部物品 ID 和数量）、维度、绝对位置、朝向和附近方块。可能收费，不执行游戏操作。','Each question requires separate consent to send your exact text to laneai.dev. This may also send all inventory item IDs and counts, dimension, absolute position, orientation and nearby blocks. Charges may apply. No game actions.') :
    t('一次泥土委托，不重置已有额度。需另行同意外发，仅向 laneai.dev 发送委托原文，可能收费。采集前还需单独批准。','One dirt commission. Existing allowance is not reset. With separate consent, only your exact text is sent to laneai.dev. Charges may apply. Digging needs separate approval.');
  return <>
    <header><div><strong>MC-Agent</strong><span>{t('玩家设置','Player setup')}</span>
      {canStop && <button className="stop" disabled={busy==='stop'} onClick={()=>void run('stop')}>{t('停止','Stop')}</button>}
    </div></header>
    <main>
      <h1 role="status">{title}</h1>
      {notice && <p role="alert">{notice}</p>}
      {!session.current ? <section>
        <label>{t('设置配对码','Setup code')}<input autoComplete="off" type="password" spellCheck={false} value={code} disabled={!!busy || pairSubmitted.current}
          onChange={e=>setCode(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void run('pair');}} /></label>
        <p>{t('输入本地终端中的一次性配对码。仅此页面有效，刷新后需重启启动器才能重新配对。','Enter the one-time code from your terminal. Refreshing loses access until the launcher restarts.')}</p>
        {!notice && <p>{recovery}</p>}
        <button className="primary" disabled={!validCode(code)||!!busy||pairSubmitted.current} onClick={()=>void run('pair')}>{t('配对','Pair')}</button>
      </section> : <>
        {!busy && !uncertain && phase==='blocked' && <section role="alert">{reasons.get(view?.reason ?? '') ?? t('无法确认上次会话的状态。','Previous session state is unknown.')}
          <p>{inventoryOnly ? t('请核对 26.1 安装和运行环境。此入口只支持查看背包。','Check the 26.1 installation and runtime. This entry is for inventory only.') : t('可能是 26.1 安装或运行环境不符。若上次保存的是提问或委托模式，请检查启动时是否遗漏了原来的 --api-key-file 参数。','The 26.1 installation or runtime may not match. If you saved questions or commission mode, check whether you omitted the original --api-key-file option at launch.')}</p>
          <p>{t('请保留状态文件，由启动器管理员检查进程和数据库。不要删除锁或重新初始化。','Preserve the state files. Ask the operator to inspect the process and database. Do not remove locks or reset.')}</p></section>}
        {!busy && !uncertain && phase==='running' && view?.child && <section>
          <p>{saved?.username} · {saved?.world} · {modes[current.mode]}</p>
          <RunningPlayer child={view.child} mode={current.mode} inventoryOnly={inventoryOnly} show={show} setShow={setShow} />
        </section>}
        {canEdit && view && <section>
          <p>{saved?t('设置已锁定。预览不会登录；重新连接需单独确认。','Settings are locked. Preview stays offline. Reconnecting requires confirmation.'):
            t('Java 26.1 候选版 · 离线身份 · 生存主世界。预览只检查本地安装，不会加入游戏。','Java 26.1 candidate · offline identity · survival overworld. Preview checks the local installation without joining.')}</p>
          <div className="fields">
            <div><label>{t('玩家名','Player name')}<input aria-describedby="player-hint" autoComplete="off" disabled={!!saved} value={draft.username} onChange={e=>setDraft({...draft,username:e.target.value})}/></label>
              <small id="player-hint">{t('独立角色，3–16 位英文字母、数字或下划线','Separate player · 3–16 letters, digits or _')}</small></div>
            <div><label>{t('世界标签','World label')}<input aria-describedby="world-hint" autoComplete="off" disabled={!!saved} value={draft.world} onChange={e=>setDraft({...draft,world:e.target.value})}/></label>
              <small id="world-hint">{t('1–64 位英文字母、数字、_ . -，不是身份验证','1–64 letters, digits, _ . - · not proof of identity')}</small></div>
            <div><label>{t('本地端口','Local port')}<input aria-describedby="port-hint" type="number" readOnly={inventoryOnly} disabled={!!saved} value={draft.port || ''} onChange={e=>setDraft({...draft,port:e.target.valueAsNumber})}/></label>
              <small id="port-hint">{t('仅允许','Only')} 127.0.0.1:{view.port}</small></div>
            {!inventoryOnly && <label>{t('模式','Mode')}<select disabled={!!saved} value={draft.mode} onChange={e=>{optIn.current=false;setDraft({...withoutLandmark(draft),mode:e.target.value as Selection['mode'],approach:false});}}>
              {Object.entries(modes).filter(([k])=>k!=='fixed'||!view.modelAvailable).map(([k,name])=><option key={k} disabled={!view.modelAvailable&&k!=='inventory'&&k!=='fixed'} value={k}>{name}</option>)}
            </select></label>}
          </div>
          {!inventoryOnly && !view.modelAvailable && <p>{t('默认仅查看背包。固定目标须手动选择。','Inventory only by default. Select the fixed goal explicitly.')}</p>}
          {!inventoryOnly && draft.mode==='inventory' && <>
            <label className="choice"><input type="checkbox" autoComplete="off" aria-describedby="landmark-note" checked={!!draft.landmark}
              onChange={e=>{optIn.current=e.target.checked;setDraft(e.target.checked ? {...draft,landmark:true} : withoutLandmark(draft));}}/>{t('仅本轮开启记点和查距','Enable landmark and distance for this launch only')}</label>
            <p id="landmark-note">{landmarkNote}</p>
          </>}
          {!inventoryOnly && (draft.mode==='commission'||draft.mode==='fixed') && <label className="choice"><input type="checkbox" disabled={!!saved} checked={draft.approach} onChange={e=>setDraft({...draft,approach:e.target.checked})}/>{t('允许走近一步','Allow a one-step approach')}</label>}
          <p>{modeNote}</p>
          <button className="primary" disabled={!valid(draft,view)} onClick={()=>void run('preview')}>{t('预览','Preview')}</button>
        </section>}
        {!busy && !uncertain && preview && <section>
          <p>{t('本地检查通过，尚未登录。','Local check passed. Not connected yet.')} {t(`预览还剩 ${seconds} 秒。`,`Preview expires in ${seconds}s.`)}</p>
          <dl>{[[t('离线玩家','Offline player'),current.username],[t('世界标签','World label'),current.world],[t('连接','Connection'),`Java 26.1 · 127.0.0.1:${current.port}`],[t('模式','Mode'),modes[current.mode]]].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
          <p>{modeNote}</p>
          {!inventoryOnly && current.mode==='inventory' && <p>{current.landmark ? t('本轮已选择记点和查距。','Landmark and distance enabled for this launch. ') + landmarkNote : t('本轮未开启记点和查距。','Landmark and distance off for this launch.')}</p>}
          {(current.mode==='commission'||current.mode==='fixed') && <p>{current.approach?t('批准后最多走近一步并尝试原路返回，可能无法返回。','After approval, up to one step out and an attempted return. Return may fail.'):t('仅原地采集。','Dig in place only.')}</p>}
          <p>{saved?t('重新连接会再次登录，不是只读查询。新页面重新配对后才能查看记录。','Reconnect logs in again. It is not a history lookup. Pair again on the player page to view available records.'):
            t('开始会保存并锁定上述设置，尝试加入生存主世界。此操作不授权外发或游戏动作。','Start saves and locks these settings and attempts to join the survival overworld. It does not authorize disclosure or game actions.')}</p>
          <div className="actions"><button onClick={()=>void run('cancel')}>{t('取消','Cancel')}</button>
            <button className="primary" onClick={()=>void run('start')}>{saved?t('重新连接','Reconnect'):t('开始','Start')}</button></div>
        </section>}
        {!busy && (uncertain || phase==='running' || phase==='starting' || phase==='stopping') && <button onClick={()=>void run('status')}>{t('查询状态','Check status')}</button>}
      </>}
    </main>
  </>;
}
createRoot(document.getElementById('root')!).render(<Setup/>);
