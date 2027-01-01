import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { playerReplayFixture, replayPlayer } from '../../src/compat/player-replay.js';

const read = (relative: string) => readFileSync(new URL(`../../${relative}`, import.meta.url));
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe('26.3 gated synthetic player trace', () => {
  it('binds the release and anchor pair to independently pinned repository bytes', () => {
    const version = read('docs/knowledge/mcmeta-26.3-subset/version.json');
    expect(digest(version)).toBe('88bec449ce0f0d2eae011c004bd0f6f0c2487111759bf7773f5231e7257a1f67');
    const { id, protocol_version, data_version } = JSON.parse(version.toString());
    const fixture = playerReplayFixture();
    expect(fixture).toMatchObject({ release: id, protocol: protocol_version, dataVersion: data_version });
    const anchors = read('configs/java-26.3-play-replay.fixture.json');
    expect(digest(anchors)).toBe('eb79382fe2ede353a620b02c3477020adc8dca98c1dbe49f019101e87454b8d6');
    for (const [i, entry] of JSON.parse(anchors.toString()).slice(0, 2).entries()) {
      expect(fixture.frames[8 + i]?.payloadHex.slice(2)).toBe(entry.payloadHex);
    }
  });

  it('needs the real correction/confirm pair, chunk support and slot projection through a fresh final sample', () => {
    const fixture = playerReplayFixture();
    fixture.frames[14]!.atMs = 290;
    expect(replayPlayer(fixture)).toEqual({ source: 'synthetic', status: 'synthetic', inputsEnabled: false, network: 'disabled',
      sample: { pose: { x: -0.5, y: 64, z: -1.5 }, support: 'supported', slotCounts: [1, 2, 1, 0] } });
    fixture.frames[14]!.atMs++;
    expect(replayPlayer(fixture)).toMatchObject({ status: 'rejected', reason: 'stale-projection' });
  });

  it.each([
    [0, '08008706017863dd02', 'untrusted-baseline'], // 775 handshake
    [1, '13000179' + '00'.repeat(16), 'untrusted-baseline'], // different player
    [9, '0100', 'invalid-packet'], // missing confirmation fields
    [10, '02ff01', 'unsupported-packet'], // unknown packet
    [11, '066e00017f0000', 'unknown-slot'], // unmapped item
    [12, '086e00020101000301', 'unsupported-packet'], // component patch
    [13, '0178', 'lost-play'], // reconfiguration
    [14, '275400146d696e6563726166743a7468655f6e6574686572000000000000000000ff000000003f00', 'unexpected-transition'], // respawn into another dimension
  ] as const)('withholds the entire sample at frame %i (%s, %s)', (index, payloadHex, reason) => {
    const fixture = playerReplayFixture();
    fixture.frames[index]!.payloadHex = payloadHex;
    const result = replayPlayer(fixture);
    expect(result).toMatchObject({ status: 'rejected', reason, network: 'disabled', inputsEnabled: false });
    expect(result).not.toHaveProperty('sample');
  });

  it('never publishes a partial prefix, including disconnection with an existing anchor and slot', () => {
    const fixture = playerReplayFixture();
    for (let end = 0; end < fixture.frames.length; end++) {
      expect(replayPlayer({ ...fixture, frames: fixture.frames.slice(0, end) })).toMatchObject({ status: 'rejected' });
    }
    expect(replayPlayer(fixture).status).toBe('synthetic');
  });
});
