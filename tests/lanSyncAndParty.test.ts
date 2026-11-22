import { describe, expect, it } from 'vitest';

import {
  computePairingHmac,
  computeSyncTrackFingerprint,
  encodeSyncFrame,
  FNV1A_53BIT_MASK,
  generatePairingPin,
  SYNC_FRAME_HEADER_SIZE,
  SYNC_FRAME_KIND_BINARY,
  SYNC_FRAME_KIND_JSON,
  SYNC_MAX_FRAME_BYTES,
  SyncFrameDecoder,
  verifyPairingHmac
} from '../src/main/modules/lanSync/protocol';
import {
  buildFirewallAllowCommand,
  buildFirewallCheckCommand,
  escapePowerShellSingleQuoted
} from '../src/main/modules/windowsFirewall';
import {
  computeTargetPlaybackPosition,
  DRIFT_WHILE_PAUSED_MS,
  DRIFT_WHILE_PLAYING_MS,
  reconcilePartyPlayback,
  resolvePartyTrackFallback,
  shouldHardSeek
} from '../src/renderer/services/partyController';

describe('LAN Sync Protocol: 5-byte TCP Framing', () => {
  it('encodes and decodes JSON and binary frames accurately', () => {
    const jsonPayload = Buffer.from(JSON.stringify({ type: 'hello', v: 1 }), 'utf8');
    const binaryPayload = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x42]);

    const encodedJson = encodeSyncFrame(SYNC_FRAME_KIND_JSON, jsonPayload);
    const encodedBin = encodeSyncFrame(SYNC_FRAME_KIND_BINARY, binaryPayload);

    expect(encodedJson.length).toBe(SYNC_FRAME_HEADER_SIZE + jsonPayload.length);
    expect(encodedJson.readUInt32BE(0)).toBe(jsonPayload.length + 1);
    expect(encodedJson[4]).toBe(SYNC_FRAME_KIND_JSON);

    const decoder = new SyncFrameDecoder();
    const frames = decoder.push(Buffer.concat([encodedJson, encodedBin]));

    expect(frames).toHaveLength(2);
    expect(frames[0].kind).toBe(SYNC_FRAME_KIND_JSON);
    expect(frames[0].payload.equals(jsonPayload)).toBe(true);
    expect(frames[1].kind).toBe(SYNC_FRAME_KIND_BINARY);
    expect(frames[1].payload.equals(binaryPayload)).toBe(true);
    expect(decoder.pendingBytes).toBe(0);
  });

  it('reconstructs frames delivered across arbitrary partial and 1-byte TCP chunks', () => {
    const payloadA = Buffer.from('{"cmd":"ping","seq":1}', 'utf8');
    const payloadB = Buffer.alloc(0);
    const payloadC = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const wire = Buffer.concat([
      encodeSyncFrame(SYNC_FRAME_KIND_JSON, payloadA),
      encodeSyncFrame(SYNC_FRAME_KIND_BINARY, payloadB),
      encodeSyncFrame(SYNC_FRAME_KIND_BINARY, payloadC)
    ]);

    const decoder = new SyncFrameDecoder();
    const collected = [];
    for (let i = 0; i < wire.length; i++) {
      collected.push(...decoder.push(wire.subarray(i, i + 1)));
    }

    expect(collected).toHaveLength(3);
    expect(collected[0].kind).toBe(SYNC_FRAME_KIND_JSON);
    expect(collected[0].payload.equals(payloadA)).toBe(true);
    expect(collected[1].kind).toBe(SYNC_FRAME_KIND_BINARY);
    expect(collected[1].payload.length).toBe(0);
    expect(collected[2].kind).toBe(SYNC_FRAME_KIND_BINARY);
    expect(collected[2].payload.equals(payloadC)).toBe(true);
    expect(decoder.pendingBytes).toBe(0);
  });

  it('enforces the 64 MB max-frame guard and rejects malformed headers', () => {
    const decoder = new SyncFrameDecoder();
    const oversizedHeader = Buffer.alloc(5);
    oversizedHeader.writeUInt32BE(SYNC_MAX_FRAME_BYTES + 1, 0);
    oversizedHeader[4] = SYNC_FRAME_KIND_BINARY;

    expect(() => decoder.push(oversizedHeader)).toThrow(/exceeds maximum allowed/i);
    expect(decoder.pendingBytes).toBe(0);

    const zeroLengthHeader = Buffer.alloc(5);
    zeroLengthHeader.writeUInt32BE(0, 0);
    expect(() => decoder.push(zeroLengthHeader)).toThrow(/Invalid sync frame length/i);

    const badKindFrame = Buffer.from([0x00, 0x00, 0x00, 0x02, 0x09, 0x41]);
    expect(() => decoder.push(badKindFrame)).toThrow(/Invalid sync frame kind/i);
  });
});

