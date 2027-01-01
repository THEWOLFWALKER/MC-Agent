# Player read-only questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user with no game action budget can ask about holdings and nearby observed blocks after one explicit disclosure decision.

**Architecture:** Pair a dedicated server route with an isolated two-tool session. The ordinary game runtime has no configured model in this mode. No escalation or generic message fallback.

**Tech Stack:** Node 22, TypeScript, Fastify, React, Vitest, local Chromium.

**Spec:** `docs/superpowers/specs/2027-01-01-player-readonly.md`

## Global Constraints

Only local offline execution with synthetic temporary files, no user credentials, no external requests, no game/server/desktop. Use preinstalled dependencies. One integrator commits scoped files locally without push. Carry forward 120 direction, not external approval.

## Review Focus

- Require operator opt-in and paired, scoped, explicitly consenting user. Before admission there is no model, even through ordinary message. Do not weaken existing entry points.
- Strict raw and post-conversion gates on each model call; prevent accidental transfer of identities, prior tool batches, invalid samples and secrets. Verify cancellation between calls.
- Do not infer success from prose, wrong tool, transport status or absence of a write event. Test at the request, adapter, consent and presentation boundaries.
- Browser results must not survive invalidation or reappear on delayed completion; no automatic retry or stored consent.

## Steps

- [x] uu-provider-review: independent preflight against 120, verify actual source prerequisites and amend contract before any code.
- [x] A uu-provider: `src/providers/model-readonly.ts`, optional `src/providers/player-readonly.ts`, `tests/integration/player-readonly-provider.test.ts`. Reuse 104 without altering probe or synthetic semantics. Export `createPlayerReadonlyProvider(config: ReadonlyModelOptions, guard: () => boolean, signal: AbortSignal): {provider:ModelProvider,requests:()=>number}` from model-readonly; enforce raw/wire checks and immediate lease guard after file checks. Export secure preflight `validatePlayerReadonly(config:ReadonlyModelOptions):void` with no HTTP. Test stubbed fetch, request budgets, cancellation and failures.
- [x] B uu-session: `src/agent/player-readonly.ts`, optional `src/agent/model-readonly-session.ts`, `tests/integration/player-readonly-session.test.ts`. Export `askPlayerReadonly(runtime:RuntimeAssembly, config:ReadonlyModelOptions, question:string, context:Record<string,string>, authorized:()=>boolean, signal:AbortSignal):Promise<{state:'answered',text:string,reads:('inventory'|'world')[],requests:number}>`. Reject by throwing fixed safe errors only. Coordinate guard and signal with A; no direct provider or source injection for production. Verify identity, exact sampled batch freshness, zero writes, invalid calls and missing facts.
- [x] C uu-qa: `src/cli/main.ts`, `src/server/index.ts`, optional `src/server/player-readonly.ts`, `tests/integration/player-readonly-server.test.ts`. Preflight CLI, dedicated endpoint, config advertisement, abort and replay controls; verify admitted and denied HTTP, bypass and startup without connecting. Coordinate interface names with A/B.
- [x] D uu-ui: `web/src/{App.tsx,api.ts,styles.css,PlayerReadonly.tsx}`, `tests/unit/player-readonly-ui.test.ts`. Explicit mode, paired preflight, per-question consent and revocation. Preserve 113. Load ui-design, actual build and local checks.
- [x] E uu-ui-qa: `tests/e2e/player-readonly.spec.ts`, optional `tests/e2e/player-readonly-fixture.ts`. Independent browser negatives incl. stale generations, network permission, no model/write, cancellation. Local only, use an isolated archive. Coordinate with D.
- [x] Owner: `tests/integration/player-readonly-path.test.ts`, optional `tests/integration/inventory-view.test.ts` + `tests/integration/helpers/candidate-inventory.ts` for reuse of test-only decoded packet source. Drive actual built browser and Fastify with mocked bot/model, exercise both questions/unknowns and zero writes. Keep normal Vitest browser-free via a separate opt-in path or isolated script. No live keys. Document first-use flow, failure matrix, dispatch counts and limitations in `docs/superpowers/evidence/player-readonly.md`.
- [x] Freeze scoped files; independent diff review, corrections, isolated typechecks/builds/targeted tests/full offline suite/Playwright, final evidence and dual-identity commit.
