import type { SessionSupervisor } from '../autonomous/session.js';
import type { CuaOwner } from '../cua/owner.js';

export type BodyKind = 'protocol-bot' | 'client-window';
export type LifecycleState = 'offline' | 'starting' | 'ready' | 'blocked-external' | 'stopping' | 'failed';
export type BodyLifecycle = { kind: BodyKind; state: LifecycleState; reason?: string };

export class BodyLifecycleController {
  private current: BodyLifecycle;
  constructor(private readonly session: SessionSupervisor, private readonly cua: CuaOwner, kind: BodyKind) {
    this.current = { kind, state: 'offline' };
  }
  status(): BodyLifecycle { return { ...this.current }; }
  async start(): Promise<BodyLifecycle> {
    this.current = { kind: this.current.kind, state: 'starting' };
    try {
      if (this.current.kind === 'client-window' && this.cua.status().state !== 'available') {
        this.current = { kind: this.current.kind, state: 'blocked-external', reason: 'client-window-unavailable' };
        return this.status();
      }
      await this.session.start();
      this.current = { kind: this.current.kind, state: this.session.state === 'ready' ? 'ready' : 'blocked-external', reason: this.session.state === 'ready' ? undefined : 'session-not-ready' };
    } catch (error) {
      this.current = { kind: this.current.kind, state: 'failed', reason: error instanceof Error ? error.message : 'lifecycle-failed' };
    }
    return this.status();
  }
  async stop(): Promise<BodyLifecycle> { this.current = { kind: this.current.kind, state: 'stopping' }; if (this.current.kind === 'client-window') { this.cua.preempt('lifecycle-stop'); this.current = { kind: this.current.kind, state: 'offline' }; return this.status(); } await this.session.stop(); this.current = { kind: this.current.kind, state: 'offline' }; return this.status(); }
}
