/**
 * Client-side LAN Listening Party controller and drift convergence helpers.
 * Ported from Namida's PartyPlayerBinder drift model with EventSource SSE support
 * and YouTube fallback track resolution.
 */

export const DRIFT_WHILE_PLAYING_MS = 1200;
export const DRIFT_WHILE_PAUSED_MS = 300;

export interface PartyHostPlaybackState {
  currentEntryId?: number | null;
  isPlaying: boolean;
  positionSec: number;
  hostTimestampMs: number;
  playbackRate?: number;
  durationSec?: number;
  repeatMode?: 'none' | 'one' | 'all';
  crossfadeMs?: number;
}

export interface PartyTrackEntry {
  id: number;
  ytId: string | null;
  fingerprint: number | null;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  fallbackYtId?: string | null;
  fallbackApproximate?: boolean;
}

export interface PartyChatMessage {
  id: string;
  memberId: number;
  memberName: string;
  text: string;
  timestampMs: number;
}

export interface PartyReactionEvent {
  memberId: number;
  memberName: string;
  emoji: string;
  timestampMs: number;
}

export interface PartyRoomStateSnapshot {
  roomId: string;
  roomName: string;
  rev: number;
  createdAtMs: number;
  playback: PartyHostPlaybackState;
  queue: PartyTrackEntry[];
  members: Array<{
    memberId: number;
    name: string;
    role: 'host' | 'admin' | 'guest';
    listening: boolean;
    joinedAtMs: number;
  }>;
  chat: PartyChatMessage[];
}

export interface PlaybackReconcileResult {
  targetPosSec: number;
  driftMs: number;
  needsSeek: boolean;
  shouldPlay: boolean;
}

export interface YoutubeFallbackSearchItem {
  id: string;
  title?: string;
  durationSec?: number;
}

export type ResolvedPartyTrack<TLocal = unknown> =
  | { kind: 'youtube'; ytId: string; approximate: boolean }
  | { kind: 'local'; track: TLocal; approximate: false }
  | { kind: 'unavailable'; approximate: false };

export interface PartyEventHandlers {
  onSnapshot?: (snapshot: PartyRoomStateSnapshot) => void;
  onState?: (payload: {
    rev: number;
    playback: PartyHostPlaybackState;
    queue: PartyTrackEntry[];
  }) => void;
  onChat?: (payload: { rev: number; message: PartyChatMessage }) => void;
  onReaction?: (reaction: PartyReactionEvent) => void;
  onMember?: (payload: { rev: number; member: PartyRoomStateSnapshot['members'][number] }) => void;
  onError?: (error: Event) => void;
}

/**
 * Projects the host's authoritative playback position forward to `nowMs`.
 * Matches Namida's PartyAnchor.positionAt(nowMS):
 * - When paused, returns the host's anchored position unchanged.
 * - When playing, advances linearly by elapsed time * playbackRate.
 * - Clamps negative clock skew to 0 elapsed and caps at durationSec when known.
 */
export function computeTargetPlaybackPosition(
  hostState: PartyHostPlaybackState,
  nowMs: number = Date.now()
): number {
  const basePosSec =
    typeof hostState.positionSec === 'number' && Number.isFinite(hostState.positionSec)
      ? Math.max(0, hostState.positionSec)
      : 0;

  if (!hostState.isPlaying) {
    return basePosSec;
  }

  const elapsedMs = Math.max(0, nowMs - hostState.hostTimestampMs);
  const speed =
    typeof hostState.playbackRate === 'number' &&
    Number.isFinite(hostState.playbackRate) &&
    hostState.playbackRate > 0
      ? hostState.playbackRate
      : 1.0;

  const projected = basePosSec + (elapsedMs / 1000) * speed;

  if (
    typeof hostState.durationSec === 'number' &&
    Number.isFinite(hostState.durationSec) &&
    hostState.durationSec > 0
  ) {
    return Math.min(projected, hostState.durationSec);
  }

  return projected;
}

/**
 * Determines whether local playback drift exceeds Namida's PartyPlayerBinder threshold
 * (`1200 ms` while playing, `300 ms` while paused) and requires a hard seek.
 */
export function shouldHardSeek(
  localPosSec: number,
  targetPosSec: number,
  isPlaying: boolean
): boolean {
  if (!Number.isFinite(localPosSec) || !Number.isFinite(targetPosSec)) {
    return false;
  }
  const driftMs = Math.round(Math.abs(localPosSec - targetPosSec) * 1000);
  const thresholdMs = isPlaying ? DRIFT_WHILE_PLAYING_MS : DRIFT_WHILE_PAUSED_MS;
  return driftMs > thresholdMs;
}

/**
 * Evaluates current local playback against the host's authoritative anchor state.
 */
export function reconcilePartyPlayback(
  localPosSec: number,
  hostState: PartyHostPlaybackState,
  nowMs: number = Date.now(),
  locallyPaused: boolean = false
): PlaybackReconcileResult {
  const shouldPlay = Boolean(hostState.isPlaying) && !locallyPaused;
  const targetPosSec = computeTargetPlaybackPosition(hostState, nowMs);
  const driftMs = Math.round(Math.abs(localPosSec - targetPosSec) * 1000);
  const needsSeek = shouldHardSeek(localPosSec, targetPosSec, shouldPlay);
  return {
    targetPosSec,
    driftMs,
    needsSeek,
    shouldPlay
  };
}

/**
 * Resolves a party queue entry to a playable source following Namida's fallback order:
 * 1. Direct YouTube entry (`entry.ytId`)
 * 2. Local library track match (via fingerprint/metadata lookup)
 * 3. Pre-attached fallback YouTube ID (`entry.fallbackYtId`)
 * 4. Optional YouTube search fallback using artist + title + duration proximity
 */
