# Task104 · Synthetic QA evidence

## Historical provider-only observation (not a task104 run)

Source: controller's task103 review record, 2027-01-01 20:09:40 +08:00, clean `5f469f8` CLI archive. The disabled path rejected first. One authorized default-transport request to `laneai.dev`, model `deepseek-v4.1-flash-1214`, met the fixed protocol check: stop, latency bucket 1,500 ms, 404 response bytes. `unverified-transport`: no independent service-side proof. No tools, game context or Minecraft connection; no ID, prompt, response body or credentials recorded here. This historical probe was not repeated. It does not demonstrate tool selection or game behavior.

## Offline verification method

Base `783434a16140cdc6fa53556137101b12e9135800`, Linux, Node 22.23.4. An isolated base archive with copied local dependencies passed the previous read-only suite (89 passed, 2 skipped). The synthetic tests use temporary fixture files and injected transports or stubbed fetch; none of their response summaries are network evidence.

The independent wire tests compare both openings after removing the question. They inspect advertised tools, absence of forced choice and preset answers, the original call/result pairing and fixed facts, the latest batch on a third request, and the sanitized success/failure output. Guessing a correct answer without a verified read must fail. The oracle evaluates exact answers, not paraphrases or a model's confidence. A repeat scenario is not a randomized generalization test.

The initial integrated run (`bfaef2e2` tree) passed typecheck, build and 159 focused tests with 2 skips. Its two-worker full suite had one existing `p24-round4-cli` fixture-state timeout (1,951 passed, 17 skipped); the unchanged file passed all 10 cases in isolation. This first snapshot was not accepted: independent review additionally found duplicate/rounded radius arguments could be replayed and over-budget aggregate token usage could escape validation.

## Current scope

Offline implementation: `done-offline`. The final reviewed source and test tree `6289f9c8b1ebcddca33ebbe135c10bd815f36e48` passed `npm run typecheck`, `npm run build` and six focused files (183 passed, 2 skipped; 94 new tests). `npm run test:offline -- --minWorkers=1 --maxWorkers=2` on 2027-01-01 at 20:29:36 +08:00: 196 files passed, 1,976 tests passed, 17 skipped, 0 failed in 205.63 s. The environment was cleared with npm offline, `TASK93_REAL_PROBE=0` and no configured real key path. No timeout or assertion was relaxed.

Independent review reproduced both fixes: ambiguous raw radius literals and impossible usage totals stopped at the first injected POST. A legal whitespace-bearing argument and consistent usage retained the original bytes through the second injected request. Only plan/evidence bookkeeping changed after verification. This demonstrates the behavior of the local acceptance checks, not the autonomous decision of a live provider.

Live synthetic requests and game trials: `blocked-external` / `not-run`. A simulated answer, self-evaluation, dispatch counter or tool receipt is not independent live evidence. A future game trial requires separate approval and server-side before/after samples of the same player, world and time window, including per-slot inventory, position and relevant world state. Missing samples leave the comparison unknown.