describe('LAN Sync Protocol: PIN + HMAC-SHA256 Pairing', () => {
  it('generates 6-digit numeric pairing PINs', () => {
    for (let i = 0; i < 20; i++) {
      const pin = generatePairingPin();
      expect(pin).toMatch(/^\d{6}$/);
    }
  });

  it('verifies valid HMAC proofs and rejects mismatched or tampered inputs', () => {
    const pin = '482913';
    const nonce = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const deviceId = 'desktop-host-01';

    const proof = computePairingHmac(pin, nonce, deviceId);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyPairingHmac(pin, nonce, deviceId, proof)).toBe(true);

    expect(verifyPairingHmac('000000', nonce, deviceId, proof)).toBe(false);
    expect(verifyPairingHmac(pin, 'different-nonce', deviceId, proof)).toBe(false);
    expect(verifyPairingHmac(pin, nonce, 'other-device', proof)).toBe(false);
    expect(verifyPairingHmac(pin, nonce, deviceId, 'not-hex')).toBe(false);
    expect(verifyPairingHmac(pin, nonce, deviceId, proof.slice(0, 62) + '00')).toBe(false);
  });

  it('prevents field-boundary collisions via length-prefixed HMAC input', () => {
    const pin = '123456';
    const hmacA = computePairingHmac(pin, 'ab', 'c');
    const hmacB = computePairingHmac(pin, 'a', 'bc');
    expect(hmacA).not.toBe(hmacB);
  });
});

describe('LAN Sync Protocol: 53-bit FNV-1a Track Fingerprinting', () => {
  it('produces deterministic, case/whitespace-normalized 53-bit JSON-safe integers', () => {
    const fp1 = computeSyncTrackFingerprint('Bohemian Rhapsody', 'Queen', 'A Night at the Opera', 354);
    const fp2 = computeSyncTrackFingerprint(
      '  bohemian rhapsody  ',
      'QUEEN ',
      ' a night at the opera',
      354.89
    );

    expect(fp1).toBe(fp2);
    expect(Number.isSafeInteger(fp1)).toBe(true);
    expect(fp1).toBeGreaterThanOrEqual(0);
    expect(fp1).toBeLessThanOrEqual(Number(FNV1A_53BIT_MASK));
  });

  it('distinguishes tracks with different metadata or durations', () => {
    const fpA = computeSyncTrackFingerprint('Track One', 'Artist A', 'Album X', 200);
    const fpB = computeSyncTrackFingerprint('Track One', 'Artist A', 'Album X', 201);
    const fpC = computeSyncTrackFingerprint('Track Two', 'Artist A', 'Album X', 200);

    expect(fpA).not.toBe(fpB);
    expect(fpA).not.toBe(fpC);
  });
});

