/**
 * P2P LAN Sync Protocol primitives ported from Namida:
 * - 5-byte framed TCP codec (`sync_framing.dart`)
 * - PIN + HMAC-SHA256 challenge-response pairing (`sync_pairing.dart`)
 * - 53-bit JSON-safe FNV-1a track fingerprinting (`sync_fingerprints.dart`)
 */

import crypto from 'crypto';

export const SYNC_FRAME_KIND_JSON = 0 as const;
export const SYNC_FRAME_KIND_BINARY = 1 as const;
export const SYNC_FRAME_HEADER_SIZE = 5;
export const SYNC_MAX_FRAME_BYTES = 64 * 1024 * 1024; // 64 MB max-frame guard

export type SyncFrameKind = typeof SYNC_FRAME_KIND_JSON | typeof SYNC_FRAME_KIND_BINARY;

export interface SyncFrame {
  kind: SyncFrameKind;
  payload: Buffer;
}

const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;
export const FNV1A_53BIT_MASK = 0x1fffffffffffffn;
const FINGERPRINT_FIELD_SEPARATOR = '\x00';

/**
 * Encodes a payload with Namida's 5-byte sync frame header:
 * - Bytes 0..3: big-endian uint32 `length = payload.length + 1` (includes the kind byte)
 * - Byte 4: `kind` (`0` = UTF-8 JSON, `1` = raw binary)
 * - Bytes 5..: `payload`
 */
export function encodeSyncFrame(kind: SyncFrameKind, payload: Buffer): Buffer {
  if (kind !== SYNC_FRAME_KIND_JSON && kind !== SYNC_FRAME_KIND_BINARY) {
    throw new RangeError(`Invalid sync frame kind: ${String(kind)}`);
  }
  const frameLength = payload.length + 1;
  if (frameLength > SYNC_MAX_FRAME_BYTES) {
    throw new RangeError(
      `Sync frame size (${frameLength} bytes) exceeds maximum allowed (${SYNC_MAX_FRAME_BYTES} bytes)`
    );
  }

  const out = Buffer.allocUnsafe(SYNC_FRAME_HEADER_SIZE + payload.length);
  out.writeUInt32BE(frameLength, 0);
  out[4] = kind;
  payload.copy(out, SYNC_FRAME_HEADER_SIZE);
  return out;
}

/**
 * Streaming parser for 5-byte framed TCP sync streams.
 * Handles arbitrary chunk boundaries, partial headers, coalesced frames,
 * and enforces a hard maximum frame length guard (default 64 MB).
 */
export class SyncFrameDecoder {
  private readonly maxFrameBytes: number;
  private buffer: Buffer = Buffer.alloc(0);

  constructor(maxFrameBytes: number = SYNC_MAX_FRAME_BYTES) {
    if (!Number.isInteger(maxFrameBytes) || maxFrameBytes < 1) {
      throw new RangeError('maxFrameBytes must be a positive integer');
    }
    this.maxFrameBytes = maxFrameBytes;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }

  /**
   * Appends an incoming TCP buffer chunk and returns all complete frames decoded so far.
   * Throws and resets internal state if a frame declares an invalid or oversized length.
   */
  push(chunk: Buffer): SyncFrame[] {
    if (chunk.length > 0) {
      this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    }

    const frames: SyncFrame[] = [];
    let offset = 0;

    while (this.buffer.length - offset >= 4) {
      const frameLength = this.buffer.readUInt32BE(offset);
      if (frameLength === 0) {
        this.reset();
        throw new Error('Invalid sync frame length: 0');
      }
      if (frameLength > this.maxFrameBytes) {
        this.reset();
        throw new Error(
          `Sync frame length (${frameLength} bytes) exceeds maximum allowed (${this.maxFrameBytes} bytes)`
        );
      }

      const totalFrameBytes = 4 + frameLength;
      if (this.buffer.length - offset < totalFrameBytes) {
        break;
      }

      const rawKind = this.buffer[offset + 4];
      if (rawKind !== SYNC_FRAME_KIND_JSON && rawKind !== SYNC_FRAME_KIND_BINARY) {
        this.reset();
        throw new Error(`Invalid sync frame kind: ${rawKind}`);
      }

      const payloadStart = offset + SYNC_FRAME_HEADER_SIZE;
      const payloadEnd = offset + totalFrameBytes;
      const payload = Buffer.from(this.buffer.subarray(payloadStart, payloadEnd));

      frames.push({
        kind: rawKind,
        payload
      });

      offset = payloadEnd;
    }

    if (offset > 0) {
      this.buffer = offset === this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(offset));
    }

