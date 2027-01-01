import type { Capabilities, Provider, Status } from '../api';

const candidate = 'minecraft-26.1-candidate';
const present = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

/** A selection confirms the service's active configuration. It never starts a server or changes transports. */
export function connection(status?: Status, caps?: Capabilities, provider?: Provider, blocked?: string) {
  const context = status?.context;
  const observation = status?.observation;
  const live = caps?.profile === candidate || context?.serverProfileId === candidate;
  const advertised = caps?.provider;
  const modelMatches = advertised && advertised.model === provider?.model && advertised.provider === provider?.provider
    && advertised.transport === provider?.transport && advertised.networkEnabled === provider?.networkEnabled
    && advertised.configured === provider?.configured;
  const modelReason = blocked ?? (
    provider?.configured !== true || !present(provider.model) || !['openai', 'anthropic'].includes(provider.provider ?? '')
      ? 'Model unavailable. Configure a model in the control service.'
      : !modelMatches ? 'Model status changed. Refresh before selecting a model.'
      : provider.transport !== 'network' || provider.networkEnabled !== true
        ? 'Model unavailable. The service has no enabled network provider.' : undefined);
  const readOnlyReason = 'Read only. Game actions are disabled by the service.';
  const bodyReason = blocked ?? (
    caps?.profile !== candidate || context?.serverProfileId !== candidate
      ? 'Connection unavailable. Start the service with the Minecraft 26.1 candidate enabled.'
      : status?.closed || status?.stopping || status?.paused || status?.session?.state !== 'running' || status.state !== 'running'
        || (status.session.clientState && status.session.clientState !== 'ready')
        ? 'The candidate session is not running.'
        : !present(context.connectionEpoch) || !present(context.bodyEpoch) || observation?.source !== 'observed-server'
          || observation.freshness !== 'current' || observation.gap !== false || observation.error
          ? 'Waiting for a current server observation without gaps.'
          : caps.inputsEnabled !== true ? readOnlyReason : undefined);
  const model = modelReason ? '' : `${provider?.provider} · ${provider?.model}`;
  const body = bodyReason ? '' : JSON.stringify([candidate, context?.connectionEpoch, context?.bodyEpoch, context?.worldGenerationId, context?.dimension, context?.accountId]);
  const key = model && body ? JSON.stringify([model, body]) : '';
  return { live, model, body, key, modelReason, bodyReason, readOnly: bodyReason === readOnlyReason && caps?.inputsEnabled === false };
}

export function turnResponse({ status, body }: { status: number; body: Record<string, unknown> }) {
  if (status >= 400) return 'The service rejected this request. Check your session and settings.';
  if (body.command !== 'message' || body.state !== 'terminal') {
    return body.state === 'accepted' ? 'Request accepted. No final response yet.' : 'Outcome unknown. Check Tasks before retrying.';
  }
  const response = (body.result as { response?: { text?: unknown; stopReason?: unknown } } | undefined)?.response;
  if (response?.stopReason === 'max-turns') return 'The turn limit was reached. Check Tasks before continuing.';
  return present(response?.text) ? `Model reply: ${response.text}` : 'The turn ended without a model reply. Check Tasks for recorded actions.';
}
