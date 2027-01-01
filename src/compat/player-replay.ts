import { z } from 'zod';
import { CandidatePlayStream, type CandidatePlayEvent } from '../bridge/observer/candidate-play.js';
import { ProtocolBodyProjection } from '../bridge/protocol/body-projection.js';
import { ManualClock } from '../contracts/index.js';
import { AdapterRegistry } from './registry.js';
import { registerTargetLifecycleCandidate } from './target-lifecycle.js';

const sessionEpoch = 'synthetic-connection-1';
const client = 'client-to-server';
const server = 'server-to-client';
const scope = {
  release: '26.3', protocol: 777, dataVersion: 5023, sessionEpoch,
  accountId: 'x', worldGenerationId: 'synthetic-world-1', dimension: 'minecraft:overworld',
} as const;
const frameSchema = z.object({
  direction: z.enum([client, server]), sequence: z.number().int().min(1).max(15),
  sessionEpoch: z.literal(sessionEpoch), phaseGeneration: z.union([z.literal(0), z.literal(1)]),
  atMs: z.number().int().min(0).max(60_000), payloadHex: z.string().max(256).regex(/^(?:[a-f0-9]{2})+$/),
}).strict();
const fixtureSchema = z.object({
  release: z.literal(scope.release), protocol: z.literal(scope.protocol), dataVersion: z.literal(scope.dataVersion),
  sessionEpoch: z.literal(sessionEpoch), accountId: z.literal(scope.accountId),
  worldGenerationId: z.literal(scope.worldGenerationId), dimension: z.literal(scope.dimension),
  frames: z.array(frameSchema).length(15),
}).strict();
export type ReplayFrame = z.infer<typeof frameSchema>;
export type ReplayFixture = z.infer<typeof fixtureSchema>;
const offline = { source: 'synthetic', network: 'disabled', inputsEnabled: false } as const;
export type ReplayResult = typeof offline & (
  | { status: 'rejected'; reason: string; sample?: never }
  | { status: 'synthetic'; reason?: never; sample: { pose: { x: number; y: number; z: number }; support: 'supported'; slotCounts: number[] } }
);

// Literal candidate fixtures, not recordings. Every payload here fits a one-byte length prefix.
const dimension = '136d696e6563726166743a6f766572776f726c64';
const packets: [ReplayFrame['direction'], string][] = [
  [client, '008906017863dd02'], [client, '000178' + '00'.repeat(16)],
  [server, '02' + '00'.repeat(16) + '017800' + '00'.repeat(16)], [client, '03'],
  // Dimension layout: two singleton sections spanning Y=48..79, not a vanilla world model.
  [server, '07186d696e6563726166743a64696d656e73696f6e5f7479706501' + dimension
    + '010a0300056d696e5f79000000300300066865696768740000002000'],
  [server, '03'], [client, '03'],
  [server, '32000000010001' + dimension + '01020200000000' + dimension + '000000000000000000ff000000003f0000'],
  [server, '4942bfe00000000000004050000000000000bff800000000000000000000000000000000000000000000000000000000000042b400000000000000000000'],
  [client, '0042bfe00000000000004050000000000000bff800000000000042b4000000000000'],
  [server, '2effffffffffffffff00101000000000010000000000000000000000000000000000'],
  [server, '6e0001010000'], [server, '6e0002010000'], [server, '6e0001010000'], [server, '6e0000'],
];

export function playerReplayFixture(): ReplayFixture {
  const counter = { [client]: 0, [server]: 0 };
  return { ...scope, frames: packets.map(([direction, body], i) => ({
    direction, sequence: ++counter[direction], sessionEpoch, phaseGeneration: i < 7 ? 0 : 1,
    atMs: i * 10, payloadHex: (body.length / 2).toString(16).padStart(2, '0') + body,
  })) };
}

const reject = (reason: string): ReplayResult => ({ ...offline, status: 'rejected', reason });
const playKinds = ['lifecycle.join-world', 'position.correction', 'position.teleport-confirm', 'blocks.column',
  'inventory.slot', 'inventory.slot', 'inventory.slot', 'inventory.slot'];

