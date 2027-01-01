import { describe, expect, it } from 'vitest';
import { playerReplayFixture, replayPlayer } from '../../src/compat/player-replay.js';

// The only positive case is a historical synthetic observation, never a live receipt.
const offline = { source: 'synthetic', network: 'disabled', inputsEnabled: false };
function reject(input: unknown) {
  const result = replayPlayer(input);
  expect(result).toMatchObject({ ...offline, status: 'rejected' });
  expect(result).not.toHaveProperty('sample');
}

describe('independent 26.3 offline replay boundary', () => {
  it('projects the complete ordered gain, decrement and clear, without granting control', () => {
    const fixture = playerReplayFixture();
    expect(fixture).toMatchObject({ release: '26.3', protocol: 777, dataVersion: 5023 });
    expect(fixture.frames).toHaveLength(15);
    expect(fixture.frames[0].payloadHex).toBe('08008906017863dd02');
    // Independently check the small, single-byte VarInt vectors, not the replay decoder.
    const slots = fixture.frames.slice(11).map(f => Buffer.from(f.payloadHex, 'hex'));
    expect(slots.map(bytes => bytes[1])).toEqual([0x6e, 0x6e, 0x6e, 0x6e]);
    expect(new Set(slots.map(bytes => bytes[2])).size).toBe(1);
    expect(slots.map(bytes => bytes[3])).toEqual([1, 2, 1, 0]);
    const sequences = { 'client-to-server': 0, 'server-to-client': 0 };
    fixture.frames.forEach((frame, index) => {
      expect(frame.sequence).toBe(++sequences[frame.direction]);
      expect(frame.phaseGeneration).toBe(index < 7 ? 0 : 1);
      expect(frame.sessionEpoch).toBe(fixture.sessionEpoch);
    });
    expect(replayPlayer(structuredClone(fixture))).toMatchObject({
      ...offline, status: 'synthetic', sample: {
        pose: { x: -0.5, y: 64, z: -1.5 }, support: 'supported', slotCounts: [1, 2, 1, 0],
      },
    });
  });

  it.each([
    { release: '26.1.2' }, { protocol: 776 }, { dataVersion: 5022 }, { protocol: '777' },
    { accountId: 'another-player' }, { worldGenerationId: 'another-world' },
    { dimension: 'minecraft:the_nether' }, { sessionEpoch: 'another-connection' },
    { source: 'server' }, { inputsEnabled: true }, { sample: { slotCounts: [64] } },
  ])('rejects relabelling or smuggled authority: %j', patch => {
    reject({ ...playerReplayFixture(), ...patch });
  });

  it('does not let a consistent epoch rewrite relabel an old capture', () => {
    const fixture = playerReplayFixture();
    const sessionEpoch = 'relabelled';
    reject({ ...fixture, sessionEpoch, frames: fixture.frames.map(frame => ({ ...frame, sessionEpoch })) });
  });

  it.each(Array.from({ length: 15 }, (_, i) => i))('never publishes an EOF prefix ending before frame %i', i => {
    const fixture = playerReplayFixture();
    reject({ ...fixture, frames: fixture.frames.slice(0, i) });
  });

  it.each(Array.from({ length: 15 }, (_, i) => i))('rejects a single inconsistent frame at index %i', i => {
    const fixture = playerReplayFixture();
    const frame = fixture.frames[i];
    for (const patch of [
      { sequence: frame.sequence + 1 }, { sequence: frame.sequence - 1 },
      { sessionEpoch: 'retired' }, { phaseGeneration: i < 7 ? 1 : 0 }, { accountId: 'other-player' },
      { direction: frame.direction === 'client-to-server' ? 'server-to-client' : 'client-to-server' },
      { payloadHex: frame.payloadHex.slice(0, -2) }, { payloadHex: frame.payloadHex + '00' },
      { payloadHex: frame.payloadHex.slice(0, -1) + (frame.payloadHex.endsWith('0') ? '1' : '0') },
      { payloadHex: frame.payloadHex + 'f' }, { payloadHex: frame.payloadHex + 'zz' },
    ]) {
      const frames = fixture.frames.slice();
      frames[i] = Object.assign({}, frame, patch);
      reject({ ...fixture, frames });
    }
  });

  it('rejects a protocol-776 handshake even under a valid protocol-777 envelope', () => {
    const fixture = playerReplayFixture();
    fixture.frames[0].payloadHex = '08008806017863dd02';
    reject(fixture);
  });

  it('does not accept a valid final count after swapping the gain and decrement bytes', () => {
    const fixture = playerReplayFixture();
    const [gain, decrement] = fixture.frames.slice(12, 14);
    [gain.payloadHex, decrement.payloadHex] = [decrement.payloadHex, gain.payloadHex];
    reject(fixture);
  });

  it('rejects a gain in another slot even when the numeric count trace is unchanged', () => {
    const fixture = playerReplayFixture();
    const gain = Buffer.from(fixture.frames[12].payloadHex, 'hex');
    gain[2] = gain[2] === 0 ? 1 : 0;
    fixture.frames[12].payloadHex = gain.toString('hex');
    reject(fixture);
  });

  it('rejects a mismatched correction acknowledgement even with unchanged position', () => {
    const fixture = playerReplayFixture();
    const confirm = Buffer.from(fixture.frames[9].payloadHex, 'hex');
    confirm[2] ^= 1;
    fixture.frames[9].payloadHex = confirm.toString('hex');
    reject(fixture);
  });

  it('invalidates the whole sample on a trailing reconfiguration even with contiguous sequence', () => {
    const fixture = playerReplayFixture();
    const last = fixture.frames[14];
    fixture.frames.push({ ...last, payloadHex: '0178', sequence: last.sequence + 1, atMs: last.atMs + 1 });
    reject(fixture);
  });

  it('includes the 200ms confirmation horizon but discards the entire result at 201ms', () => {
    const fixture = playerReplayFixture();
    // Age is relative to the acknowledgement, not to zero or the configuration phase.
    for (const frame of fixture.frames) frame.atMs += 1000;
    fixture.frames[14].atMs = fixture.frames[9].atMs + 200;
    expect(replayPlayer(fixture)).toMatchObject({ ...offline, status: 'synthetic' });
    fixture.frames[14].atMs++;
    reject(fixture);
  });

  it('rejects a sparse trace even when its nominal frame count is correct', () => {
    const fixture = playerReplayFixture();
    Reflect.deleteProperty(fixture.frames, 10);
    reject(fixture);
  });

  it.each([0, -1, NaN, Infinity])('rejects a non-increasing or non-finite clock delta: %s', delta => {
    const fixture = playerReplayFixture();
    fixture.frames[12].atMs = fixture.frames[11].atMs + delta;
    reject(fixture);
  });

  it('cannot inherit a previously valid sample on malformed input or poison future calls', () => {
    const fixture = playerReplayFixture();
    expect(replayPlayer(fixture).status).toBe('synthetic');
    fixture.frames[0].payloadHex = '';
    for (const input of [fixture, null, undefined, [], {}, { ...fixture, frames: null }]) reject(input);
    expect(replayPlayer(playerReplayFixture())).toMatchObject({
      ...offline, status: 'synthetic', sample: { slotCounts: [1, 2, 1, 0] },
    });
  });
});
