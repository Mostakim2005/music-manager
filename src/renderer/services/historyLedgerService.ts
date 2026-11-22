/**
 * Day-Bucketed History Ledger Service (Namida Core Phase B1)
 * Modeled on Namida's companion-libraries/history_manager/.
 * Stores listening events in a dedicated Dexie IndexedDB database
 * ('musicManagerHistoryLedger') partitioned by UTC dayEpoch so listening
 * history scales past 100k+ scrobbles without hitting localStorage's 5 MB cap.
 */
import Dexie, { type Table } from 'dexie';

import { computeNormKey } from './songLibrary';

export const MS_PER_DAY = 86_400_000;
export const DEDUP_WINDOW_MS = 30_000;
const BULK_INSERT_CHUNK_SIZE = 2000;

export type HistoryEventSource =
  | 'local'
  | 'netease'
  | 'youtube'
  | 'spotify-extended'
  | 'spotify-basic'
  | 'apple-music'
  | 'listenbrainz'
  | 'youtube-takeout'
  | 'import'
  | (string & {});

export interface HistoryEventRecord {
  id?: number;
  dayEpoch: number;
  timestamp: number;
  trackKey: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  durationMs: number;
  playedMs?: number;
  source: HistoryEventSource;
  picUrl?: string;
}

export interface HistoryEventInput {
  timestamp?: number;
  dayEpoch?: number;
  trackKey?: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  durationMs?: number;
  playedMs?: number;
  source?: HistoryEventSource;
  picUrl?: string;
}

export interface RecordHistoryEventResult {
  inserted: boolean;
  duplicate: boolean;
  id?: number;
}

export interface ImportHistoryBatchResult {
  inserted: number;
  skippedDuplicates: number;
  skippedInvalid: number;
}

export interface TopTrackSummary {
  trackKey: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  picUrl?: string;
  playCount: number;
  totalPlayedMs: number;
  lastPlayedAt: number;
}

export interface LostMemoryEntry {
  trackKey: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  picUrl?: string;
  playCount: number;
  totalPlayedMs: number;
  firstPlayedAt: number;
  lastPlayedAt: number;
  daysSinceLastPlayed: number;
}

export interface DailyHeatmapEntry {
  dayEpoch: number;
  date: string;
  count: number;
  totalPlayedMs: number;
}

export class MusicManagerHistoryLedgerDB extends Dexie {
  events!: Table<HistoryEventRecord, number>;

  constructor(customIndexedDB?: unknown) {
    super(
      'musicManagerHistoryLedger',
      customIndexedDB ? { indexedDB: customIndexedDB as IDBFactory } : undefined
    );

    this.version(1).stores({
      events: '++id, dayEpoch, timestamp, trackKey, artistName, source'
    });
  }
}

let ledgerDbInstance: MusicManagerHistoryLedgerDB | null = null;

export function getHistoryLedgerDB(customIndexedDB?: unknown): MusicManagerHistoryLedgerDB {
  if (customIndexedDB) {
    return new MusicManagerHistoryLedgerDB(customIndexedDB);
  }
  if (!ledgerDbInstance) {
    ledgerDbInstance = new MusicManagerHistoryLedgerDB();
  }
  return ledgerDbInstance;
}

export function resetHistoryLedgerDBInstance(): void {
  if (ledgerDbInstance) {
    ledgerDbInstance.close();
    ledgerDbInstance = null;
  }
}

/**
 * Convert a Unix millisecond timestamp to its UTC midnight day bucket (ms).
 */
export function toDayEpoch(timestampMs: number): number {
  if (!Number.isFinite(timestampMs)) {
    return Math.floor(Date.now() / MS_PER_DAY) * MS_PER_DAY;
  }
  return Math.floor(timestampMs / MS_PER_DAY) * MS_PER_DAY;
}