export async function resolvePartyTrackFallback<TLocal = unknown>(
  entry: PartyTrackEntry,
  options?: {
    findLocalTrack?: (entry: PartyTrackEntry) => TLocal | null | undefined;
    searchYoutube?: (query: string) => Promise<YoutubeFallbackSearchItem[]>;
  }
): Promise<ResolvedPartyTrack<TLocal>> {
  if (entry.ytId && entry.ytId.trim()) {
    return { kind: 'youtube', ytId: entry.ytId.trim(), approximate: false };
  }

  const localTrack = options?.findLocalTrack?.(entry);
  if (localTrack !== null && localTrack !== undefined) {
    return { kind: 'local', track: localTrack, approximate: false };
  }

  if (entry.fallbackYtId && entry.fallbackYtId.trim()) {
    return {
      kind: 'youtube',
      ytId: entry.fallbackYtId.trim(),
      approximate: Boolean(entry.fallbackApproximate)
    };
  }

  if (options?.searchYoutube) {
    const query = [entry.artist, entry.title]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ');
    if (query) {
      try {
        const candidates = await options.searchYoutube(query);
        if (Array.isArray(candidates) && candidates.length > 0) {
          let best = candidates[0];
          if (entry.durationSec > 0) {
            let bestDiff = Number.POSITIVE_INFINITY;
            for (const candidate of candidates) {
              if (!candidate?.id) continue;
              if (
                typeof candidate.durationSec === 'number' &&
                Number.isFinite(candidate.durationSec) &&
                candidate.durationSec > 0
              ) {
                const diff = Math.abs(candidate.durationSec - entry.durationSec);
                if (diff < bestDiff) {
                  bestDiff = diff;
                  best = candidate;
                }
              }
            }
          }
          if (best?.id) {
            return { kind: 'youtube', ytId: best.id, approximate: true };
          }
        }
      } catch {
        // Fall through to unavailable
      }
    }
  }

  return { kind: 'unavailable', approximate: false };
}

/**
 * EventSource + REST client for connecting a renderer instance to a LAN Party relay server.
 */
export class PartyEventClient {
  private readonly baseUrl: string;
  private roomId: string = '';
  private token: string = '';
  private eventSource: EventSource | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  get isConnected(): boolean {
    return this.eventSource !== null && this.eventSource.readyState !== 2;
  }

  setSession(roomId: string, token: string): void {
    this.roomId = roomId;
    this.token = token;
  }

  connect(
    handlers: PartyEventHandlers,
    EventSourceImpl: typeof EventSource | undefined = typeof EventSource !== 'undefined'
      ? EventSource
      : undefined
  ): void {
    this.disconnect();
    if (!this.roomId || !this.token) {
      throw new Error('Room ID and token must be set before connecting');
    }
    if (!EventSourceImpl) {
      throw new Error('EventSource is not available in this environment');
    }

    const streamUrl = `${this.baseUrl}/party/events?roomId=${encodeURIComponent(this.roomId)}&token=${encodeURIComponent(this.token)}`;
    const source = new EventSourceImpl(streamUrl);
    this.eventSource = source;

    const bindJsonEvent = <T>(eventName: string, cb?: (data: T) => void): void => {
      if (!cb) return;
      source.addEventListener(eventName, (evt: Event) => {
        const messageEvent = evt as MessageEvent<string>;
        try {
          cb(JSON.parse(messageEvent.data) as T);
        } catch {
          // Ignore malformed SSE frames
        }
      });
    };

    bindJsonEvent<PartyRoomStateSnapshot>('snapshot', handlers.onSnapshot);
    bindJsonEvent<{ rev: number; playback: PartyHostPlaybackState; queue: PartyTrackEntry[] }>(
      'state',
      handlers.onState
    );
    bindJsonEvent<{ rev: number; message: PartyChatMessage }>('chat', handlers.onChat);
    bindJsonEvent<PartyReactionEvent>('reaction', handlers.onReaction);
    bindJsonEvent<{ rev: number; member: PartyRoomStateSnapshot['members'][number] }>(
      'member',
      handlers.onMember
    );

    if (handlers.onError) {
      source.onerror = handlers.onError;
    }
  }

  disconnect(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  async publishState(
    playback: Partial<PartyHostPlaybackState>,
    queue?: PartyTrackEntry[]
  ): Promise<PartyRoomStateSnapshot> {
    const res = await fetch(`${this.baseUrl}/party/state`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`
      },
      body: JSON.stringify({
        roomId: this.roomId,
        playback,
        ...(queue ? { queue } : {})
      })
    });
    if (!res.ok) {
      throw new Error(`Failed to publish party state (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { state: PartyRoomStateSnapshot };
    return data.state;
  }

  async sendChat(text: string): Promise<PartyChatMessage> {
    const res = await fetch(`${this.baseUrl}/party/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`
      },
      body: JSON.stringify({
        roomId: this.roomId,
        text
      })
    });
    if (!res.ok) {
      throw new Error(`Failed to send party chat (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { message: PartyChatMessage };
    return data.message;
  }

  async sendReaction(emoji: string): Promise<PartyReactionEvent> {
    const res = await fetch(`${this.baseUrl}/party/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`
      },
      body: JSON.stringify({
        roomId: this.roomId,
        type: 'reaction',
        emoji
      })
    });
    if (!res.ok) {
      throw new Error(`Failed to send party reaction (HTTP ${res.status})`);
    }
    const data = (await res.json()) as { reaction: PartyReactionEvent };
    return data.reaction;
  }
}