/** No sockets or reusable body escape this scope. This is a corpus check, not a capture importer. */
export function replayPlayer(input: unknown): ReplayResult {
  let projection: ProtocolBodyProjection | undefined;
  try {
    // Check length before asking the schema validator to traverse a caller's array.
    if (!input || typeof input !== 'object' || !('frames' in input) || !Array.isArray(input.frames)
      || input.frames.length !== packets.length) return reject('incomplete-or-extra-frames');
    const parsed = fixtureSchema.safeParse(input);
    if (!parsed.success) return reject('invalid-replay-envelope');
    const expected = playerReplayFixture();
    const clock = new ManualClock();
    const slotCounts: number[] = [];
    const events: CandidatePlayEvent[] = [];
    const stream = new CandidatePlayStream(sessionEpoch, event => events.push(event));
    const bundle = registerTargetLifecycleCandidate(new AdapterRegistry());
    const game = bundle.manifest.game;
    if (game.release !== scope.release || game.protocol !== scope.protocol || game.dataVersion !== scope.dataVersion)
      return reject('candidate-drift');
    for (const [i, frame] of parsed.data.frames.entries()) {
      const pinned = expected.frames[i];
      if (frame.direction !== pinned.direction || frame.sequence !== pinned.sequence
        || frame.phaseGeneration !== pinned.phaseGeneration || (i > 0 && frame.atMs <= clock.now())) return reject('trace-order');
      clock.advance(frame.atMs - clock.now());
      // The passive parser skips login strings/UUIDs. Bind the entire synthetic identity before interpreting PLAY.
      if (i < 7 && frame.payloadHex !== pinned.payloadHex) return reject('untrusted-baseline');
      const bytes = Buffer.from(frame.payloadHex, 'hex');
      if (bytes[0] !== bytes.length - 1 || stream.attach(frame.direction, bytes)) return reject('invalid-packet');
      if (i < 6) {
        if (events.length) return reject('early-play');
        continue;
      }
      const event = events.shift();
      if (!event || events.length || event.source !== 'synthetic' || event.sessionEpoch !== sessionEpoch
        || event.phaseGeneration !== 1) return reject('lost-session');
      if (i === 6) {
        if (event.kind !== 'play-baseline' || event.dimensionLayouts?.length !== 1
          || event.dimensionLayouts[0]?.minSectionY !== 3 || event.dimensionLayouts[0].sectionCount !== 2) return reject('invalid-layout');
        projection = new ProtocolBodyProjection({
          context: { serverProfileId: 'fixture', accountId: scope.accountId, worldGenerationId: scope.worldGenerationId,
            dimension: scope.dimension, connectionEpoch: sessionEpoch, bodyEpoch: 'synthetic-body-1' },
          sessionId: sessionEpoch, registryEpoch: String(event.phaseGeneration), startAfter: event.startAfter,
          dimensionLayouts: event.dimensionLayouts, clock, bundle, synthetic: true, maxPoseAgeMs: 200,
          syntheticGeometry: { shape: ({ stateId }) => stateId === 1
            ? { status: 'known', boxes: [[0, 0, 0, 1, 1, 1]], evidenceRefs: ['fixture:cube'] } : { status: 'unknown' } },
        });
        continue;
      }
      if (!projection || event.kind !== 'play-packet' || event.direction !== frame.direction
        || event.frameSequence !== String(frame.sequence)) return reject('lost-play');
      const result = projection.acceptCandidate(event);
      if (result.status !== 'decoded' || result.events.length !== 1) return reject('unsupported-packet');
      const observation = result.events[0];
      if (observation.kind !== playKinds[i - 7]) return reject('unexpected-transition');
      if (observation.kind === 'lifecycle.join-world' && (observation.payload.dimension !== scope.dimension
        || observation.payload.dimensionType !== 0)) return reject('wrong-dimension');
      if (observation.kind === 'inventory.slot') {
        const count = projection.playerSlotCount(0);
        if (count === undefined || observation.payload.slot !== 0 || (count && observation.payload.itemId !== 1))
          return reject('unknown-slot');
        slotCounts.push(count);
      }
      // Successful decode alone does not verify item IDs, geometry, or arbitrary variant semantics.
      if (frame.payloadHex !== pinned.payloadHex) return reject('outside-corpus');
    }
    if (!projection || slotCounts.join(',') !== '1,2,1,0') return reject('incomplete-sample');
    const { pose: { x, y, z }, freshness, support } = projection.peek();
    if (freshness !== 'current') return reject('stale-projection');
    if (support !== 'supported' || x !== -0.5 || y !== 64 || z !== -1.5) return reject('unconfirmed-position');
    return { ...offline, status: 'synthetic', sample: { pose: { x, y, z }, support, slotCounts } };
  } catch {
    return reject('invalid-replay');
  } finally {
    projection?.invalidate();
  }
}
