# Task93 Read-Only Model Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an explicitly network-authorized DeepSeek model session that can only inspect current trusted MC candidate inventory/world state and cannot invoke game writes.

**Execution gate:** This batch authorizes offline implementation and testing only. Do not access host credentials, run the live probe, or connect to a game. The provider-only probe and the later game-context trial require separate authorization. The offline session is not a live game entry point.

**Architecture:** Add a standalone read-only command/session rather than reusing the full `serve` AgentLoop. Reuse existing canonical provider transport/session and trusted candidate model-context path where practical, but expose only two tools and enforce their allowlist and strict argument schemas again at the executor boundary. The first stage is offline configuration/failure testing plus a separate provider-only probe without Minecraft or game context; any future game-context session requires separate approval/evidence. Although the service advertises a 1M-token context window, enforce a conservative 32K-token request ceiling, 2K-token output ceiling, at most 3 provider requests, 30 seconds per request and 60 seconds total wall time; never send full history/world state.

**Tech Stack:** Node 22+, TypeScript strict/ESM, Commander, Zod, existing OpenAI-compatible `FetchTransport`, `ProviderSession`, candidate adapter projection, Vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-task93-model-readonly-design.md`

## Global Constraints

- Only `get_inventory` and `query_local_world` may be exposed or executed.
- Network stays disabled unless `--allow-model-network` is explicit and provider, base URL, model ID and secure key file are all valid.
- Use provider `openai`, base URL `https://laneai.dev/v1`, model ID `deepseek-v4.1-flash-1214`; do not infer or substitute IDs.
- Key file is explicit, external to repository, user-owned, regular, non-symlink and mode `0600` or stricter; never print or persist its contents.
- Do not connect to Minecraft, launch a game server or attach game context during provider probe.
- Current frame must be producer-stamped, current, gap-free and same body/connection epoch; missing or stale facts remain unknown.
- Do not reuse `ToolRouter.invoke`, `defaultTools`, or full runtime writes for the read-only loop.
- Do not log/persist full prompt, candidate frame, model response or credentials; evidence contains redacted structural summaries only.
- A network probe proves only provider reachability/response, not game capability, tool use or unchanged world.

## Review Focus

- Key path symlink/ownership/mode race: reject before network setup (Task 1 security tests).
- Provider response requests forbidden or malformed tool: executor rejects without write dispatch (Task 2 tool tests).
- Body observation is stale, absent, gapped or epoch-changed: no old state reaches model/tools (Task 2 observation tests).
- Provider 401, network refusal, abort/timeout, malformed/truncated stream: explicit failure, never synthetic success (Task 3 provider-negative tests).
- Logging/history accidentally retains prompt, frame or credentials: evidence/log assertions exclude all sensitive bodies (Task 1/3 redaction tests).

---

## File Map

- `src/providers/model-readonly.ts`: secure explicit key-file loading, fixed provider configuration validation and bounded no-game provider probe.
- `src/agent/model-readonly-session.ts`: fixed two-tool definitions, strict Zod argument parsing, current-frame projection and independent execution allowlist; bounded ProviderSession orchestration.
- `src/cli/main.ts`: standalone `model-readonly` command only; no change to general `serve` behavior or defaults.
- `tests/integration/candidate-model-readonly.test.ts`: offline configuration, transport, tool dispatch, observation and redaction negatives.
- `tests/integration/model-readonly-provider-probe.test.ts`: provider-only fake-transport contract and opt-in real provider probe (default skipped unless explicit secure environment/config path is provided).
- `docs/superpowers/evidence/model-readonly.md`: sourceType/status-labeled evidence; no secrets, prompts, model response body or game claim.

## Task 1: Secure Configuration and Standalone Command Gate

**Files:** Modify `src/cli/main.ts`; create `src/providers/model-readonly.ts`; test `tests/integration/candidate-model-readonly.test.ts`.

**Interfaces:**
- Produce `readModelKeyFile(path: string): string` rejecting missing, empty, symlink, non-regular, wrong-owner or group/world-readable file; use `lstat` and no-follow open semantics where supported, then verify opened file identity.
- Produce `validateReadonlyModelOptions(input): ReadonlyModelOptions` with exact fixed provider/base/model plus explicit network authorization and key path.
- CLI syntax: `model-readonly probe --allow-model-network --api-key-file <path>`; model/base/provider are pinned in code for this task, not end-user overridable. Probe sends no game context or tools.