    return frames;
  }
}

/**
 * Generates a cryptographically random numeric pairing PIN (default 6 digits).
 */
export function generatePairingPin(digits: number = 6): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 12) {
    throw new RangeError('digits must be an integer between 4 and 12');
  }
  const upperBound = 10 ** digits;
  return String(crypto.randomInt(0, upperBound)).padStart(digits, '0');
}

/**
 * Generates a cryptographically random challenge nonce encoded as hex.
 */
export function generatePairingNonce(byteLength: number = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 8 || byteLength > 128) {
    throw new RangeError('byteLength must be an integer between 8 and 128');
  }
  return crypto.randomBytes(byteLength).toString('hex');
}

function writeLengthPrefixedField(parts: Buffer[], field: Buffer): void {
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(field.length, 0);
  parts.push(lenBuf, field);
}

/**
 * Computes an HMAC-SHA256 pairing proof over length-prefixed `(nonce, deviceId)`
 * keyed by the shared pairing PIN. Length-prefixing prevents field-boundary ambiguity.
 */
export function computePairingHmac(
  pin: string,
  nonce: string | Buffer,
  deviceId: string
): string {
  const parts: Buffer[] = [];
  const nonceBuf = Buffer.isBuffer(nonce) ? nonce : Buffer.from(nonce, 'utf8');
  const deviceIdBuf = Buffer.from(deviceId, 'utf8');

  writeLengthPrefixedField(parts, Buffer.from('namida-lan-sync-v1', 'utf8'));
  writeLengthPrefixedField(parts, nonceBuf);
  writeLengthPrefixedField(parts, deviceIdBuf);

  return crypto
    .createHmac('sha256', Buffer.from(pin, 'utf8'))
    .update(Buffer.concat(parts))
    .digest('hex');
}

/**
 * Verifies a candidate pairing HMAC in constant time using `crypto.timingSafeEqual`.
 */
export function verifyPairingHmac(
  pin: string,
  nonce: string | Buffer,
  deviceId: string,
  candidateHmac: string
): boolean {
  if (typeof candidateHmac !== 'string' || !/^[0-9a-fA-F]{64}$/.test(candidateHmac)) {
    return false;
  }

  const expectedHex = computePairingHmac(pin, nonce, deviceId);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const candidateBuf = Buffer.from(candidateHmac, 'hex');

  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

/**
 * Computes a deterministic 53-bit JSON-safe FNV-1a track fingerprint matching
 * Namida's `SyncTrackFingerprint` core hash (`title`, `artist`, `album`, `durationSec`).
 */
export function computeSyncTrackFingerprint(
  title: string,
  artist: string,
  album: string,
  durationSec: number
): number {
  const safeDuration =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? Math.floor(durationSec)
      : 0;

  const normalized =
    String(title || '')
      .trim()
      .toLowerCase() +
    FINGERPRINT_FIELD_SEPARATOR +
    String(artist || '')
      .trim()
      .toLowerCase() +
    FINGERPRINT_FIELD_SEPARATOR +
    String(album || '')
      .trim()
      .toLowerCase() +
    FINGERPRINT_FIELD_SEPARATOR +
    String(safeDuration) +
    FINGERPRINT_FIELD_SEPARATOR;

  let hash = FNV1A_64_OFFSET_BASIS;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= BigInt(normalized.charCodeAt(i));
    hash = (hash * FNV1A_64_PRIME) & UINT64_MASK;
  }

  return Number(hash & FNV1A_53BIT_MASK);
}
