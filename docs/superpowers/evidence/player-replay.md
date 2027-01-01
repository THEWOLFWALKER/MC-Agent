# Second protocol: Java 26.3 / 777 / 5023, synthetic replay only

**Decision.** No checked-in, independently verified 26.4 decoder, body lock and cleared capture set were established. The fallback here is one offline diagnostic for 26.3, **not** a launcher fallback. 26.1 / 775 / 4786 remains the only launch target; 26.1.2 / 775 / 4790 is a different server tuple, not a second protocol. There is no new network, runtime dependency, production registry entry, action authority or claim of 26.1 regression coverage in this check.

## What is independently checked

* [Release metadata](../../knowledge/mcmeta-26.3-subset/version.json) is from `misode/mcmeta` data commit `538b2b167248c648b2198f2c0d56eced10dfc0cf`. The test checks repository bytes against SHA-256 `88bec449ce0f0d2eae011c004bd0f6f0c2487111759bf7773f5231e7257a1f67` from the [fetch manifest](../../knowledge/mcmeta-26.3-subset/FETCH-MANIFEST.json) and compares the release tuple. Metadata is not a capture. A handshake offers a protocol number, not proof of release, data version, account or save identity.
* The [existing three-packet fixture](../../../configs/java-26.3-play-replay.fixture.json) is separately pinned in the test to SHA-256 `eb79382fe2ede353a620b02c3477020adc8dca98c1dbe49f019101e87454b8d6`. Only the first two payloads (correction and confirmation) are reused. This checks repository consistency, **not** a second decoder or independent client observation.
* [Candidate layouts](../../../src/compat/target-lifecycle.ts) cite `minecraft-data` PR 1301 commit `924e26d6b3bb8f97a5d1e73d6190b09879c2e1e2`, `data/pc/26.3/protocol.json`, SHA-256 `13a10695aa1ed3604ed674ce8fdc8a759f48118714eab98644e685a3d1960727`. This is a recorded reference, not a byte recheck of that upstream file. The candidate is partial, synthetic and explicitly registered in isolation. No installed 26.3 client or production schema is inferred.
* [Rights review](../../research/26.3-knowledge-evidence-research.md#f-许可与已读取来源): no clear mcmeta redistribution grant established; minecraft-data's README MIT statement is not clearance for every upstream dataset. No additional external files or captures acquired or packaged. Do not treat mcmeta list order as network IDs.

## What was constructed

[The diagnostic](../../../src/compat/player-replay.ts) takes exactly one 15-frame script. `playerReplayFixture()` constructs length prefixes, sequence counters, epochs and a manual timeline. Its handshake, dummy `x` login, zero identifiers, configuration and registry are based on [candidate session vectors](../../../tests/unit/candidate-play-session.test.ts); the layout was deliberately reduced to Y=48..79. Join, single-palette column and slot payloads are authored for the candidate decoder, following [projection vectors](../../../tests/integration/play-body-projection.test.ts). Nothing is recorded from a server. The registry layout, cube for state 1 and anonymous item 1 are fixture assumptions only.

`replayPlayer` requires the fixed envelope and baseline bytes before PLAY. It runs `CandidatePlayStream`, binds the emitted layout and directional counters to one `ProtocolBodyProjection`, checks each PLAY event and its bytes, then returns only a historical synthetic sample: pose (-0.5, 64, -1.5), fixture support, slot 0 counts 1→2→1→0. Times may vary strictly monotonically within 0..60,000 ms; sample age is measured from confirmation (frame index 9), 200 ms inclusive. Projection is retired even on failure. Neither a body nor a token escapes. Replaying identical data is a new isolated diagnostic, not a new observation or write opportunity.

Incorrect tuple or scope, a different player, non-contiguous sequence, cross-generation replay, early EOF, extra frames, unknown ID, component patch, reconfiguration, dimension change and stale pose withhold the **whole** sample. Prefixes fail the length gate; dimension change is tested as a retirement boundary, not successful cross-dimension tracking. No tool damage decoder, complete inventory, real item or block registry, real geometry, encrypted login, live reconnect or independently witnessed outcome was verified. Stop these capabilities at diagnostics. Any real result requires separate independent before/after observations for the same player, world instance/save, dimension, connection generation and bounded event window.

## Scoped checks

Integration rerun in an isolated archive with the in-progress setup patch on Node 22.23.4 / Vitest 3.0.8: the same 69 cases plus 58 existing 26.1 candidate cases (crafting observation, model context, readonly and model session), 127/127 offline. No external model or live game. Neither protocol gained launcher authority through this cross-check.

Initial local Node 24.22.3, Vitest 3.0.8; this does not certify the Node 22 launcher. The initial reject-only implementation failed both positive integration assertions. Final run: 11 replay + 55 independent + 3 existing session tests passed; targeted strict TypeScript passed. No live trial.

```sh
node_modules/.bin/vitest run --no-cache --dir tests tests/integration/player-replay.test.ts tests/integration/player-replay-independent.test.ts tests/unit/candidate-play-session.test.ts
node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --types node,vitest/globals --strict --skipLibCheck tests/integration/player-replay.test.ts tests/integration/player-replay-independent.test.ts
```
