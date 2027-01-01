# Player inventory view Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show verified player holdings on demand without new operation or model authority.

**Architecture:** Opt in to a protected status projection from one existing candidate sample. The GUI keeps that result transient and separate from ordinary status and conversation data.

**Tech Stack:** Node 22.23.4, Fastify, TypeScript, React, Vitest, local Chromium/Playwright.

**Spec:** `docs/superpowers/specs/2027-01-01-inventory-view.md`

## Global Constraints

Follow spec literally. Offline only; no real credentials, upstream network, game, history probes, new dependencies or authorization. Scoped integration by one owner, no push. Use the existing 500ms trust predicate; display last checked snapshot for ≤10s from request start. No extra game reads.

## Review Focus

- Legacy open mode, stale bearer/session, invalid origin → reject without projection (A/C).
- Missing/gapped/cross-epoch/corrupt or truncated holdings → unknown; verified zero distinct (A/C).
- Projection in default status/SSE/receipts/history/model or second peek → regression (A/C).
- Late refresh after auth loss, gap, reconnect or expiry → never resurrect (B/D).
- Long labels, narrow/short windows and zoom → readable accessible controls without raw JSON (B/D).

## Steps

- [x] Independent design review and revisions first. Then run four disjoint lanes, failing tests first; coordinate DTO and fixtures directly.
- [x] A / uu-session: `src/control/service.ts`, `src/server/index.ts`, optional `src/control/inventory-view.ts`, `tests/unit/inventory-view.test.ts`. Gate exact variant and no-store; reuse status sample, add pure bounded projection and validate invalid slots, totals, 17+ names, exact zero, unknown. Keep plain status unchanged.
- [x] B / uu-ui: `web/src/App.tsx`, `web/src/api.ts`, `web/src/styles.css`, optional `web/src/InventoryView.tsx`, `tests/unit/inventory-view-ui.test.ts`. Load ui-design, follow `web/DESIGN.md`, add explicit fetch and transient generation/expiry guards, audit existing total. Build via `npm run test:web`.
- [x] C / uu-qa: `tests/integration/inventory-view.test.ts`. Exercise protected Fastify endpoint and default status isolation, gate negatives, same-frame/no extra reads, absence from SSE and storage. Prefer candidate packet → PlayerInventory → official projection without product test hooks. Document any synthetic seam. Run focused Vitest.
- [x] D / uu-ui-qa: `tests/e2e/inventory-view.spec.ts`. Use only local synthetic fixtures, no public network; both language paths, access, TTL, late completion, gap/restart and clear-on-failure. Build and inspect actual Chromium at 360/768/1024 plus short and enlarged text. Report effects, screenshot inspection and limitations separately. Coordinate browser run with owner; no concurrent heavy suites.
- [x] Owner: freeze scoped tree; independent final review and fixes, typecheck/build, targeted and full offline suite, test:web and Playwright single worker on isolated archive. First integration exposed a missing layout-effect hook in `tests/integration/web-executions.test.tsx`; mirror its existing effect scheduling without changing assertions. Record `docs/superpowers/evidence/inventory-view.md`, scoped dual-identity local commit only.
