import React from 'react';
import { inventoryKey, inventoryProfile, type Capabilities, type Config, type Provider, type Status } from './api';
import { InventoryView, type useInventory } from './InventoryView';
import { PlayerLandmark, type useLandmark } from './PlayerLandmark';
import { Icon, dimensionLabel } from './onboarding/ui';

export function inventoryOnlyConfig(config?: Config, caps?: Capabilities, provider?: Provider, status?: Status) {
  return config?.playerInventory === true && config.pairing === true && config.profile === inventoryProfile
    && config.playerCommission === undefined && config.playerReadonly === undefined
    && caps?.profile === inventoryProfile && caps.inputsEnabled === false && !status?.gameInput?.allowed
    && provider?.configured === false && provider.networkEnabled === false
    && [caps.provider, config.provider].every(p => p === undefined || (p?.configured === false && p.networkEnabled === false));
}

type Props = {
  zh: boolean; changeLanguage: () => void; pairing: React.ReactNode;
  inventory: ReturnType<typeof useInventory>; status?: Status; ready: boolean; conflict: boolean;
  refresh: () => Promise<void>; refreshing: boolean;
  landmark: ReturnType<typeof useLandmark>;
};

export function SetupStopNotice({zh}: {zh: boolean}) {
  return <p className="muted">{zh
    ? '关闭此页不会停止玩家。请在玩家设置页点击“停止”。若设置页丢失，请回原终端按 Ctrl+C，等收到停止确认后再启动。'
    : 'Closing this tab does not stop the player. Select Stop on the setup page. If you lose that page, press Ctrl+C in the original terminal and wait for stop confirmation before restarting.'}</p>;
}

export function PlayerInventory({zh, changeLanguage, pairing, inventory, status, ready, conflict, refresh, refreshing, landmark}: Props) {
  const tr = (cn: string, en: string) => zh ? cn : en;
  const context = ready && (inventory.firstBag ? inventory.readable : inventoryKey(status)) ? status?.context : undefined;
  return <div className="workspace">
    <header className="app-bar">
      <div className="toolbar-title"><span className="brand-mark"><Icon name="cube" /></span><h1>{tr('玩家背包','Player inventory')}</h1></div>
      <div className="app-bar-actions">
        <button onClick={changeLanguage}>{tr('English','简体中文')}</button>
        {!pairing && <button className="refresh-button" aria-label={tr('刷新','Refresh')} aria-busy={refreshing} disabled={refreshing} onClick={()=>void refresh()}><Icon name="refresh" /></button>}
      </div>
    </header>
    <main>{pairing || <div className="overview-grid row-main">
      {conflict ? <p className="error" role="alert">{tr('配置不一致，无法查看背包。请返回设置页核对。','Settings conflict. Check the setup page before viewing inventory.')}</p>
        : !context && inventory.firstBag ? <p className="error" role="alert">{tr('无法确认本次背包读取权限或状态。请回设置页安全停止玩家。','Inventory access or state is unconfirmed. Return to setup and select Stop for safety.')}</p>
        : !context ? <p role="status">{tr('尚未确认当前玩家状态，暂不能查看背包。','Current player state unconfirmed. Inventory unavailable.')}</p>
        : <>
          {inventory.uncertain && !inventory.injured && <p className="notice" role="status">{tr('状态未确认，请在向导停止。如需核对，可尝试手动查看背包。','State unconfirmed. Select Stop in setup. To check inventory, you can try a manual read.')}</p>}
          {inventory.injured && <p className="error" role="alert"><strong>{tr('查询时玩家受伤，可能继续受到伤害。请立即回设置页点击“停止”。','Player injured at the time of the check. Further damage is possible. Return to setup and select Stop now.')}</strong>{' '}
            {tr('查看背包不会暂停游戏。','Viewing inventory does not pause the game.')}</p>}
          <div className="current-goal">
            <span>{landmark.scope ? tr('背包只读 · 本机记点','Read-only inventory · Local landmark') : tr('本地只读','Local · Read only')}</span>
            <h2 className="hero-explain">{String(context.accountId)}</h2>
            <p>{String(context.worldGenerationId)} · {dimensionLabel(context.dimension,zh)}</p>
          </div>
          <InventoryView inventory={inventory} zh={zh} />
          {landmark.scope && <PlayerLandmark entry={landmark} zh={zh} />}
          {landmark.restart && <p className="notice">{tr('本页没有记点权限。请使用原配对页；若已关闭或刷新，请从设置页停止玩家，确认停止后重新启动并配对。',
            'Use the original paired tab for landmarks. If it was closed or refreshed, stop the player on the setup page, wait for confirmation, then restart and pair.')}</p>}
          <p className="muted">{tr('清单来自本次连接的协议快照，不代表已独立核实游戏结果。',
            'This connection’s inventory snapshot is not independent proof of a game result.')}</p>
        </>}
    </div>}{!pairing && !inventory.firstBag && <p className="muted">{tr('查看背包要求生命值为 20、饥饿值至少为 12。受伤时可能无法查看，不能用于持续监测。',
      'Inventory requires health of 20 and hunger of at least 12. This view cannot monitor injuries.')}</p>}
      <SetupStopNotice zh={zh} /></main>
  </div>;
}