- [x] Write offline failing tests for disabled network, missing/unreadable/empty/insecure/symlink key files, malformed provider config, no game adapter connection and no fetch before validation.
- [x] Verify the secure gate fails before hardening: provider worker observed 38 failures with the mocked fetch boundary; configuration coverage is split across the two integration files.
- [x] Implement secure file gate and fixed options parser in `src/providers/model-readonly.ts`, then add only the standalone command registration in `src/cli/main.ts`.
- [x] Run the focused tests; assert no key content appears in thrown error, stdout/stderr or captured logs.

## Task 2: Independent Two-Tool Read-Only Session

**Files:** Create `src/agent/model-readonly-session.ts`; extend `tests/integration/candidate-model-readonly.test.ts`.

**Interfaces:**
- `createReadonlyTools(): readonly ToolDefinition[]` returns exactly `get_inventory`, `query_local_world`.
- `executeReadonlyTool(name: string, rawArgs: unknown, current: ReadonlyFrameSource): Promise<ReadonlyToolResult>` performs strict Zod parse, exact executor allowlist and current-body/frame validation. It never invokes `ToolRouter`.
- `runReadonlySession(provider: ModelProvider, source: ReadonlyFrameSource, input: string, limits?: ReadonlySessionLimits)` uses ProviderSession-compatible pairing with bounded turns/time/bytes, and rechecks binding epoch before every dispatch.

- [x] Write failing tests that tool schema contains exactly the two allowed names and that malformed args, `start_skill`, `execute_code`, unknown tools and forged provider calls cannot reach any write-capable adapter.
- [x] Write failing tests for absent/stale/gapped/untrusted frame, inventory unknown, same-epoch success and epoch change between model response and dispatch.
- [x] Run the targeted tests and verify fail-closed behavior is missing.
- [x] Implement the dedicated two-tool session and executor; project only finite user-relevant fields from trusted current candidate observations and `minecraftInventory(frame)`.
- [x] Test tool pairing, forbidden call rejection, bounded recursion/bytes/time and zero writes; run task87 model-context regression tests.

## Task 3: Provider Negative Controls and Provider-Only Probe

**Files:** Modify `src/providers/model-readonly.ts`; create `tests/integration/model-readonly-provider-probe.test.ts`; create `docs/superpowers/evidence/model-readonly.md`.

**Interfaces:**
- `probeReadonlyProvider(options): Promise<ProbeSummary>` returns only status, endpoint host, fixed model ID, latency bucket, response/request structural metadata and provider response ID if safe; never prompt/response body/key.
- Probe call is one bounded minimal non-game request with no tool definitions and no candidate/runtime dependency.

- [x] Add fake-transport tests for 401, connection refusal, timeout/abort, truncated/invalid response and redaction; assert each is explicit failure and never `ok`.
- [x] Add scripted/injected provider-as-real negative controls; injected transports stay offline and cannot produce `networkEnabled=true` evidence.
- [x] Run the complete offline focused tests without real network or game setup.
- [ ] Deferred to a separate authorization: after offline negatives pass, run a separate provider probe using an explicitly authorized external key file, exact URL and model; do not print its contents or connect to Minecraft.
- [x] Save a redacted evidence record with command shape (no key value), timestamp, model, endpoint host, status/latency and structural response summary; if no real request occurs, mark `not-run` rather than infer success.

## Task 4: Integration, Review and Unified Offline Regression

**Files:** Review only scoped source/tests/evidence above; no unrelated workspace files.

- [x] Run typecheck, build, new task93 tests, task87 affected tests and the repository's full offline suite once on the finalized source snapshot.
- [x] Verify no world/server process, no write tool, no game context in provider probe, and no credentials/game payload in logs or evidence.
- [x] Obtain a fresh independent code review of the scoped diff and resolve high-severity findings.
- [x] Commit only task93 design, plan, implementation, tests and evidence paths after final verification.

## Evidence Limits

- Fake HTTP, scripted providers and offline candidate frames are `done-offline`, never real-provider or real-game evidence.
- The no-game provider probe can prove an actual provider request/response only; it cannot prove provider tool selection or any MC observation.
- Real tool call against game context and unchanged-world proof are not part of this plan and require separate approval plus independent before/after server-side evidence.
