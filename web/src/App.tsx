import { displayCount, executionsMetricCount, sessionPresentation, toneForStatus } from './presentation';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoalPanel } from './onboarding/GoalPanel';
import { GameChat } from './GameChat';
import { WorkspaceHint } from './WorkspaceHint';
import { fixtureScope, miningCall, miningResult, miningRun, rememberCall } from './fixtureMining';
import { afterGoalWrite, bindDraft, goalSaveRevision, type GoalDraft } from './goal-save';
import { InventoryView, useInventory } from './InventoryView';
import { PlayerInventory, inventoryOnlyConfig, SetupStopNotice } from './PlayerInventory';
import { useLandmark } from './PlayerLandmark';
import { PlayerReadonly, useQuestion } from './PlayerReadonly';
import { fixedConflict, FixedRecoveryNotice, PlayerCommission, updateStatusLabel, useCommission } from './PlayerCommission';
import { connection, turnResponse } from './onboarding/connection';
import { Icon, initialChinese, translate, dimensionLabel, skillLabel } from './onboarding/ui';
import { SectionRail } from './components/SectionRail';
import {
  api, ApiError, hasFixedGrant, hasPairToken, inventoryProfile, inventoryResynced, inventoryScope, isAuthError, pair, playerModel, subscribeEvents,
  type Capabilities, type Config, type Effect, type EventRecord, type Execution, type Goal, type Place,
  type Provider, type Snapshot, type Status, type StreamState,
} from './api';

function WorldCanvas({ cells }: { cells: Record<string, string> }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#f8fbff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const entries = Object.entries(cells);
    if (entries.length === 0) { ctx.fillStyle = '#5e7187'; ctx.font = '12px Inter, system-ui'; ctx.fillText('No local cells observed (unknown)', 12, 24); return; }
    const size = Math.max(6, Math.floor(Math.min(canvas.width, canvas.height) / 24));
    entries.slice(0, 24 * 24).forEach(([key, value]) => {
      const [x, y] = key.split(',').map(Number) as [number, number];
      ctx.fillStyle = value === 'blocked' ? '#0b2142' : value === 'free' ? '#2bbd79' : '#f1b743';
      ctx.fillRect((x % 24) * size, (y % 24) * size, size - 1, size - 1);
    });
  });
  return <canvas ref={ref} width={288} height={288} aria-label="Top-down local world view" role="img" />;
}

const value = (input: unknown) => (input === undefined || input === null || input === '' ? '—' : String(input));
const time = (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleTimeString() : '—');
const jsonSnippet = (input: unknown, length = 160) => {
  if (input === undefined || input === null) return '—';
  try { return JSON.stringify(input).slice(0, length); } catch { return String(input).slice(0, length); }
};

function Dot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'idle' }) { return <span className={`dot ${tone}`} aria-hidden="true" />; }

const Tag = ({ status }: { status?: string }) => <span className={`tag ${toneForStatus(status)}`}>{value(status)}</span>;

function Metric({ label, count, hint }: { label: string; count: number | undefined; hint: string }) {
  return (
    <div className="panel metric">
      <span className="metric-value">{count === undefined ? '—' : count}</span>
      <span className="metric-label">{label}</span>
      <span className="metric-hint">{hint}</span>
    </div>
  );
}

