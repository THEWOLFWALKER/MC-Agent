import { AuthCoordinator, type AuthTemplate, type SecretRef } from '../autonomous/session.js';
import type { CuaStatus } from '../cua/owner.js';

export type LoginMode = 'microsoft' | 'offline' | 'authme';
export type LoginState = 'unconfigured' | 'ready' | 'blocked-external' | 'revoked' | 'failed';
export type LoginStatus = { mode: LoginMode; state: LoginState; secretRef?: string; reason?: string };

export function loginStatus(mode: LoginMode, secret?: SecretRef, cua?: CuaStatus): LoginStatus {
  if (mode === 'offline') return { mode, state: 'ready' };
  if (mode === 'authme' && secret?.configured && secret.ref) return { mode, state: 'blocked-external', secretRef: secret.ref, reason: 'server-auth-required' };
  if (mode === 'microsoft' && secret?.configured && secret.ref) return { mode, state: 'blocked-external', secretRef: secret.ref, reason: 'microsoft-login-external' };
  if (cua?.state === 'available') return { mode, state: 'ready', reason: 'existing-client-window' };
  return { mode, state: 'unconfigured', reason: 'secret-ref-required' };
}
export function createLoginCoordinator(templates: readonly AuthTemplate[] = []): AuthCoordinator { return new AuthCoordinator(templates); }
export function observeLoginPrompt(coordinator: AuthCoordinator, prompt: string, secret?: SecretRef) { return coordinator.observe(prompt, secret); }
export function revokeLogin(status: LoginStatus): LoginStatus { return { mode: status.mode, state: 'revoked', reason: 'credential-revoked' }; }