function formatUtcDate(dayEpochMs: number): string {
  const d = new Date(dayEpochMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function buildHistoryTrackKey(
  artistName: string,
  trackName: string,
  explicitKey?: string
): string {
  const trimmedExplicit = typeof explicitKey === 'string' ? explicitKey.trim() : '';
  if (trimmedExplicit) return trimmedExplicit;
  const norm = computeNormKey(artistName || '', trackName || '');
  if (norm && norm !== '|') return norm;
  return `${(artistName || 'unknown artist').trim().toLowerCase()}|${(trackName || 'unknown track').trim().toLowerCase()}`;
}

function normalizeHistoryInput(event: HistoryEventInput): HistoryEventRecord | null {
  if (!event || typeof event !== 'object') return null;

  const trackName = typeof event.trackName === 'string' ? event.trackName.trim() : '';
  const artistName =
    typeof event.artistName === 'string' && event.artistName.trim()
      ? event.artistName.trim()
      : 'Unknown Artist';

  const explicitKey = typeof event.trackKey === 'string' ? event.trackKey.trim() : '';
  if (!trackName && !explicitKey) return null;

  const timestamp =
    typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) && event.timestamp >= 0
      ? Math.round(event.timestamp)
      : Date.now();

  const dayEpoch =
    typeof event.dayEpoch === 'number' && Number.isFinite(event.dayEpoch)
      ? toDayEpoch(event.dayEpoch)
      : toDayEpoch(timestamp);

  const durationMs =
    typeof event.durationMs === 'number' && Number.isFinite(event.durationMs) && event.durationMs > 0
      ? Math.round(event.durationMs)
      : 0;

  const playedMs =
    typeof event.playedMs === 'number' && Number.isFinite(event.playedMs) && event.playedMs >= 0
      ? Math.round(event.playedMs)
      : durationMs;

  const albumName =
    typeof event.albumName === 'string' && event.albumName.trim()
      ? event.albumName.trim()
      : undefined;

  const picUrl =
    typeof event.picUrl === 'string' && event.picUrl.trim() ? event.picUrl.trim() : undefined;

  const source: HistoryEventSource =
    typeof event.source === 'string' && event.source.trim() ? event.source.trim() : 'local';

  return {
    dayEpoch,
    timestamp,
    trackKey: buildHistoryTrackKey(artistName, trackName, explicitKey),
    trackName: trackName || explicitKey,
    artistName,
    albumName,
    durationMs,
    playedMs,
    source,
    picUrl
  };
}

function hasTimestampWithinWindow(timestamps: number[], target: number, windowMs: number): boolean {
  for (let i = 0; i < timestamps.length; i++) {
    if (Math.abs(timestamps[i] - target) <= windowMs) {
      return true;
    }
  }
  return false;
}

/**
 * Record a single listening history event with idempotent 30-second deduplication
 * on the same trackKey.
 */
export async function recordHistoryEvent(
  event: HistoryEventInput,
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<RecordHistoryEventResult> {
  const record = normalizeHistoryInput(event);
  if (!record) {
    return { inserted: false, duplicate: false };
  }

  const db = dbOverride ?? getHistoryLedgerDB();
  const existing = await db.events
    .where('trackKey')
    .equals(record.trackKey)
    .filter((item) => Math.abs(item.timestamp - record.timestamp) <= DEDUP_WINDOW_MS)
    .first();

  if (existing) {
    return { inserted: false, duplicate: true, id: existing.id };
  }

  const id = await db.events.add(record);
  return { inserted: true, duplicate: false, id };
}

/**
 * Bulk-insert listening history events while deduplicating against both
 * existing ledger records and other events in the same batch (30-second window).
 */
export async function importHistoryEventsBatch(
  events: HistoryEventInput[],
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<ImportHistoryBatchResult> {
  if (!Array.isArray(events) || events.length === 0) {
    return { inserted: 0, skippedDuplicates: 0, skippedInvalid: 0 };
  }

  const normalized: HistoryEventRecord[] = [];
  let skippedInvalid = 0;

  for (const raw of events) {
    const rec = normalizeHistoryInput(raw);
    if (!rec) {
      skippedInvalid += 1;
    } else {
      normalized.push(rec);
    }
  }

  if (normalized.length === 0) {
    return { inserted: 0, skippedDuplicates: 0, skippedInvalid };
  }

  normalized.sort((a, b) => a.timestamp - b.timestamp);

  const db = dbOverride ?? getHistoryLedgerDB();
  const uniqueKeys = Array.from(new Set(normalized.map((item) => item.trackKey)));
  const knownTimestampsByKey = new Map<string, number[]>();

  // Load existing timestamps for referenced trackKeys in chunks to avoid oversized IDB queries
  const keyChunkSize = 500;
  for (let i = 0; i < uniqueKeys.length; i += keyChunkSize) {
    const keySlice = uniqueKeys.slice(i, i + keyChunkSize);
    const existingRows = await db.events.where('trackKey').anyOf(keySlice).toArray();
    for (const row of existingRows) {
      let list = knownTimestampsByKey.get(row.trackKey);
      if (!list) {
        list = [];
        knownTimestampsByKey.set(row.trackKey, list);
      }
      list.push(row.timestamp);
    }
  }

  const toInsert: HistoryEventRecord[] = [];
  let skippedDuplicates = 0;

  for (const rec of normalized) {
    let list = knownTimestampsByKey.get(rec.trackKey);
    if (!list) {
      list = [];
      knownTimestampsByKey.set(rec.trackKey, list);
    }
    if (hasTimestampWithinWindow(list, rec.timestamp, DEDUP_WINDOW_MS)) {
      skippedDuplicates += 1;
      continue;
    }
    list.push(rec.timestamp);
    toInsert.push(rec);
  }

  for (let i = 0; i < toInsert.length; i += BULK_INSERT_CHUNK_SIZE) {
    const chunk = toInsert.slice(i, i + BULK_INSERT_CHUNK_SIZE);
    await db.events.bulkAdd(chunk);
  }

  return {
    inserted: toInsert.length,
    skippedDuplicates,
    skippedInvalid
  };
}

/**
 * Retrieve all history events whose dayEpoch falls within [startDayEpoch, endDayEpoch] inclusive,
 * sorted chronologically by timestamp ascending.
 */
export async function getHistoryByDateRange(
  startDayEpoch: number,
  endDayEpoch: number,
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<HistoryEventRecord[]> {
  if (!Number.isFinite(startDayEpoch) || !Number.isFinite(endDayEpoch)) {
    return [];
  }
  const start = toDayEpoch(startDayEpoch);
  const end = toDayEpoch(endDayEpoch);
  if (start > end) {
    return [];
  }

  const db = dbOverride ?? getHistoryLedgerDB();
  return db.events.where('dayEpoch').between(start, end, true, true).sortBy('timestamp');
}

/**
 * Aggregate the most-played tracks within [startDayEpoch, endDayEpoch] inclusive.
 */
export async function getTopTracksInRange(
  startDayEpoch: number,
  endDayEpoch: number,
  limit = 20,
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<TopTrackSummary[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 20;
  if (safeLimit === 0) return [];

  const events = await getHistoryByDateRange(startDayEpoch, endDayEpoch, dbOverride);
  const map = new Map<string, TopTrackSummary>();

  for (const ev of events) {
    const played = typeof ev.playedMs === 'number' && ev.playedMs > 0 ? ev.playedMs : ev.durationMs;
    const existing = map.get(ev.trackKey);
    if (!existing) {
      map.set(ev.trackKey, {
        trackKey: ev.trackKey,
        trackName: ev.trackName,
        artistName: ev.artistName,
        albumName: ev.albumName,
        picUrl: ev.picUrl,
        playCount: 1,
        totalPlayedMs: played || 0,
        lastPlayedAt: ev.timestamp
      });
    } else {
      existing.playCount += 1;
      existing.totalPlayedMs += played || 0;
      if (ev.timestamp > existing.lastPlayedAt) {
        existing.lastPlayedAt = ev.timestamp;
      }
      if (!existing.albumName && ev.albumName) existing.albumName = ev.albumName;
      if (!existing.picUrl && ev.picUrl) existing.picUrl = ev.picUrl;
    }
  }

  return Array.from(map.values())
    .sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      if (b.totalPlayedMs !== a.totalPlayedMs) return b.totalPlayedMs - a.totalPlayedMs;
      return b.lastPlayedAt - a.lastPlayedAt;
    })
    .slice(0, safeLimit);
}

/**
 * Find "Lost Memories": tracks with at least `minPlays` total plays that have not
 * been played in at least `silentDays` days relative to `nowMs`.
 */
export async function getLostMemories(
  minPlays = 5,
  silentDays = 90,
  limit = 20,
  nowMs = Date.now(),
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<LostMemoryEntry[]> {
  const safeMinPlays = Number.isFinite(minPlays) ? Math.max(1, Math.floor(minPlays)) : 5;
  const safeSilentDays = Number.isFinite(silentDays) ? Math.max(0, silentDays) : 90;
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 20;
  if (safeLimit === 0) return [];

  const cutoffMs = nowMs - safeSilentDays * MS_PER_DAY;
  const db = dbOverride ?? getHistoryLedgerDB();

  const aggregated = new Map<string, LostMemoryEntry>();
  await db.events.each((ev) => {
    const played = typeof ev.playedMs === 'number' && ev.playedMs > 0 ? ev.playedMs : ev.durationMs;
    const current = aggregated.get(ev.trackKey);
    if (!current) {
      aggregated.set(ev.trackKey, {
        trackKey: ev.trackKey,
        trackName: ev.trackName,
        artistName: ev.artistName,
        albumName: ev.albumName,
        picUrl: ev.picUrl,
        playCount: 1,
        totalPlayedMs: played || 0,
        firstPlayedAt: ev.timestamp,
        lastPlayedAt: ev.timestamp,
        daysSinceLastPlayed: 0
      });
    } else {
      current.playCount += 1;
      current.totalPlayedMs += played || 0;
      if (ev.timestamp < current.firstPlayedAt) current.firstPlayedAt = ev.timestamp;
      if (ev.timestamp > current.lastPlayedAt) current.lastPlayedAt = ev.timestamp;
      if (!current.albumName && ev.albumName) current.albumName = ev.albumName;
      if (!current.picUrl && ev.picUrl) current.picUrl = ev.picUrl;
    }
  });

  const results: LostMemoryEntry[] = [];
  for (const entry of aggregated.values()) {
    if (entry.playCount >= safeMinPlays && entry.lastPlayedAt <= cutoffMs) {
      entry.daysSinceLastPlayed = Math.max(
        0,
        Math.floor((nowMs - entry.lastPlayedAt) / MS_PER_DAY)
      );
      results.push(entry);
    }
  }

  return results
    .sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      return b.daysSinceLastPlayed - a.daysSinceLastPlayed;
    })
    .slice(0, safeLimit);
}

/**
 * Return contiguous daily play counts and listening duration over the past `days` days
 * (inclusive of today) for calendar heatmap visualizations.
 */
export async function getDailyHeatmapCounts(
  days = 365,
  nowMs = Date.now(),
  dbOverride?: MusicManagerHistoryLedgerDB
): Promise<DailyHeatmapEntry[]> {
  const safeDays = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 365;
  const endDayEpoch = toDayEpoch(nowMs);
  const startDayEpoch = endDayEpoch - (safeDays - 1) * MS_PER_DAY;

  const db = dbOverride ?? getHistoryLedgerDB();
  const buckets = new Map<number, { count: number; totalPlayedMs: number }>();

  await db.events
    .where('dayEpoch')
    .between(startDayEpoch, endDayEpoch, true, true)
    .each((ev) => {
      const played =
        typeof ev.playedMs === 'number' && ev.playedMs > 0 ? ev.playedMs : ev.durationMs;
      const bucket = buckets.get(ev.dayEpoch);
      if (!bucket) {
        buckets.set(ev.dayEpoch, { count: 1, totalPlayedMs: played || 0 });
      } else {
        bucket.count += 1;
        bucket.totalPlayedMs += played || 0;
      }
    });

  const output: DailyHeatmapEntry[] = [];
  for (let i = 0; i < safeDays; i++) {
    const dayEpoch = startDayEpoch + i * MS_PER_DAY;
    const stats = buckets.get(dayEpoch);
    output.push({
      dayEpoch,
      date: formatUtcDate(dayEpoch),
      count: stats?.count ?? 0,
      totalPlayedMs: stats?.totalPlayedMs ?? 0
    });
  }

  return output;
}
