# Task93 · Read-only model boundary

Scope: offline validation only, based on `c0572bd79adff566ab1c5ac52a8d200390bdf286`. The 2027-01-01 19:39 Asia/Shanghai stop-point preceded integration. No prior release or game evidence is carried forward.

## Evidence and limits

| Check | sourceType | Status | Interpretation |
| --- | --- | --- | --- |
| Baseline model context | offline regression | `done-offline` | Before the overlay, both task87 model-context files passed (17 tests). |
| Configuration, probe and session | local fixtures | `done-offline` | Five focused files: 106 passed including 17 task87 tests; 2 skipped (non-Linux branch and gated live probe). |
| Integrated regression | isolated Linux snapshot | `done-offline` | `npm run typecheck` and `npm run build` exited 0. `npm run test:offline -- --maxWorkers=2 --minWorkers=1` on 2027-01-01 20:00:57 Asia/Shanghai: 193 files passed, 1,882 tests passed, 17 skipped, 0 failed (209.35 s). |
| Independent review | scoped diff and in-memory counterexamples | `done-offline` | Reviewer recomputed the reviewed tree `0e3dc01d07488f300257dd374a0f587b4c72a481` and replayed forged system input, extra fields, old assistant inventory text and mixed forbidden calls. No blocking finding for the offline scope. Only documentation updated after review. |
| Real provider response | provider network | `blocked-external` | `not-run`: separate explicit authorization required. Host `laneai.dev`, model `deepseek-v4.1-flash-1214`; no request time, latency, response ID or response structure observed. |
| Real model-selected tools and unchanged game state | independent server observation | `blocked-external` | `not-run`: no live model-to-game session or independent before/after snapshots. |

## Reproduction boundary

Use a private directory under trusted ancestors and copy local dependencies inside the snapshot. The first full run under `/tmp` with a dependency symlink failed 42 assertions: existing path checks disallow writable ancestors and out-of-tree artifacts. With those conditions corrected, the focused suite plus manifest and corpus checks passed (122 passed, 2 skipped). At default parallelism the full run still had three failures in `integration-wiring` and `p24-round4-cli` (timeout, lock cleanup, fixture timeout). Both files passed serially (49/49); the complete two-worker run above used unchanged sources, tests and timeout thresholds.

The integration snapshot is a clean archive of the base plus the task93 source, tests and documents only, with local dependencies and a clean environment (`TASK93_REAL_PROBE=0`, no key path). Linux and Node 22.23.4 were used. The key-file gate requires Linux descriptor-relative `/proc/self/fd` access; unsupported platforms fail closed. The network gate requires the Node default CA inspection API and bundled roots, and rejects proxy overrides. The offline fixtures use temporary synthetic values, never host credentials.

The probe limits a POST to 30 seconds, zero retries, 2,048 output tokens and 65,536 raw response bytes. An injected transport is `done-offline` and receives no authorization header. The default path reports `unverified-transport`: even a successful in-process response cannot establish that a remote service answered.

The standalone `model-readonly probe --allow-model-network --api-key-file <external-file>` command is **not** an offline verification step. Its purpose is a single provider-only request without tools or game context. Even a successful probe would not establish model selection of either tool.

The session tests inject providers. The named inventory check stubs the `minecraftInventory(frame)` projection on a producer-stamped simulated frame. This checks frame selection and aggregation, not population of the candidate adapter's private WeakMap or any live inventory. `get_inventory` and `query_local_world` are the only advertised tools. Mixed-call pairing, rejected writes, and zero simulated submissions/releases check local dispatch, not the state of any Minecraft server. Application-level message byte, turn and timeout limits do not certify transport-level limits for a future networked game session.

Any future game trial must first authorize and bind a live provider with explicit wire-level budgets and no hidden retries. Preserve independent server-side before/after observations for the same player, world, connection and time window; compare inventory, pose and relevant world state. Missing observations, gaps or epoch changes leave the outcome unknown. Neither a tool receipt nor a simulated frame substitutes for that comparison.
