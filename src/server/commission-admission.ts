import { approvedMinecraft, isCommissionPort, minecraftProfile, type DirtOncePort } from '../adapters/minecraft/candidate.js';
import { isCommissionRuntime, isFixedCommissionRuntime, type RuntimeAssembly } from '../execution/factory.js';
import { commissionLedger } from '../persistence/player-commission.js';
import { validatePlayerReadonly, type ReadonlyModelOptions } from '../providers/model-readonly.js';
import type { ControlServerOptions } from './index.js';
import { playerWebRoot } from './player-readonly.js';

export type CommissionOption = { config: ReadonlyModelOptions | { readonly fixed: true }; port: DirtOncePort };
const mounted = new WeakSet<object>();
const permits = new WeakMap<object, { runtime: RuntimeAssembly; port: DirtOncePort }>();

// A JSON discriminator cannot substitute for the one admission issued by the managed server.
export function consumeFixedPermit(runtime: RuntimeAssembly, option: CommissionOption) {
  const permit = permits.get(option.config);
  if (!permit || !permits.delete(option.config) || permit.runtime !== runtime || permit.port !== option.port
    || !commissionIsolated(runtime, option.port, true)) throw Error('player-commission-configuration-invalid');
}

function plainData(value: object, keys: string[]) {
  return Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length
    && keys.every(key => {
      const d = Object.getOwnPropertyDescriptor(value, key);
      return d?.enumerable && 'value' in d;
    });
}

/** During a step the pose is changing; after dispatch the budget is zero. Neither revokes the grant. */
export function commissionIsolated(runtime: RuntimeAssembly, port: DirtOncePort, fixed = false): boolean {
  try {
    const { bridge, bodyAdapter, dependencies, providerMetadata: provider } = runtime;
    return isCommissionRuntime(runtime, port) && isCommissionRuntime(runtime.control, port)
      && isFixedCommissionRuntime(runtime, port) === fixed && isFixedCommissionRuntime(runtime.control, port) === fixed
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
  if (!option || !runtime || !plainData(option, ['config','port']) || !option.config || typeof option.config !== 'object'
    || options.playerReadonly !== undefined || options.playerInventory !== undefined || options.playerLandmarkPort !== undefined
    || options.pairing !== true || !options.pairingCode?.trim() || (options.host ?? '127.0.0.1') !== '127.0.0.1'
    || options.cliBearer !== undefined || options.allowedHosts !== undefined || options.allowedOrigin !== undefined
    || [options.sessionTtlMs, options.pairingTtlMs].some(ttl => ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl <= 0))) throw invalid();
  const { port, config: selected } = option;
  const fixed = 'fixed' in selected;
  if (!commissionIsolated(runtime, port, fixed)) throw invalid();
  if (fixed) {
    // Admission only: the live inputsEnabled getter calls back into the ticket guard.
    if (options.setupManaged !== true || !plainData(selected, ['fixed']) || selected.fixed !== true || runtime.inputsEnabled !== false
      || mounted.has(runtime) || mounted.has(runtime.control) || mounted.has(port)) throw invalid();
    const root = playerWebRoot(options.webRoot, [runtime.ownership!.databasePath]);
    commissionLedger(runtime.store, runtime.ownership!, runtime.bridge.context, 'fixed').read();
    const config = Object.freeze({ fixed: true as const });
    mounted.add(runtime); mounted.add(runtime.control); mounted.add(port);
    permits.set(config, { runtime, port });
    return { runtime, root, config, port };
  }
  const config = Object.freeze({ ...selected });
  const root = playerWebRoot(options.webRoot, [config.apiKeyFile, runtime.ownership!.databasePath]);
  validatePlayerReadonly(config);
  commissionLedger(runtime.store, runtime.ownership!, runtime.bridge.context).read();
  return { runtime, root, config, port: option.port };
}
