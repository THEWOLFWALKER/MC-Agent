import { approvedMinecraft, isCommissionPort, minecraftProfile, type DirtOncePort } from '../adapters/minecraft/candidate.js';
import { isCommissionRuntime, type RuntimeAssembly } from '../execution/factory.js';
import { commissionLedger } from '../persistence/player-commission.js';
import { validatePlayerReadonly, type ReadonlyModelOptions } from '../providers/model-readonly.js';
import type { ControlServerOptions } from './index.js';
import { playerWebRoot } from './player-readonly.js';

export type CommissionOption = { config: ReadonlyModelOptions; port: DirtOncePort };

/** During a step the pose is changing; after dispatch the budget is zero. Neither revokes the grant. */
export function commissionIsolated(runtime: RuntimeAssembly, port: DirtOncePort): boolean {
  try {
    const { bridge, bodyAdapter, dependencies, providerMetadata: provider } = runtime;
    return isCommissionRuntime(runtime, port) && isCommissionRuntime(runtime.control)
      && runtime.runtimeProfile === minecraftProfile && runtime.ownership?.held === true
      && bridge.context.serverProfileId === minecraftProfile && bodyAdapter?.source === 'observed-server'
      && approvedMinecraft(bridge, bodyAdapter) && isCommissionPort(port, bridge, bodyAdapter)
      && dependencies.body === bridge && dependencies.bodyAdapter === bodyAdapter && dependencies.store === runtime.store
      && !runtime.providerSession && !runtime.loop.providerSession && runtime.canonicalProviderPath === false
      && provider.configured === false && provider.networkEnabled === false && provider.transport === 'unavailable'
      && !runtime.store.db.prepare('SELECT 1 FROM goals LIMIT 1').get();
  } catch { return false; }
}

export function admitCommission(runtime: RuntimeAssembly | undefined, options: ControlServerOptions) {
  const invalid = () => new Error('player-commission-configuration-invalid');
  const option = options.playerCommission;
  if (!option || !runtime || !commissionIsolated(runtime, option.port) || options.playerReadonly !== undefined
    || Object.keys(option).some(key => key !== 'config' && key !== 'port')
    || options.pairing !== true || !options.pairingCode?.trim() || (options.host ?? '127.0.0.1') !== '127.0.0.1'
    || options.cliBearer !== undefined || options.allowedHosts !== undefined || options.allowedOrigin !== undefined
    || [options.sessionTtlMs, options.pairingTtlMs].some(ttl => ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl <= 0))) throw invalid();
  const config = Object.freeze({ ...option.config });
  const root = playerWebRoot(options.webRoot, [config.apiKeyFile, runtime.ownership!.databasePath]);
  validatePlayerReadonly(config);
  commissionLedger(runtime.store, runtime.ownership!, runtime.bridge.context).read();
  return { runtime, root, config, port: option.port };
}
