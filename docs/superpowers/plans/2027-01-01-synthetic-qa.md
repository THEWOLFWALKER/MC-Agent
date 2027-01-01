# Fixed synthetic QA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Exercise voluntary read selection and independent answer checking in one bounded synthetic turn.

**Architecture:** Private provider construction at the fixed CLI boundary, not an exported arbitrary-text network client. A closed fixture runs the existing readonly session. Independently check selected calls and paired outbound results before accepting a fact.

**Tech Stack:** Node 22.23.4, TypeScript, Commander, existing OpenAI provider, Vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-synthetic-qa.md`

## Global Constraints

Spec is binding. Offline only, no live credentials, game, network or probe. No new dependencies. Fixed scenarios only. 3 POST, 0 retries, 32768 request bytes, 2048 tokens and 2048 normalized response bytes, 65536 raw response bytes, 30s/request, 60s total. Implementers leave work uncommitted for one scoped integration.

## Review Focus

- Guessed correct or self-graded answer without verified selection → reject (B/C).
- First request discloses expected fact or required tool → reject (C).
- Substituted source, stale binding or forged pairing → no stale disclosure or pass (B/C).
- Retry, timeout, unsafe credential or invalid model envelope → abort before further POST (A).
- Injected transport or arbitrary CLI input → no bearer, no real claim or open prompt (A/C).

### A · uu-provider

- [x] Before Commander and credential access, intercept only synthetic invocations and require exact argv per spec; test extra global flags before/after, repeats, `--`, `=`, positional, unknown, missing and secret-like arguments: zero opens/fetch/game, fixed errors. Keep probe and serve unchanged.
- [x] Before decoding, check exact model, one assistant choice, no errors/refusals, coherent finish and raw call shape; reject multiple choices. Save original single call. Immediately before each follow-up POST invoke B's assertion on actual serialized wire payload and this original call. Test corrupted wire ID/content causes no further POST. Count attempts immediately before invoking post, retain fixed failure category in private closure despite session error normalization. Reject with sanitized `Error` with `requests:number` and fixed message, never original exception. Use temporary synthetic files only in tests.

- [x] First add red tests in `tests/integration/synthetic-provider.test.ts`: disabled gate, invalid scenario/extra argv, fixed endpoint, response validation, retryable errors posted once, transport limits and abort.
- [x] In `src/providers/model-readonly.ts` add `runSyntheticQA(options: {scenario: SyntheticScenario; config: ReadonlyModelOptions; transport?: HttpTransport}): Promise<SyntheticResult & {requests:number; evidenceKind:'done-offline'|'unverified-transport'}>`; import B contract, validate runtime inputs before access, private bounded transport around existing OpenAIProvider, no generic network factory. Use synthetic external files for mocked default transport and no secrets on injection. Register only this command in `src/cli/main.ts`; failures are sanitized, nonzero. No changes to probe behavior.
- [x] Run `vitest run tests/integration/{synthetic-provider,model-readonly-provider-probe}.test.ts` with real gate off; confirm green.

### B · uu-session

- [x] Before handing responses to ProviderSession, reject mixed, wrong, invalid calls, blank IDs or ID reuse across all rounds, including a repeat in round two. Do not echo rejected payloads. Retain failure class via a private closure so normalized session errors cannot hide `synthetic-invalid-call`, `synthetic-invalid-pair`, `synthetic-missing-read` or `synthetic-fact-mismatch`. Source is private synthetic data only, never an inferred real frame.
- [x] Export `assertSyntheticWirePair(scenario:SyntheticScenario, body:unknown, previous:ToolCall):void` (`ToolCall` from scripted provider). Assert exactly one matched assistant/tool group, no free assistant text, original ID/name/arguments, successful expected projected result in actual wire body; throw `synthetic-invalid-pair` otherwise. Share independent result predicate with canonical checks. Test mismatched/absent calls and corrupted wire result. A imports this from `src/agent/synthetic-qa.ts`.

- [x] Add red tests `tests/integration/synthetic-session.test.ts` for both ordinary questions, absence/stale/epoch guard, guessed/mixed/wrong/extra responses and missing or incorrect result pairing.
- [x] Create `src/agent/synthetic-qa.ts`: export `type SyntheticScenario='inventory'|'world'`, `type SyntheticResult={scenario:SyntheticScenario; selectedTool:'get_inventory'|'query_local_world'; factMatched:true}`, `runSyntheticSession(provider:ModelProvider,scenario:SyntheticScenario):Promise<SyntheticResult>`. Build private immutable scene for each run, no supplied source. Wrap provider at canonical message boundary to check calls and successful result IDs/projections against independent literals; throw fixed `synthetic-*` failures. Reuse `src/agent/model-readonly-session.ts` (only B may extend if necessary). No question or result body in summary.
- [x] Run `vitest run tests/integration/{synthetic-session,candidate-model-readonly,readonly-boundary}.test.ts`; confirm green.

### C · uu-qa

- [x] Independently write `tests/integration/synthetic-boundary.test.ts` against CLI and A public seam. Verify both complete traces using stubbed fetch and fixture-only key. Inspect first wire request for no facts, forced selection or tool asymmetry; check follow-up pairing, failed forged/guessed/over-budget calls, no game/runtime writes, no secrets or body in outputs.
- [x] Run `vitest run tests/integration/synthetic-boundary.test.ts`; route failures to A/B then confirm green.

### Integration · uu-owner

- [x] Independent spec/plan review, resolve and recheck before dispatch. Freeze exact scoped diff; request final independent review and resolve blockers.
- [x] Isolate tracked base plus scoped overlay under trusted directory with copied local dependencies. Run typecheck, build, focused tests and full `npm run test:offline -- --minWorkers=1 --maxWorkers=2` with empty credential environment and real gate off.
- [x] Record results and historical no-game probe limits in `docs/superpowers/evidence/synthetic-qa.md`; scoped local commit with authorized dual identity only, no push.
