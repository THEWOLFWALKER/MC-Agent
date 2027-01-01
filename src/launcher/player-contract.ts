export type Selection = {
  version: '26.1'; auth: 'offline'; port: number; username: string; world: string;
  mode: 'inventory' | 'questions' | 'commission' | 'fixed'; approach: boolean;
  /** Ephemeral opt-in on this inventory launch only; never part of the saved profile. */
  landmark?: true;
};
export type SetupChildView = { url: string; code: string };
export type SetupView = {
  /** Server-selected first-bag policy. Not a selection, file or client grant. */
  inventoryOnly?: true;
  phase: 'idle' | 'preview' | 'starting' | 'running' | 'stopping' | 'blocked';
  port: number; modelAvailable: boolean; saved?: Selection;
  preview?: { selection: Selection; ticket: string; expiresAt: number };
  child?: SetupChildView; reason?: string;
};
export interface SetupController {
  status(): SetupView;
  preview(selection: unknown): SetupView;
  cancel(ticket: string): SetupView;
  start(ticket: string): Promise<SetupView>;
  stop(): Promise<SetupView>;
}
export interface SetupChild extends SetupChildView {
  /** Settles on exit, including an unexpected death. */
  exited: Promise<unknown>;
  /** Resolve only after verified clean stop and durable marker update. */
  stop(): Promise<void>;
}
export interface SetupHost {
  readonly port: number;
  readonly modelAvailable: boolean;
  readonly saved?: Selection | undefined;
  /** If present the wizard must stay blocked; never reflected verbatim. */
  readonly blocked?: boolean | undefined;
  /** Read-only preflight. Return a stable, nonempty, internal source fingerprint. */
  prepare(selection: Selection): string;
  /** Own errors and teardown until resolved; reject if startup failed. */
  start(selection: Selection, signal: AbortSignal): Promise<SetupChild>;
}