describe('PartyPlayerBinder Drift Convergence & Fallback Resolution', () => {
  it('uses Namida drift thresholds (1200 ms playing, 300 ms paused)', () => {
    expect(DRIFT_WHILE_PLAYING_MS).toBe(1200);
    expect(DRIFT_WHILE_PAUSED_MS).toBe(300);

    // While playing: <= 1.2s does not seek; > 1.2s triggers hard seek
    expect(shouldHardSeek(10.0, 11.2, true)).toBe(false);
    expect(shouldHardSeek(10.0, 11.25, true)).toBe(true);

    // While paused: <= 0.3s does not seek; > 0.3s triggers hard seek
    expect(shouldHardSeek(10.0, 10.3, false)).toBe(false);
    expect(shouldHardSeek(10.0, 10.35, false)).toBe(true);
  });

  it('projects host playback position accurately across play, pause, rate, and duration bounds', () => {
    const baseTime = 1_700_000_000_000;

    // Playing at 1.0x for 2.5s
    expect(
      computeTargetPlaybackPosition(
        { isPlaying: true, positionSec: 30, hostTimestampMs: baseTime, playbackRate: 1.0 },
        baseTime + 2500
      )
    ).toBeCloseTo(32.5, 5);

    // Playing at 1.5x for 4s -> +6s
    expect(
      computeTargetPlaybackPosition(
        { isPlaying: true, positionSec: 10, hostTimestampMs: baseTime, playbackRate: 1.5 },
        baseTime + 4000
      )
    ).toBeCloseTo(16.0, 5);

    // Paused -> stays anchored at positionSec regardless of elapsed time
    expect(
      computeTargetPlaybackPosition(
        { isPlaying: false, positionSec: 45, hostTimestampMs: baseTime },
        baseTime + 10_000
      )
    ).toBe(45);

    // Clamped to durationSec
    expect(
      computeTargetPlaybackPosition(
        { isPlaying: true, positionSec: 175, hostTimestampMs: baseTime, durationSec: 180 },
        baseTime + 20_000
      )
    ).toBe(180);

    // Reconcile helper respects local pause override
    const rec = reconcilePartyPlayback(
      30,
      { isPlaying: true, positionSec: 30, hostTimestampMs: baseTime },
      baseTime + 500,
      true
    );
    expect(rec.shouldPlay).toBe(false);
    expect(rec.needsSeek).toBe(true);
  });

  it('resolves party track fallback in Namida order (ytId -> local -> fallbackYtId -> search)', async () => {
    const direct = await resolvePartyTrackFallback({
      id: 1,
      ytId: 'dQw4w9WgXcQ',
      fingerprint: null,
      title: 'Direct',
      artist: 'Artist',
      album: '',
      durationSec: 213
    });
    expect(direct).toEqual({ kind: 'youtube', ytId: 'dQw4w9WgXcQ', approximate: false });

    const local = await resolvePartyTrackFallback(
      {
        id: 2,
        ytId: null,
        fingerprint: 12345,
        title: 'Local Song',
        artist: 'Local Artist',
        album: 'Album',
        durationSec: 180,
        fallbackYtId: 'fallback123'
      },
      { findLocalTrack: () => ({ path: '/music/song.flac' }) }
    );
    expect(local).toEqual({
      kind: 'local',
      track: { path: '/music/song.flac' },
      approximate: false
    });

    const searched = await resolvePartyTrackFallback(
      {
        id: 3,
        ytId: null,
        fingerprint: 99999,
        title: 'Missing Song',
        artist: 'Some Artist',
        album: '',
        durationSec: 205
      },
      {
        findLocalTrack: () => null,
        searchYoutube: async () => [
          { id: 'farAway0001', durationSec: 400 },
          { id: 'closest0002', durationSec: 204 }
        ]
      }
    );
    expect(searched).toEqual({ kind: 'youtube', ytId: 'closest0002', approximate: true });
  });
});

describe('Windows Firewall PowerShell Escaping', () => {
  it('escapes single quotes and strips control characters safely', () => {
    const escaped = escapePowerShellSingleQuoted("C:\\Users\\O'Neil\\App.exe\r\n");
    expect(escaped).toBe("C:\\Users\\O''Neil\\App.exe");
    expect(buildFirewallCheckCommand("C:\\O'Neil\\app.exe")).toContain("C:\\O''Neil\\app.exe");
    expect(buildFirewallAllowCommand("C:\\O'Neil\\app.exe", "Music's Manager")).toContain(
      "Music''s Manager"
    );
  });
});