function ObservationPanel({ status, inventoryTotal }: { status?: Status; inventoryTotal?: number }) {
  const observation = status?.observation;
  const body = status?.body;
  const fields = Object.entries(observation?.fields ?? {});
  return (
    <section className="panel">
      <h2>Observation evidence</h2>
      {!observation ? <p className="empty">No observation. Values are unknown, not zero.</p> : (
        <>
          <div className="kv">
            <div className="kv-row"><span className="kv-key">Source</span><span className="kv-value">{value(observation.source)}</span></div>
            <div className="kv-row"><span className="kv-key">Freshness</span><span className="kv-value"><Tag status={observation.freshness} /></span></div>
            <div className="kv-row"><span className="kv-key">Body contract</span><span className="kv-value">{body ? <Tag status={body.threeDimensional ? 'current' : 'stale'} /> : '—'} {value(body?.mode)}</span></div>
            {body?.threeDimensional ? (
              <>
                <div className="kv-row"><span className="kv-key">World pose x / y / z</span><span className="kv-value">{value(body.x)}, {value(body.y)}, {value(body.z)}</span></div>
                <div className="kv-row"><span className="kv-key">Yaw / pitch</span><span className="kv-value">{value(body.yaw)} / {value(body.pitch)}</span></div>
                <div className="kv-row"><span className="kv-key">Dimension</span><span className="kv-value">{value(body.dimension)}</span></div>
              </>
            ) : (
              <div className="kv-row"><span className="kv-key">Legacy planar position</span><span className="kv-value">{status?.position ? `${value(status.position.x)}, ${value(status.position.y)} (2D, no z)` : '—'}</span></div>
            )}
            <div className="kv-row"><span className="kv-key">Gap</span><span className="kv-value">{observation.gap === undefined ? '—' : observation.gap ? 'gap reported' : 'none'}</span></div>
            <div className="kv-row"><span className="kv-key">Revision</span><span className="kv-value">{value(body?.revision ?? observation.revision)}</span></div>
            <div className="kv-row"><span className="kv-key">Unknown cells</span><span className="kv-value">{value(observation.unknownCells)}</span></div>
            <div className="kv-row"><span className="kv-key">UI / inventory</span><span className="kv-value">{value(status?.ui)} / {value(inventoryTotal)}</span></div>
          </div>
          {observation.error && <p className="notice">Observation could not be read.</p>}
          {observation.reason && <p className="notice">Some observation fields are unavailable. Check Diagnostics for status.</p>}
          <details className="evidence-details"><summary>Field evidence · {fields.length} fields</summary><div className="table-wrap">
            <table>
              <thead><tr><th>Field</th><th>Source</th><th>Freshness</th><th>Available</th></tr></thead>
              <tbody>
                {fields.length === 0 ? <tr><td colSpan={4} className="muted">Field evidence not reported (unknown).</td></tr> : fields.map(([name, field]) => (
                  <tr key={name}>
                    <td>{name}</td><td>{value(field.source)}</td><td><Tag status={field.freshness} /></td>
                    <td>{field.available === undefined ? '—' : field.available ? 'yes' : 'no'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div></details>
        </>
      )}
    </section>
  );
}

const deniedRead = (cause: unknown) => isAuthError(cause) || (cause instanceof ApiError && cause.status === 403);

export default function App() {
  const [zh, setZh] = useState(initialChinese);
  const tr = (cn: string, en: string) => zh ? cn : en;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = zh ? 'zh-CN' : 'en';
    try { localStorage.setItem('mc-agent.locale', document.documentElement.lang); } catch { /* Session-only preference. */ }
  }, [zh]);
  const [status, setStatus] = useState<Status>();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [executions, setExecutions] = useState<Execution[]>([]);
  const [effects, setEffects] = useState<Effect[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [provider, setProvider] = useState<Provider>();
  const [config, setConfig] = useState<Config>();
  // The inventory server marks the entry document before pairing. A later
  // config withdrawal must never switch this tab to a general command surface.
  const inventoryOnly = useRef(typeof document !== 'undefined' && document.getElementById('root')?.hasAttribute('data-player-inventory'));
  const firstBagOnly = useRef(false);
  const managed = useRef(typeof document !== 'undefined' && document.documentElement.dataset.setupManaged === 'true');
  // Once a fixed config has been observed, withdrawal or a malformed refresh
  // must not turn this tab into a model question or ordinary command surface.
  const fixedOnly = useRef(false);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [stream, setStream] = useState<StreamState>('connecting');
  const [gap, setGap] = useState<string>();
  const [readError, setReadError] = useState<string>();
  const [commandError, setCommandError] = useState<string>();
  const [httpReadReady, setHttpReadReady] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const [pauseUnconfirmed, setPauseUnconfirmed] = useState(false);
  const pauseAttempt = useRef(0);
  const [busy, setBusy] = useState(false);
  const [turnPending, setTurnPending] = useState(false);
  const [chosenModel, chooseModel] = useState('');
  const [chosenBody, chooseBody] = useState('');
  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState<{ goal: string; message: string }>();
  const [history, setHistory] = useState<Array<{ goal: string; message: string }>>([]);
  const turnGeneration = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const refreshGeneration = useRef(0);
  const [loaded, setLoaded] = useState({ goals: false, executions: false, effects: false, places: false });
  const [confirmStop, setConfirmStop] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview'|'conversation'|'tasks'|'world'|'settings'>('overview');
  const [conversation, setConversation] = useState<Array<{ role: string; text: string; state?: string; mining?: string; scope?: string }>>([]);
  const miningIds = useRef(new Map<string, boolean>());
  const [lastUpdated, setLastUpdated] = useState<string>();
  const [goalDraft, setGoalDraft] = useState<GoalDraft>({ id: 'goal-main' });
  const goalId = goalDraft.id;
  const [goalText, setGoalText] = useState('');
  const [message, setMessage] = useState('');
  const [selectedExecution, selectExecution] = useState('');
  const [inspectingDig, setInspectingDig] = useState(false);
  const setSelectedExecution = (id: string) => { setInspectingDig(false); selectExecution(id); };
  const [needsSession, setPairingRequired] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [pairState, setPairState] = useState<'idle'|'pending'|'incorrect'|'uncertain'>('idle');
  const pairLocked = useRef(false);
  // A cookie may arrive before the one-time pairing response body. Polling
  // success alone must not dismiss a pending or unconfirmed attempt here.
  const pairingRequired = needsSession || pairState === 'pending' || pairState === 'uncertain';
  const [streamEpoch, setStreamEpoch] = useState(0);
  const cursor = useRef('0');
  const candidate = capabilities?.profile === inventoryProfile || status?.context?.serverProfileId === inventoryProfile;
  // The diagnostic gap is historical. A retention resync may be the stream's
  // last snapshot, so inventory has its own gate cleared by a *later* HTTP read.
  const inventoryResync = useRef<{ scope?: string }>();
  const [inventoryBlocked, setInventoryBlocked] = useState(false);
  const inventoryConnected = stream === 'open' && !inventoryBlocked && httpReadReady && !readError && !pairingRequired;
  const conflict = fixedConflict(fixedOnly.current, config) || (fixedOnly.current && !!inventoryOnly.current);
  const inventoryMode = !fixedOnly.current && (inventoryOnly.current || config?.playerInventory !== undefined);
  const firstBag = inventoryMode && firstBagOnly.current;
  const allowed = !conflict && (!inventoryMode || (inventoryOnlyConfig(config, capabilities, provider, status)
    && (!firstBag || (config?.firstBag === true && config.setupManaged === true && config.playerLandmark === undefined))));
  const inventory = useInventory((inventoryMode || activeTab === 'overview') && candidate && !pairingRequired && allowed, inventoryConnected,
    capabilities?.profile === inventoryProfile ? status : undefined, inventoryMode && allowed,
    inventoryMode && allowed && managed.current && config?.setupManaged === true, firstBag);
  const { invalidate: clearInventory, check: checkInventory } = inventory;
  const landmark = useLandmark(inventoryMode && allowed && inventoryConnected && inventory.view?.state !== 'denied'
    && config?.setupManaged === true && config.playerLandmark === true, status);
  const { clear: clearLandmark, check: checkLandmark } = landmark;
  const commissionMode = !inventoryMode && (fixedOnly.current || config?.playerCommission !== undefined);
  const questionMode = !inventoryMode && !commissionMode && config?.playerReadonly !== undefined;
  const dedicated = inventoryMode || commissionMode || questionMode;
  const commission = useCommission(activeTab === 'overview' && commissionMode, inventoryConnected && !busy,
    inventory.view?.state === 'denied' || pairingRequired || conflict, status, capabilities, provider, config);
  const historyOnly = commissionMode && (commission.historyOnly || conflict);
  const { check: checkCommission, revoke: revokeCommission, deny: denyCommission } = commission;
  const question = useQuestion(activeTab === 'overview' && questionMode, inventoryConnected && !busy,
    status, capabilities, provider, config, inventory.view?.state === 'denied');
  const { check: checkQuestion, revoke: revokeQuestion, reject: rejectQuestion } = question;
  const chatGeneration = useRef(0);
  const [chatEpoch, setChatEpoch] = useState(0);
  const [deliveryUnknown, setDeliveryUnknown] = useState(false);
  const retireChat = useCallback(() => { setChatEpoch(++chatGeneration.current); }, []);
  // A temporary stream outage is not an identity change. Retire local text only
  // on an explicit denial, runtime restart, or a different account/server/world.
  const privateEpoch = useRef(0);
  const principal = useRef<string>();
  const retirePrivate = useCallback(() => {
    privateEpoch.current++; turnGeneration.current++;
    setDraft(''); setMessage(''); setGoalDraft({ id:'goal-main' }); setGoalText('');
    setHistory([]); setReply(undefined); setConversation([]); miningIds.current.clear();
    chooseModel(''); chooseBody(''); retireChat();
  }, [retireChat]);
  const checkPrincipal = useCallback((context: Status['context'], restarted = false) => {
    const next = JSON.stringify([context?.serverProfileId, context?.accountId, context?.worldGenerationId]);
    if (restarted || (principal.current !== undefined && principal.current !== next)) retirePrivate();
    principal.current = next;
  }, [retirePrivate]);
  useEffect(() => {
    const hide = () => { if (document.hidden) retireChat(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', retireChat);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', retireChat); };
  }, [retireChat]);
  const interrupt = useCallback(() => { retireChat(); revokeCommission(); revokeQuestion(); clearInventory(); clearLandmark(); }, [clearInventory, revokeQuestion, revokeCommission, clearLandmark, retireChat]);
  useEffect(() => { if (question.denied || commission.rejected) clearInventory('denied'); }, [question.denied, commission.rejected, clearInventory]);
  const worldCells = (status?.context as { cells?: Record<string, string> } | undefined)?.cells ?? {};

  const applySnapshot = useCallback((snapshot: Snapshot) => {
    const { capabilities: nextCapabilities, goals: nextGoals, executions: nextExecutions, effects: nextEffects, places: nextPlaces, provider: nextProvider, cursor: nextCursor, executionsTotal, ...rest } = snapshot;
    setStatus({ ...rest, executions: executionsTotal });
    if (nextCapabilities) setCapabilities(nextCapabilities);
    if (nextGoals) setGoals(nextGoals);
    if (nextExecutions) setExecutions(nextExecutions);
    if (nextEffects) setEffects(nextEffects);
    if (nextPlaces) setPlaces(nextPlaces);
    if (nextProvider) setProvider(nextProvider);
    setLoaded(previous => ({ goals: previous.goals || nextGoals !== undefined, executions: previous.executions || nextExecutions !== undefined, effects: previous.effects || nextEffects !== undefined, places: previous.places || nextPlaces !== undefined }));
    setLastUpdated(new Date().toLocaleTimeString());
  }, []);

  const refresh = useCallback(async () => {
    if (refreshingRef.current) return;
    const generation = refreshGeneration.current;
    const epoch = privateEpoch.current;
    const resync = inventoryResync.current;
    // Cancel only this batch of background reads, including stalled response bodies.
    // A failed sibling must not leave requests accumulating at each polling interval.
    const batch = new AbortController();
    const { signal } = batch;
    const deadline = setTimeout(() => batch.abort(), 4000);
    refreshingRef.current = true; setRefreshing(true);
    try {
      // Dedicated inventory never renders the console history. Do not make a
      // player's first read depend on it, or treat skipped data as empty.
      const [nextStatus, history, nextCapabilities, nextProvider, nextConfig] = await Promise.all([
        api.status(signal),
        inventoryOnly.current ? undefined : Promise.all([api.goals(signal), api.executions(signal), api.effects(undefined, 100, undefined, signal), api.places(signal)]),
        api.capabilities(signal), api.provider(signal), api.config(signal),
      ]);
      signal.throwIfAborted();
      if (epoch !== privateEpoch.current || generation !== refreshGeneration.current) return 'superseded' as const;
      if (nextConfig?.playerInventory !== undefined) inventoryOnly.current = true;
      if (nextConfig && Object.hasOwn(nextConfig,'firstBag')) { firstBagOnly.current = true; inventoryOnly.current = true; }
      if (nextConfig?.setupManaged === true) managed.current = true;
      if (nextConfig?.playerCommission && Object.hasOwn(nextConfig.playerCommission, 'fixed')) fixedOnly.current = true;
      checkPrincipal(nextStatus.context);
      checkInventory(nextStatus, nextCapabilities.profile);
      checkLandmark(nextStatus);
      checkQuestion(nextStatus, nextCapabilities, nextProvider, nextConfig);
      checkCommission(nextStatus, nextCapabilities, nextProvider, nextConfig);
      if (resync && resync === inventoryResync.current && inventoryResynced(resync.scope, nextStatus, nextCapabilities.profile)) {
        inventoryResync.current = undefined;
        setInventoryBlocked(false);
      }
      if (history) {
        const [nextGoals, nextExecutions, nextEffectsPage, nextPlaces] = history;
        setLoaded({ goals: true, executions: true, effects: true, places: true });
        setGoals(nextGoals); setExecutions(nextExecutions); setEffects(nextEffectsPage.items); setPlaces(nextPlaces);
      }
      setStatus(nextStatus);
      setCapabilities(nextCapabilities); setProvider(nextProvider); setConfig(nextConfig);
      setReadError(undefined); setPairingRequired(false); setHttpReadReady(true); setLastUpdated(new Date().toLocaleTimeString());
    } catch (cause) {
      if (epoch !== privateEpoch.current) return;
      const denied = deniedRead(cause);
      if (!denied && generation !== refreshGeneration.current) return;
      interrupt();
      setHttpReadReady(false);
      if (denied) { retirePrivate(); setPairingRequired(true); setReadError('This browser could not read the current status.'); }
      else setReadError('The latest data could not be read. Previously loaded values may be out of date.');
    } finally {
      clearTimeout(deadline); batch.abort();
      refreshingRef.current = false; setRefreshing(false);
    }
  }, [checkInventory, checkQuestion, checkCommission, checkLandmark, interrupt, checkPrincipal, retirePrivate]);

  useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 2500); return () => clearInterval(timer); }, [refresh]);

  useEffect(() => {
    const stop = subscribeEvents({
      onCursor: next => { cursor.current = next; },
      onEvent: event => {
        if (/^(control\.(pause|stop|quit)|runtime\.(pausing|stopping|shutdown-requested|recovery_failed))$/.test(event.kind)) interrupt();
        setEvents(previous => [event, ...previous].slice(0, 80));
        // Control/runtime events are followed by a state read; the UI never derives transitions.
        if (event.kind.startsWith('control.') || event.kind.startsWith('runtime.')) void refresh();
      },
      onState: state => { if (state !== 'open') interrupt(); setStream(state); },
      onSnapshot: (snapshot, restarted) => {
        if (snapshot.gap || inventoryResync.current) {
          inventoryResync.current = { scope: inventoryScope(snapshot.context) };
          setInventoryBlocked(true);
        }
        if (restarted || snapshot.gap) interrupt();
        else {
          const next = { ...snapshot, executions: snapshot.executionsTotal };
          checkInventory(next, snapshot.capabilities?.profile ?? snapshot.context?.serverProfileId);
          checkLandmark(next);
          checkQuestion(next, snapshot.capabilities, snapshot.provider);
          checkCommission(next, snapshot.capabilities, snapshot.provider);
        }
        // An accepted snapshot supersedes reads already in flight, including from a retired boot.
        refreshGeneration.current++;
        checkPrincipal(snapshot.context, restarted);
        if (restarted) { setEvents([]); setHttpReadReady(false); }
        applySnapshot(snapshot); setStream('open');
        // Snapshot read evidence does not grant HTTP write readiness or clear a pairing requirement.
        if (snapshot.state !== 'closed' && !snapshot.closed) setReadError(undefined);
        setGap(previous => snapshot.gap ? previous ?? 'snapshot resync after gap' : undefined);
      },
      onGap: next => {
        inventoryResync.current = {};
        setInventoryBlocked(true);
        interrupt();
        setGap(next.reason ?? 'event gap');
      },
    }, cursor.current);
    return stop;
  }, [applySnapshot, refresh, streamEpoch, interrupt, checkInventory, checkQuestion, checkCommission, checkLandmark, checkPrincipal]);

  const submitPair = async () => {
    if (pairLocked.current || !pairCode.trim()) return;
    // React may not have committed the disabled control when the next submit arrives.
    pairLocked.current = true;
    setPairState('pending'); setPairCode('');
    try {
      await pair(pairCode.trim());
      retirePrivate();
      if (hasFixedGrant()) fixedOnly.current = true;
      question.pairedAgain();
      commission.pairedAgain();
      setPairingRequired(false); setPairCode(''); setStreamEpoch(previous => previous + 1);
      // A first stream snapshot may retire the entire successful HTTP batch.
      // Only the dedicated inventory page can catch up once here. Never replay
      // pairing, a failed batch, an inventory query or an action.
      if (await refresh() === 'superseded' && inventoryOnly.current && !document.hidden) await refresh();
      setPairState('idle'); pairLocked.current = false;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401 && cause.code === 'pairing-code-invalid'
        && JSON.stringify(cause.body) === '{"error":{"code":"pairing-code-invalid"}}') {
        setPairState('incorrect'); pairLocked.current = false;
      } else setPairState('uncertain');
    }
  };

  const localScope = fixtureScope(status);
  const chatUnknown = tr('游戏聊天发送结果未确认，请勿重发。请先核对任务和效果。', 'Game chat delivery is unconfirmed. Do not resend. Check Tasks and Effects first.');
  const chatScope = JSON.stringify([status?.context, status?.paused, status?.gameInput?.allowed, status?.session?.clientState, pairingRequired, status?.closed, status?.stopping]);
  const currentChatScope = useRef(chatScope);
  React.useLayoutEffect(() => {
    if (currentChatScope.current !== chatScope) retireChat();
    currentChatScope.current = chatScope;
  }, [chatScope, retireChat]);
  const run = useCallback(async (command: string, payload: Record<string, unknown>, expectedRevision?: number) => {
    if (inventoryOnly.current || (managed.current && (command === 'stop' || command === 'quit'))) return;
    if (fixedOnly.current && (!commissionMode || !hasFixedGrant() || !['pause','resume'].includes(command))) return;
    if (commissionMode && (historyOnly || !hasPairToken() || !['pause', 'resume', 'stop'].includes(command))) return;
    if (command === 'pause' || command === 'stop') {
      revokeQuestion();
      revokeCommission();
      clearInventory('unknown');
      turnGeneration.current++;
      setReply(previous => previous && { ...previous, message: 'Interruption requested. Check runtime status and Tasks before continuing.' });
    }
    if (command === 'chat' && (chatGeneration.current !== chatEpoch || document.hidden || currentChatScope.current !== chatScope)) return;
    const pauseId = command === 'pause' ? ++pauseAttempt.current : undefined;
    const epoch = privateEpoch.current;
    if (pauseId) setPauseUnconfirmed(true);
    setBusy(true); setFeedback(undefined); setCommandError(undefined);
    try {
      const result = await api.command(command, payload, expectedRevision, fixedOnly.current);
      if (epoch !== privateEpoch.current) return;
      const denied = result.status === 401 || result.status === 403;
      if (denied) retirePrivate();
      if (command === 'goal.set' || command === 'goal.revise') {
        // A late receipt must not unlock a different draft, even after A → B → A.
        setGoalDraft(current => current === goalDraft ? afterGoalWrite(current, command, result) : current);
      }
      if (pauseId && pauseAttempt.current === pauseId && result.status === 200) {
        const receipt = result.body as { command?: string; state?: string; result?: { paused?: boolean; settled?: boolean; releaseUncertain?: boolean } };
        if (receipt.command === 'pause' && receipt.state === 'terminal' && receipt.result?.paused === true
          && receipt.result.settled === true && receipt.result.releaseUncertain === false) setPauseUnconfirmed(false);
      }
      if (result.status === 401 || result.status === 403) { denyCommission(); rejectQuestion(); clearInventory('denied'); }
      if (command === 'chat') {
        // Never copy public text into the private transcript, even on late replies.
        if (chatGeneration.current !== chatEpoch || currentChatScope.current !== chatScope || document.hidden
          || result.status !== 200 || result.body?.command !== 'chat' || result.body.requestId !== result.requestId
          || result.body.state !== 'terminal') setDeliveryUnknown(true);
        else setFeedback('chat: terminal');
        if (result.status === 401 || result.status === 403) { retireChat(); setPairingRequired(true); setHttpReadReady(false); }
        else await refresh();
        return;
      }
      const state = String((result.body as { state?: string }).state ?? (result.status >= 400 ? 'rejected' : 'unknown'));
      if (command === 'message' && !denied) {
        const mining = localScope && command === 'message' && payload.text === 'gather stone' ? miningCall(result) : undefined;
        const unique = mining && rememberCall(miningIds.current, mining);
        setConversation(previous => [...previous.slice(-40).map(row => mining && !unique && row.mining === mining
          ? { ...row, mining: undefined } : row), { role: 'you', text: String(payload.text ?? ''), state, mining: unique ? mining : undefined, scope: unique ? localScope : undefined }]);
      }
      if (result.status === 401) { setPairingRequired(true); setHttpReadReady(false); setCommandError('Pairing session required or expired.'); }
      else if (result.status >= 400) setCommandError('This action could not be completed. Check the current state and try again.');
      else setFeedback(`${command}: ${state}`);
      if (result.status !== 401) await refresh();
    } catch (cause) {
      if (epoch !== privateEpoch.current) return;
      if (isAuthError(cause)) retirePrivate();
      clearInventory();
      if (command === 'chat') {
        setDeliveryUnknown(true);
        if (isAuthError(cause)) { retireChat(); setPairingRequired(true); setHttpReadReady(false); }
      } else if (isAuthError(cause)) { setPairingRequired(true); setHttpReadReady(false); setCommandError('Pairing session required or expired.'); }
      else setCommandError('The action could not be completed. Check your connection and try again.');
    } finally { setBusy(false); }
  }, [refresh, clearInventory, revokeQuestion, rejectQuestion, commissionMode, historyOnly, revokeCommission, denyCommission, localScope, goalDraft, chatEpoch, chatScope, retireChat, retirePrivate]);

  const activeGoal = useMemo(() => goals.find(goal => goal.status === 'active' || goal.status === 'paused') ?? goals[0], [goals]);
  const sessionState = status?.session?.state;
  const clientState = status?.session?.clientState;
  const sessionRecoverable = sessionState === 'recoverable-failure' || sessionState === 'suspended' || clientState === 'disconnected';
  const { headline, tone } = sessionPresentation({ available: status !== undefined, pairingRequired, readFailed: Boolean(readError), closed: status?.closed, stopping: status?.stopping, paused: status?.paused, sessionState, clientState, state: status?.state });
  const pendingEffects = effects.filter(effect => !['confirmed', 'partial'].includes(effect.status)).length;
  const selected = executions.find(execution => execution.execution_id === selectedExecution);
  const visibleEffects = selectedExecution ? effects.filter(effect => effect.execution_id === selectedExecution) : effects;
  const terminalStatuses = ['succeeded', 'failed', 'canceled'];

  const blocked = pairingRequired ? 'Pair this browser first' : !status || readError ? 'Current status is unavailable' : status.closed || status.state === 'closed' ? 'Runtime is closed' : status.stopping ? 'Runtime is stopping' : !httpReadReady ? 'Waiting for HTTP status' : undefined;
  const target = connection(status, capabilities, provider, blocked);
  const ready = Boolean(target.key && chosenModel === target.model && chosenBody === target.body);
  useEffect(() => {
    if (chosenModel !== target.model) chooseModel('');
    if (chosenBody !== target.body) chooseBody('');
  }, [target.model, target.body, chosenModel, chosenBody]);
  useEffect(() => {
    turnGeneration.current++;
    setReply(previous => previous && { ...previous, message: 'Connection or availability changed. Check Tasks for the prior turn.' });
  }, [target.key]);

  const submitTurn = async (input: string) => {
    const text = input.trim();
    if (dedicated || !text || !ready || busy || turnPending) return;
    const generation = ++turnGeneration.current;
    const epoch = privateEpoch.current;
    const current = () => generation === turnGeneration.current;
    const report = (message: string) => { if (current()) setReply({ goal: text, message }); };
    if (reply) setHistory(previous => [...previous.slice(-19), reply]);
    setTurnPending(true); setCommandError(undefined); setFeedback(undefined);
    report('Checking the selected connection…');
    try {
      const next = await Promise.all([api.status(), api.capabilities(), api.provider()]);
      if (epoch !== privateEpoch.current) return;
      checkPrincipal(next[0].context);
      checkInventory(next[0], next[1].profile);
      if (!current()) return;
      if (connection(...next).key !== target.key) {
        chooseModel(''); chooseBody('');
        setReply(undefined);
        setCommandError('The connection changed. Select the current model and connection again. No goal was sent.');
        return;
      }
      report('Waiting for the agent…');
      if (activeTab === 'overview') setDraft(previous => previous === input ? '' : previous);
      const result = await api.command('message', { text });
      if (epoch !== privateEpoch.current) return;
      if (result.status === 401 || result.status === 403) { retirePrivate(); clearInventory('denied'); }
      if (result.status === 401) { setPairingRequired(true); setHttpReadReady(false); return; }
      if (!current()) return;
      const message = turnResponse(result);
      report(message);
      setConversation(previous => [...previous.slice(-38), { role: 'you', text }, { role: 'agent · game outcome not verified', text: message }]);
    } catch (error) {
      if (epoch !== privateEpoch.current) return;
      clearInventory();
      if (deniedRead(error)) { retirePrivate(); setPairingRequired(true); setHttpReadReady(false); }
      else setCommandError('Connection unavailable. Check Tasks before retrying.');
      report('Outcome unknown.');
    } finally { setTurnPending(false); void refresh(); }
  };
  const candidateBlock = target.live && !ready ? target.modelReason ?? target.bodyReason ?? 'Select the model and connection in Overview' : undefined;
  const pairingPanel = pairingRequired && (
    <section className="panel primary pairing" role="dialog" aria-modal="false" aria-labelledby="pair-title">
      <Icon name="cube" />
      <h2 id="pair-title">{tr('配对此浏览器', 'Pair this browser')}</h2>
      <p className="hero-explain">{inventoryMode || managed.current ? tr('请在玩家设置页点击“显示配对码”，然后在此输入玩家配对码。', 'Select Show pairing code on the setup page and enter the player code here.')
        : tr('请输入控制服务终端中显示的一次性配对码。', 'Enter the one-time code shown in the running service’s terminal to connect this browser.')}</p>
      <form className="form pairing-form" onSubmit={event => { event.preventDefault(); if (pairCode.trim()) void submitPair(); }}>
        <label>{tr('配对码', 'Pairing code')}<input type="password" autoFocus disabled={pairState==='pending'||pairState==='uncertain'} aria-invalid={pairState==='incorrect'} value={pairCode} onChange={event => setPairCode(event.target.value)} autoComplete="off" /></label>
        <button className="primary" disabled={!pairCode.trim()||pairState==='pending'||pairState==='uncertain'}>{pairState==='pending'?tr('正在配对…','Pairing…'):tr('配对', 'Pair')}</button>
        {pairState==='incorrect' && <p className="error" role="alert">{tr('配对码不正确。请核对后手动输入正确的码。','Incorrect pairing code. Check the code and enter the correct one manually.')}</p>}
        {pairState==='uncertain' && <p className="error" role="alert">{inventoryMode || managed.current ? tr('配对未确认，请勿补发。请回设置页核对会话并停止玩家。','Pairing unconfirmed. Do not resend. Check the session and stop the player on the setup page.')
          : tr('配对未确认，请勿补发。请在原终端核实会话状态。','Pairing unconfirmed. Do not resend. Check the session in the original terminal.')}</p>}
      </form>
    </section>
  );
  if (conflict) return <main><p role="alert">{tr('固定目标配置不一致，已停用。','Fixed goal settings conflict. Commission disabled.')}</p></main>;
  if (inventoryMode) return <PlayerInventory zh={zh} changeLanguage={()=>setZh(!zh)} pairing={pairingPanel}
    landmark={landmark}
    inventory={inventory} status={status} ready={inventoryConnected} conflict={!!config && !allowed}
    refresh={async () => { await refresh(); }} refreshing={refreshing} />;
  const commissionBlock = commissionMode ? tr('单次委托模式', 'One-time commission mode') : undefined;
  const historyBlock = historyOnly ? tr('本页仅可查询委托记录', 'Read-only commission history in this tab') : undefined;
  const writeBlock = questionMode ? tr('只读提问模式', 'Read-only question mode') : commissionBlock ?? (turnPending ? 'Waiting for the current turn' : blocked ?? candidateBlock);
  const gameInput = status?.gameInput;
  const currentGoal = activeGoal && (activeGoal.status === 'active' || activeGoal.status === 'paused') ? activeGoal : undefined;
  const listed = goals.some(goal => goal.goal_id === goalId);
  const createOnly = goalDraft.createOnly ?? !listed;
  const availableRevision = goalSaveRevision(goals, currentGoal, goalId);
  const intentChanged = goalDraft.conflict || (createOnly ? listed : !listed)
    || (goalDraft.createOnly === false && listed && !goals.some(goal => goal.goal_id === goalId && goal.revision === goalDraft.revision));
  const revisionTarget = !intentChanged && availableRevision !== undefined && currentGoal && goalId.trim() && currentGoal.goal_id === goalId ? currentGoal : undefined;
  const revisionMismatch = tr('目标编号须与当前目标完全一致。', 'Goal id must match the current goal exactly.');
  const saveRevision = intentChanged ? undefined : availableRevision;
  const saveConflict = intentChanged
    ? tr('目标记录已变化，不能覆盖。请核对已保存目标，再重新输入编号。', 'The goal record changed. Check saved goals and re-enter the ID before editing.')
    : saveRevision === undefined && !listed
    ? tr('目标列表已满，无法确认该编号是否可用，暂不能保存。', 'The goal list is full. Cannot verify that this ID is available, so saving is disabled.')
    : tr('该编号已被占用，不能覆盖。请使用新编号。', 'This goal ID is in use and cannot be overwritten. Choose a new ID.');
  const actionReasons = {
    goal: busy ? 'A command is in flight' : writeBlock ?? (!goalId.trim() || !goalText.trim() ? 'Goal id and text are required'
      : saveRevision === undefined ? saveConflict : undefined),
    revise: busy ? 'A command is in flight' : writeBlock ?? (!currentGoal ? 'No active goal to revise'
      : !revisionTarget ? revisionMismatch : !goalText.trim() ? 'Goal id and text are required' : undefined),
    pause: busy ? 'A command is in flight' : historyBlock ?? blocked ?? (status?.paused ? 'Runtime is already paused' : undefined),
    resume: busy ? 'A command is in flight' : historyBlock ?? blocked ?? (!status?.paused && !sessionRecoverable ? 'Runtime is not paused and has no recoverable failure' : undefined),
    recover: busy ? 'A command is in flight' : commissionBlock ?? blocked ?? (!sessionRecoverable ? `No recoverable failure (session: ${value(sessionState)})` : undefined),
    stop: managed.current ? undefined : busy ? 'A command is in flight' : historyBlock ?? blocked,
    save: busy ? 'A command is in flight' : commissionBlock ?? blocked,
    cancel: busy ? 'A command is in flight' : commissionBlock ?? blocked ?? (inspectingDig ? tr('消息链接仅供查看。', 'Read-only link from a message.') : !selected ? 'Select an execution first' : terminalStatuses.includes(selected.status) ? `Selected execution is already ${selected.status}` : undefined),
    message: busy ? 'A command is in flight' : writeBlock ?? (!message.trim() ? 'Message text is required' : undefined),
  };
  const unavailable = Object.entries(actionReasons).filter(([, reason]) => reason).map(([action, reason]) => `${action}: ${reason}`);

  const sections = {
    overview: tr('会话', 'Overview'), conversation: tr('控制', 'Conversation'), tasks: tr('任务', 'Tasks'),
    world: tr('世界', 'World'), settings: tr('设置', 'Settings'),
  };
  const simulated = capabilities?.profile === 'simulated' || capabilities?.profile === 'simulated-3d';
  const loopback = capabilities?.profile === 'loopback-player' && config?.profile === 'loopback-player'
    && status?.context?.serverProfileId === 'loopback-player' && !target.live;
  const recoveryGoal = loopback && status?.soleLoopbackGoal === true && status.goal?.status === 'active'
    && goals.length === 1 && currentGoal?.status === 'active' && currentGoal.goal_id === status.goal.goal_id
    && currentGoal.revision === status.goal.revision ? currentGoal : undefined;
  const displayedGoal = loopback ? recoveryGoal : currentGoal;
  const reviewGoals = tr('请先核对已保存目标，恢复会话后可能继续执行活动目标。', 'Check saved goals first. An active goal may continue after recovery. ');
  const bodyStatus = blocked ? translate(blocked, zh) : loopback ? [tr('离线模拟', 'Offline simulation'),
    status?.paused && tr('已暂停', 'Paused'), clientState === 'disconnected' && tr('已断开', 'Disconnected')].filter(Boolean).join(' · ')
    : simulated ? (activeTab === 'overview' ? translate(headline, zh) : tr('离线模拟', 'Offline simulation'))
    : status?.paused ? tr('已暂停', 'Paused') : commissionMode ? tr('独立角色 · 单次授权', 'Independent player · One-time approval') : ready ? tr('允许游戏操作', 'Game actions enabled')
    : target.key ? tr('等待确认', 'Awaiting confirmation') : target.body ? tr('模型未就绪', 'Model not ready')
    : target.live && capabilities?.inputsEnabled === false ? tr('仅观察', 'Read only') : tr('游戏未就绪', 'Game not ready');
  const dimension = !blocked && dimensionLabel(status?.context?.dimension, zh);
  const running = !blocked && !sessionRecoverable && !status?.paused && status?.state === 'running'
    && currentGoal?.status !== 'paused' && (!target.live || target.body)
    ? executions.filter(item => item.status === 'running' && (!currentGoal || currentGoal.goal_id === item.goal_id)) : [];
  const first = running[0];
  const issue = blocked || status?.paused || sessionRecoverable || target.readOnly ? undefined : target.bodyReason;
  const mode = commissionMode ? config?.playerCommission : config?.playerReadonly;
  const fixedMode = commissionMode && fixedOnly.current;
  const updateLabel = fixedMode ? updateStatusLabel(zh) : tr('刷新', 'Refresh');
  const modelNotice = fixedMode ? <div className="panel notice">
    {commission.fixed ? tr('固定目标 · 非模型。不会自动切换模式。','Fixed goal · No model. No automatic fallback.')
      : tr('固定目标配置不一致，已停用。','Fixed goal settings conflict. Commission disabled.')}
  </div> : dedicated && <div className="panel notice">
    {!(commissionMode && config?.playerReadonly !== undefined) && provider?.configured === false && provider.networkEnabled === false && mode?.provider === 'openai'
      && mode.endpointHost === 'laneai.dev' && mode.model === playerModel ? <>
        <strong>{tr('通用模型已关闭', 'General model off')}</strong><br />
        {commissionBlock ?? tr('只读提问 · 每题需单独授权外发', 'Read-only questions · Permission required for each question')}<br />
        {tr('外发至 ', 'Sent externally to ')}laneai.dev · {playerModel}
      </> : commissionMode ? tr('模型配置不一致，已停用委托。', 'Model settings conflict. Commission disabled.') : tr('模型配置不一致，已停用只读提问。', 'Model settings conflict. Read-only questions are disabled.')}
  </div>;
  return (
    <div className="app">
      <a className="skip-link" href="#workspace">{tr('跳到主要内容', 'Skip to workspace')}</a>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark"><Icon name="cube" /></span><span className="brand-name">MC-Agent</span>
        </div>
        <SectionRail label={tr('工作区', 'Sections')} names={sections} current={activeTab} select={setActiveTab} />
        <button className="language" onClick={() => setZh(!zh)}><Icon name="world" />{tr('English', '简体中文')}</button>
      </aside>
      <div className="workspace">
      <header className="app-bar">
        <div className="toolbar-title"><h1>{activeTab === 'overview' ? dimension || tr('当前会话', 'Current session') : sections[activeTab]}</h1>
          <span className="hero-status" role="status"><Dot tone={simulated ? tone : ready ? 'ok' : target.live ? 'warn' : 'idle'} />{bodyStatus}</span>
        </div>
        <div className="app-bar-actions">
          {stream === 'open' ? <span className="stream-state">{tr('实时更新', 'live')}</span> : stream === 'error' && !gap && !blocked && <span className="stream-error">{tr('实时更新中断', 'Live updates interrupted')}</span>}
          <button className={fixedMode ? 'text-action' : 'refresh-button'} aria-label={updateLabel} title={updateLabel} aria-busy={refreshing} onClick={() => void refresh()} disabled={busy || refreshing}><Icon name="refresh" />{fixedMode && updateLabel}</button>
          {target.live && (status?.paused ? <button disabled={Boolean(actionReasons.resume) || turnPending} onClick={() => void run('resume', {})}><Icon name="play" />{tr('恢复会话', 'Resume session')}</button> :
            <button className="danger-quiet" disabled={Boolean(actionReasons.pause)} onClick={() => void run('pause', {})}><Icon name="pause" />{tr('暂停并取消执行', 'Pause and cancel active work')}</button>)}
        </div>
      </header>
      <main id="workspace" tabIndex={-1}>
      {fixedMode && <FixedRecoveryNotice zh={zh} />}
      {managed.current && <SetupStopNotice zh={zh} />}
      {gap && <div className="panel notice" role="status">{fixedMode
        ? tr('实时更新有中断。请点击页内“更新状态（不重载）”，不要整页刷新。','Live updates were interrupted. Use Update status (no reload), not the browser reload button.')
        : tr('实时更新有中断，请点击页内刷新按钮确认当前状态。', 'Live updates were interrupted. Use the in-page Refresh button to check the current state.')}</div>}
      {readError && !pairingRequired && <div className="panel error" role="alert">{tr('暂时无法读取状态，已显示的数据可能过期。', `Read failed: ${readError} Unavailable values are shown as —.`)}</div>}
      {commandError && <div className="panel error" role="alert">{tr(commandError.startsWith('The connection changed.') ? '连接已变化，目标未发送。请重新选择模型和游戏连接。' : '请求未完成。请核对连接和任务记录后再试。', `Command failed: ${commandError}`)}</div>}
      {feedback && (activeTab !== 'overview' || !feedback.endsWith(': terminal')) && <div className="panel notice" role="status">{tr('服务已返回回执，结果未确认。', `${feedback}. Check the current state below.`)}</div>}

      {pairingPanel}
      {deliveryUnknown && <div className="panel error" role="alert">{chatUnknown}</div>}

      {activeTab === 'overview' && !pairingRequired && (
        <>
          <div className="overview-grid">
            {candidate && <InventoryView inventory={inventory} zh={zh} />}
            {(simulated || loopback) && <section className="panel hero-panel">
              <h2>{tr('服务状态', 'Runtime status')}</h2>
              <p className="notice" role="status">{tr('离线模拟 · 未连接真实游戏', 'Offline fixture · contract-ready. Real game body unavailable.')}</p>
            </section>}
            {sessionRecoverable && !commissionMode && <p className="notice" role="alert">{loopback
              ? status?.paused ? tr('请在控制页选择“恢复会话”以重连，不会解除暂停。', 'Recover in Conversation reconnects without lifting the pause.')
                : reviewGoals
              : tr('请打开控制页恢复会话，恢复前不能执行操作。', 'Session needs recovery. Open Conversation and use Recover; normal writes stay refused until it succeeds.')}</p>}
            {commissionMode ? <PlayerCommission entry={commission} zh={zh} /> : questionMode ? (
              managed.current && !question.paired ? <p className="notice" role="status">{tr('提问需要有效配对。请返回玩家设置页停止会话，重新启动后用新的玩家配对码配对。', 'Questions require pairing. Stop the session on the setup page, start it again and pair with the new player code.')}</p>
                : <PlayerReadonly entry={question} zh={zh} />
            ) : <GoalPanel zh={zh} history={history} target={target} model={chosenModel} body={chosenBody} chooseModel={chooseModel} chooseBody={chooseBody}
              text={draft} edit={setDraft} ready={ready} busy={busy || turnPending} submit={() => void submitTurn(draft)}
              response={reply} modelName={provider?.model} bodyIssue={issue}
              activeGoal={!blocked ? displayedGoal?.spec?.text ?? displayedGoal?.text : undefined}
              executing={first && { name: skillLabel(first.skill_id, zh), count: running.length }}
              inspectExecution={() => { setSelectedExecution(first?.execution_id ?? ''); setActiveTab('tasks'); }}
              inspect={() => { setSelectedExecution(''); setActiveTab('tasks'); }} />}
          </div>
          <details className="evidence-details"><summary>{tr('会话详情', 'Session details')}</summary>
              <h2>{tr('服务状态', 'Runtime status')} · {translate(headline, zh)}</h2>
              {modelNotice}
              <div className="hero-meta">
                <span>profile {value(capabilities?.profile)}</span>
                {!dedicated && <span>provider {value(provider?.provider)}</span>}
                <span>session {value(sessionState)} ({value(status?.session?.recoveryAttempts)}/{value(status?.session?.recoveryBudget)})</span>
                {clientState && <span>client {clientState}</span>}
                <span>updated {value(lastUpdated)}</span>
              </div>
              <p>{tr('服务报告的技能：', 'Reported skills: ')}{Array.isArray(capabilities?.skills) ? capabilities.skills.join(' · ') || tr('暂无', 'none') : tr('未知', 'unavailable')}</p>
          <ObservationPanel status={status} inventoryTotal={candidate ? inventory.total : inventoryConnected ? status?.inventory : undefined} />
          <div className="grid metrics" style={{ marginTop: 16 }}>
            <Metric label="Active goal revision" count={loopback ? recoveryGoal?.revision : activeGoal?.revision} hint="Current goal version" />
            <Metric label="Executions" count={executionsMetricCount({ status, unavailable: Boolean(readError) })} hint="Recorded skill runs" />
            <Metric label="Non-confirmed effects" count={displayCount(loaded.effects, pendingEffects)} hint="Results awaiting confirmation" />
            <Metric label="Places" count={displayCount(loaded.places, places.length)} hint="Locations in this world" />
          </div>
          </details>
        </>
      )}

      {activeTab === 'conversation' && (
        <div className="grid two">
          <section className="panel">
            <h2>{tr('目标与控制', 'Goal and control')}</h2>
            {loopback && !blocked && clientState === 'disconnected' && <p className="notice" role="alert">
              {tr('离线模拟已断开。', 'Offline simulation disconnected. ')}
              {status?.paused ? tr('“恢复会话”只尝试重连，不会解除暂停。', 'Recover tries to reconnect without lifting the pause. ')
                : recoveryGoal ? <>{tr('恢复会话后可能继续已保存的目标 ', 'Recovery may continue saved goal ')}<bdi>{recoveryGoal.goal_id}</bdi>{tr('，无需重新保存。', '. No need to save it again. ')}</> : reviewGoals}
              {tr('“继续”也会尝试重连，成功后解除暂停。', 'Resume also tries to reconnect and unpauses on success.')}
              {status?.paused && (recoveryGoal ? <>{tr('“继续”可能执行已保存的目标 ', ' Resume may run saved goal ')}<bdi>{recoveryGoal.goal_id}</bdi>{tr('。', '.')}</> : tr('继续前请核对已保存目标。', ' Check saved goals before resuming.'))}
            </p>}
            {loopback && !blocked && status?.paused && clientState === 'ready' && !sessionRecoverable && <p className="notice" role="status">
              {tr('已连接，仍处于暂停状态。', 'Connected and still paused. ')}
              {recoveryGoal ? <>{tr('点击“继续”后可能执行已保存的目标 ', 'Resume may continue saved goal ')}<bdi>{recoveryGoal.goal_id}</bdi>{tr('。', '.')}</> : tr('继续前请核对已保存目标。', 'Check saved goals before resuming.')}
            </p>}
            {loopback && !blocked && pauseUnconfirmed && <p className="notice" role="alert">
              {tr('上次暂停请求：尚未确认在途操作已停止。请先检查任务记录。', 'Last pause request: work in flight was not confirmed stopped. Check Tasks first.')}
            </p>}
            <div className="form">
              <label>{tr('目标编号', 'Goal id')}<input value={goalId} onChange={event => setGoalDraft(bindDraft(goals, event.target.value))} /></label>
              <label>{tr('目标内容', 'Goal text')}<textarea rows={2} value={goalText} onChange={event => {
                if (goalDraft.createOnly === undefined) setGoalDraft(bindDraft(goals, goalId));
                setGoalText(event.target.value);
              }} /></label>
              <div className="actions">
                <button className="primary" disabled={Boolean(actionReasons.goal)} title={actionReasons.goal ? translate(actionReasons.goal, zh) : (zh ? undefined : 'Set goal')} onClick={() => {
                  if (!actionReasons.goal && saveRevision !== undefined) void run('goal.set', {
                    goalId, text: goalText, ...(createOnly ? { createOnly: true } : {}),
                  }, saveRevision);
                }}>{tr('保存目标', 'Set goal')}</button>
                <button disabled={Boolean(actionReasons.revise)} title={actionReasons.revise ? translate(actionReasons.revise, zh) : (zh ? undefined : 'Revise active goal')} onClick={() => {
                  if (!actionReasons.revise && revisionTarget) void run('goal.revise', { goalId, expectedRevision: revisionTarget.revision, change: goalText });
                }}>{tr('修改目标', 'Revise goal')}</button>
              </div>
              {actionReasons.goal === saveConflict ? <p className="muted">{saveConflict}</p>
                : actionReasons.revise === revisionMismatch && <p className="muted">{revisionMismatch}</p>}
              <label>{tr('发送给智能体的消息', 'Message to agent')}<textarea rows={2} value={message} onChange={event => setMessage(event.target.value)} /></label>
              <div className="actions">
                <button disabled={Boolean(actionReasons.message)} title={actionReasons.message ? translate(actionReasons.message, zh) : (zh ? undefined : 'Send message')} onClick={() => target.live ? void submitTurn(message) : void run('message', { text: message })}>{tr('发送消息', 'Send message')}</button>
              </div>
              {!busy && !deliveryUnknown && stream === 'open' && !gap && !writeBlock && !status?.paused && !sessionRecoverable && !confirmStop && !pauseUnconfirmed && status?.context &&
                <GameChat key={`${chatEpoch}:${chatScope}`} zh={zh} send={text => run('chat', { text })} />}
              {loopback && localScope && config?.workspaceHint === true && config.pairing === true && config.cliAccess === 'not-configured'
                && !busy && !writeBlock && !status?.paused && !sessionRecoverable && !confirmStop && !pauseUnconfirmed && stream === 'open' && !gap &&
                <WorkspaceHint key={`${chatEpoch}:${localScope}`} zh={zh} />}
              <div className="actions">
                <button disabled={Boolean(actionReasons.pause)} title={actionReasons.pause ? translate(actionReasons.pause, zh) : (zh ? undefined : 'Pause')} onClick={() => void run('pause', {})}>{tr('暂停', 'Pause')}</button>
                <button disabled={Boolean(actionReasons.resume)} title={actionReasons.resume ? translate(actionReasons.resume, zh) : (zh ? undefined : 'Resume')} onClick={() => void run('resume', {})}>{tr('继续', 'Resume')}</button>
                <button disabled={Boolean(actionReasons.recover)} title={actionReasons.recover ? translate(actionReasons.recover, zh) : (zh ? undefined : 'Recover session')} onClick={() => void run('recover', {})}>{tr('恢复会话', 'Recover')}</button>
                <button disabled={Boolean(actionReasons.save)} title={actionReasons.save ? translate(actionReasons.save, zh) : (zh ? undefined : 'Save checkpoint')} onClick={() => void run('save', {})}>{tr('保存检查点', 'Save checkpoint')}</button>
                {!managed.current && <button className="danger-quiet" disabled={Boolean(actionReasons.stop)} title={actionReasons.stop ? translate(actionReasons.stop, zh) : (zh ? undefined : 'Stop runtime')} onClick={() => setConfirmStop(true)}>{tr('停止', 'Stop')}</button>}
              </div>
              {gameInput && !commissionMode && <>
                <p className="notice" role="status">Game input {gameInput.allowed ? 'armed' : 'disarmed'}{gameInput.reasons.length ? ` · ${gameInput.reasons.join(', ')}` : ''}</p>
                <div className="actions">
                  <button disabled={Boolean(busy || blocked || status?.paused || gameInput.allowed)} onClick={() => void run('arm', {})}>{tr('允许游戏输入', 'Arm game input')}</button>
                  <button disabled={Boolean(busy || blocked || !gameInput.allowed)} onClick={() => void run('disarm', {})}>{tr('停用游戏输入', 'Disarm game input')}</button>
                </div>
              </>}
              {!managed.current && confirmStop && <div className="confirmation" role="group" aria-label={tr('确认停止', 'Confirm stop')}>
                <p>{tr('要停止自主操作吗？已发送到游戏的操作无法撤销。', 'Stop autonomous work? Actions already sent to the game cannot be undone.')}</p>
                <div className="actions"><button className="danger" disabled={Boolean(actionReasons.stop)} onClick={() => { setConfirmStop(false); void run('stop', {}); }}>{tr('确认停止', 'Confirm stop')}</button><button onClick={() => setConfirmStop(false)}>{tr('继续运行', 'Keep working')}</button></div>
              </div>}
              {unavailable.length > 0 && <details><summary>{tr('查看操作限制', 'Disabled actions')}</summary><p className="notice">{unavailable.join(' · ')}</p></details>}
            </div>
          </section>
          <section className="panel">
            <h2>{tr('对话记录', 'Conversation')}</h2>
            <div className="list">
              {conversation.length === 0 ? <div className="empty">{tr('还没有消息。', 'No messages exchanged yet.')}</div> : conversation.map((entry, index) => {
                const linked = loopback && !blocked && localScope && localScope === entry.scope && entry.mining
                  ? miningRun(entry.mining, executions, localScope) : undefined;
                return (
                <div className="row" key={`${index}-${entry.role}`}>
                  <div className="row-main"><span className="row-id">{zh && entry.role === 'you' ? '你' : zh && entry.role.startsWith('agent') ? '智能体 · 结果未经核实' : entry.role}</span><span className="row-meta">{entry.role.startsWith('agent') ? translate(entry.text, zh) : entry.text}</span></div>
                  {linked ? <button onClick={() => { selectExecution(linked.execution_id); setInspectingDig(true); setActiveTab('tasks'); }}>{tr('查看本次采集', 'Inspect this dig')}</button> : <Tag status={entry.state} />}
                </div>
              ); })}
            </div>
            <h2 style={{ marginTop: 16 }}>{tr('已保存目标', 'Goals')}</h2>
            <div className="list">
              {goals.length === 0 ? <div className="empty">{loaded.goals ? tr('尚无已保存目标。', 'No goals stored.') : tr('正在读取目标。', 'Waiting for goal records.')}</div> : goals.map(goal => (
                <div className="row" key={`${goal.goal_id}-${goal.revision}`}>
                  <div className="row-main">
                    <span className="row-id">{goal.goal_id}</span>
                    <span className="row-meta">revision {goal.revision} · {goal.spec?.text ?? goal.text ?? '—'}</span>
                  </div>
                  <Tag status={goal.status} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'tasks' && (
        <div className="grid two">
          <section className="panel">
            <h2>{tr('执行记录', 'Executions')}</h2>
            <div className="actions" style={{ marginBottom: 8 }}>
              <label className="inline">{tr('查看效果', 'Inspect effects')}<select value={selectedExecution} onChange={event => setSelectedExecution(event.target.value)}>
                <option value="">{tr('全部效果', 'All effects')}</option>
                {executions.map(execution => <option key={execution.execution_id} value={execution.execution_id}>{execution.execution_id} ({execution.status})</option>)}
              </select></label>
              <button disabled={Boolean(actionReasons.cancel)} title={actionReasons.cancel ? translate(actionReasons.cancel, zh) : (zh ? undefined : 'Cancel selected execution')} onClick={() => { if (!actionReasons.cancel) void run('cancel', { executionId: selectedExecution }); }}>{tr('取消执行', 'Cancel execution')}</button>
            </div>
            {actionReasons.cancel && selectedExecution && <p className="notice">{tr('无法取消：', 'Cancel unavailable: ')}{translate(actionReasons.cancel, zh)}</p>}
            <div className="list">
              {executions.length === 0 ? <div className="empty">{loaded.executions ? tr('暂无执行记录。', 'No executions yet.') : tr('正在读取执行记录。', 'Waiting for execution records.')}</div> : executions.slice(0, 20).map(execution => (
                <div className={`row selectable ${execution.execution_id === selectedExecution ? 'selected' : ''}`} role="button" tabIndex={0} aria-pressed={execution.execution_id === selectedExecution} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedExecution(execution.execution_id); } }} key={execution.execution_id} onClick={() => setSelectedExecution(execution.execution_id)}>
                  <div className="row-main">
                    <span className="row-id">{execution.execution_id}</span>
                    <span className="row-meta">{execution.skill_id} · goal {value(execution.goal_id)} · outcome {value(execution.outcome)}</span>
                    {execution.reason && <span className="row-meta">reason {execution.reason}</span>}
                    {loopback && !blocked && <span className="row-meta">{miningResult(execution, effects, zh)}</span>}
                  </div>
                  <Tag status={execution.status} />
                </div>
              ))}
            </div>
          </section>
          <section className="panel">
            <h2>{tr('操作效果', 'Effects')}</h2>
            <div className="list">
              {visibleEffects.length === 0 ? <div className="empty">{loaded.effects ? tr('暂无效果记录，不能据此确认游戏结果。', 'No effects recorded. Absence is not confirmation.') : tr('正在读取效果记录。', 'Waiting for effect records.')}</div> : visibleEffects.slice(0, 20).map(effect => (
                <div className="row" key={effect.effect_id}>
                  <div className="row-main">
                    <span className="row-id">{effect.effect_id}</span>
                    <span className="row-meta">execution {value(effect.execution_id)} · intent {jsonSnippet(effect.intent)}</span>
                    <span className="row-meta">evidence {jsonSnippet(effect.evidence, 120)}</span>
                  </div>
                  <Tag status={effect.status} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'world' && (
        <div className="grid two">
          <section className="panel">
            <h2>{tr('世界观测', 'World and observation')}</h2>
            <WorldCanvas cells={worldCells} />
            <div className="kv" style={{ marginTop: 12 }}>
              <div className="kv-row"><span className="kv-key">{tr('服务器配置', 'Server profile')}</span><span className="kv-value">{value(status?.context?.serverProfileId)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('维度', 'Dimension')}</span><span className="kv-value">{value(status?.context?.dimension)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('世界代次', 'World generation')}</span><span className="kv-value">{value(status?.context?.worldGenerationId)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('连接和游戏体代次', 'Connection / body epoch')}</span><span className="kv-value">{value(status?.context?.connectionEpoch)} / {value(status?.context?.bodyEpoch)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('观测来源和时效', 'Observation source / freshness')}</span><span className="kv-value">{value(status?.observation?.source)} / {value(status?.observation?.freshness)}</span></div>
            </div>
          </section>
          <section className="panel">
            <h2>{tr('已记住的位置', 'Places')}</h2>
            <div className="list">
              {places.length === 0 ? <div className="empty">{loaded.places ? tr('当前世界还没有位置记录。', 'No places remembered in this scope.') : tr('正在读取位置记录。', 'Waiting for remembered places.')}</div> : places.slice(0, 20).map(place => (
                <div className="row" key={`${place.placeId ?? place.place_id}-${String(place.context ?? '')}`}>
                  <div className="row-main">
                    <span className="row-id">{value(place.placeId ?? place.place_id)}</span>
                    <span className="row-meta">freshness {value(place.freshness)} · verified {place.lastVerifiedAt ?? place.last_verified_at ? time(place.lastVerifiedAt ?? place.last_verified_at) : tr('尚未核实', 'never (unknown)')} · payload {jsonSnippet(place.payload, 80)}</span>
                  </div>
                  <Tag status={place.freshness ?? place.status} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {activeTab === 'settings' && (
        <div className="grid two">
          <section className="panel">
            <h2>{fixedMode ? tr('运行配置','Configuration') : tr('模型与配置', 'Provider and config')}</h2>
            {modelNotice}
            <div className="kv">
              {fixedMode ? null : dedicated ? <div className="kv-row"><span className="kv-key">{tr('通用模型网络', 'General model network')}</span>
                <span className="kv-value">{provider?.networkEnabled === undefined ? '—' : provider.networkEnabled ? tr('已启用', 'enabled') : tr('已关闭', 'disabled')}</span>
              </div> : <>
              <div className="kv-row"><span className="kv-key">{tr('模型服务', 'Provider')}</span><span className="kv-value">{value(provider?.provider)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('模型名称', 'Model')}</span><span className="kv-value">{value(provider?.model)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('网络访问', 'Network')}</span><span className="kv-value">{provider?.networkEnabled === undefined ? '—' : provider.networkEnabled ? 'enabled' : 'disabled'}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('已配置', 'Configured')}</span><span className="kv-value">{provider?.configured === undefined ? '—' : provider.configured ? tr('是', 'yes') : tr('否', 'no')}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('传输方式', 'Transport')}</span><span className="kv-value">{value(provider?.transport)}</span></div>
              </>}
              <div className="kv-row"><span className="kv-key">{tr('运行配置', 'Profile')}</span><span className="kv-value">{value(config?.profile ?? capabilities?.profile)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('浏览器配对', 'Browser pairing')}</span><span className="kv-value">{config?.pairing === undefined ? '—' : config.pairing ? tr('需要配对', 'required') : tr('仅本机访问', 'loopback-open')}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('命令行令牌状态', 'CLI token')}</span><span className="kv-value">{value(config?.cliAccess)}</span></div>
            </div>
          </section>
          <section className="panel">
            <h2>{tr('可用能力', 'Capabilities')}</h2>
            <div className="kv">
              {Object.entries(capabilities?.bridge ?? {}).filter(([key]) => !['limitations', 'source'].includes(key)).map(([key, entry]) => (
                <div className="kv-row" key={key}>
                  <span className="kv-key">{key}</span>
                  <span className="kv-value">{typeof entry === 'boolean' ? <Tag status={entry ? 'enabled' : 'disabled'} /> : value(jsonSnippet(entry, 60))}</span>
                </div>
              ))}
              <div className="kv-row"><span className="kv-key">{tr('技能', 'Skills')}</span><span className="kv-value">{Array.isArray(capabilities?.skills) ? capabilities.skills.join(', ') || 'none' : value(capabilities?.skills)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('允许游戏操作', 'Inputs enabled')}</span><span className="kv-value">{capabilities?.inputsEnabled === undefined ? '—' : capabilities.inputsEnabled ? tr('是', 'yes') : tr('否', 'no')}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('限制', 'Limitations')}</span><span className="kv-value">{capabilities?.limitations === undefined ? '—' : capabilities.limitations.length ? capabilities.limitations.join(', ') : tr('未报告', 'none reported')}</span></div>
            </div>
          </section>
          <section className="panel">
            <h2>{tr('诊断', 'Diagnostics')}</h2>
            <div className="kv">
              <div className="kv-row"><span className="kv-key">SSE</span><span className="kv-value"><Tag status={stream === 'open' ? 'enabled' : stream === 'error' ? 'failed' : stream} /></span></div>
              <div className="kv-row"><span className="kv-key">{tr('快照位置', 'Snapshot cursor')}</span><span className="kv-value">{value(cursor.current)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('最近事件缺口', 'Last event gap')}</span><span className="kv-value">{value(gap)}</span></div>
              <div className="kv-row"><span className="kv-key">{tr('上次刷新', 'Last refresh')}</span><span className="kv-value">{value(lastUpdated)}</span></div>
            </div>
            <button onClick={() => { setStreamEpoch(previous => previous + 1); setGap(undefined); }}>{tr('重新连接事件流', 'Reconnect stream')}</button>
          </section>
        </div>
      )}

      {activeTab === 'settings' && <details className="evidence-details">
        <summary>{tr('事件记录', 'Event stream')} {gap ? <span className="tag warn">gap: {gap}</span> : null}</summary>
        <div className="list">
          {events.length === 0 ? <div className="empty">{tr('尚未收到事件。', 'No events received yet.')}</div> : events.slice(0, 20).map(event => (
            <div className="row" key={`${event.seq}-${event.kind}`}>
              <div className="row-main"><span className="row-id">{event.kind}</span><span className="row-meta">{jsonSnippet(event.payload)}</span></div>
              <span className="row-time">#{event.seq}</span>
            </div>
          ))}
        </div>
      </details>}

      </main>
      {activeTab !== 'overview' && <footer className="footer">{tr('— 表示暂无数据。收到回执不代表游戏操作成功。', '— means unavailable. Accepted actions are not confirmed game results.')}</footer>}
      </div>
    </div>
  );
}
