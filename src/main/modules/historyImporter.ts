/**
 * External Listening History Importer (Namida Core Phase B1)
 * Modeled on Namida's json_to_history_parser.dart & json_to_history_parser.apple_music.dart.
 * Pure Node/TypeScript parsers that auto-detect and normalize JSON history exports from:
 *   - Spotify Extended Streaming History
 *   - Spotify Basic Streaming History
 *   - Apple Music Play Activity JSON
 *   - Last.fm / ListenBrainz exports
 *   - YouTube / YouTube Music Google Takeout
 */
import { dialog, ipcMain } from 'electron';
import * as fs from 'fs';

export const MAX_HISTORY_JSON_BYTES = 50 * 1024 * 1024; // 50 MB
const MS_PER_DAY = 86_400_000;

export type ExternalHistoryFormat =
  | 'spotify-extended'
  | 'spotify-basic'
  | 'apple-music'
  | 'listenbrainz'
  | 'youtube-takeout'
  | 'unknown';

export interface NormalizedHistoryEvent {
  timestamp: number;
  dayEpoch: number;
  trackKey: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  durationMs: number;
  playedMs: number;
  source: Exclude<ExternalHistoryFormat, 'unknown'>;
}

export interface ParseHistoryResult {
  ok: boolean;
  format: ExternalHistoryFormat;
  events: NormalizedHistoryEvent[];
  skipped: number;
  error?: string;
}

export interface ImportHistoryDialogResult extends ParseHistoryResult {
  canceled: boolean;
  filePath?: string;
}

function toDayEpoch(timestampMs: number): number {
  return Math.floor(timestampMs / MS_PER_DAY) * MS_PER_DAY;
}

function cleanTextForKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeTrackKey(artistName: string, trackName: string): string {
  const normArtist = cleanTextForKey(artistName || '');
  const normTrack = cleanTextForKey(trackName || '');
  return `${normArtist}|${normTrack}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractRecordsArray(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (!isPlainObject(parsed)) return null;

  // ListenBrainz API wrapper: { payload: { listens: [...] } }
  if (isPlainObject(parsed.payload) && Array.isArray(parsed.payload.listens)) {
    return parsed.payload.listens;
  }
  if (Array.isArray(parsed.listens)) {
    return parsed.listens;
  }
  if (Array.isArray(parsed.items)) {
    return parsed.items;
  }
  if (Array.isArray(parsed.data)) {
    return parsed.data;
  }
  return null;
}

function parseIsoOrUtcTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Heuristic: values below 1e12 are Unix seconds; otherwise milliseconds
    return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Spotify Basic format: "YYYY-MM-DD HH:mm" or "YYYY-MM-DD HH:mm:ss" (UTC)
  const basicMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (basicMatch) {
    const iso = `${basicMatch[1]}T${basicMatch[2]}:${basicMatch[3] ?? '00'}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  }

  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function toNonNegativeInt(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num);
}

function classifyRecord(record: Record<string, unknown>): ExternalHistoryFormat {
  // 1. Spotify Extended Streaming History
  if (
    'ts' in record &&
    'ms_played' in record &&
    ('master_metadata_track_name' in record || 'master_metadata_album_artist_name' in record)
  ) {
    return 'spotify-extended';
  }

  // 2. Spotify Basic Streaming History
  if (
    'endTime' in record &&
    'msPlayed' in record &&
    ('trackName' in record || 'artistName' in record)
  ) {
    return 'spotify-basic';
  }

  // 3. Apple Music Play Activity JSON
  if (
    ('Event End Timestamp' in record || 'Event Start Timestamp' in record) &&
    ('Song Name' in record || 'Play Duration Milliseconds' in record)
  ) {
    return 'apple-music';
  }

  // 4. Last.fm / ListenBrainz
  if (
    'listened_at' in record &&
    isPlainObject(record.track_metadata) &&
    ('track_name' in record.track_metadata || 'artist_name' in record.track_metadata)
  ) {
    return 'listenbrainz';
  }

  // 5. YouTube / YouTube Music Google Takeout
  if (
    typeof record.title === 'string' &&
    typeof record.time === 'string' &&
    (Array.isArray(record.subtitles) ||
      typeof record.titleUrl === 'string' ||
      typeof record.header === 'string')
  ) {
    return 'youtube-takeout';
  }

  return 'unknown';
}

/**
 * Auto-detect which supported external listening history format a parsed JSON payload matches.
 */
export function detectHistoryFormat(parsed: unknown): ExternalHistoryFormat {
  const records = extractRecordsArray(parsed);
  if (!records || records.length === 0) return 'unknown';

  // Inspect up to the first 25 object records in case early entries are sparse or podcast stubs
  const sampleLimit = Math.min(records.length, 25);
  for (let i = 0; i < sampleLimit; i++) {
    const entry = records[i];
    if (!isPlainObject(entry)) continue;
    const detected = classifyRecord(entry);
    if (detected !== 'unknown') {
      return detected;
    }
  }

  return 'unknown';
}

function parseSpotifyExtendedRecord(rec: Record<string, unknown>): NormalizedHistoryEvent | null {
  const trackName =
    typeof rec.master_metadata_track_name === 'string' ? rec.master_metadata_track_name.trim() : '';
  if (!trackName) return null;

  const timestamp = parseIsoOrUtcTimestamp(rec.ts);
  if (timestamp === null) return null;

  const artistName =
    typeof rec.master_metadata_album_artist_name === 'string' &&
    rec.master_metadata_album_artist_name.trim()
      ? rec.master_metadata_album_artist_name.trim()
      : 'Unknown Artist';

  const albumName =
    typeof rec.master_metadata_album_album_name === 'string' &&
    rec.master_metadata_album_album_name.trim()
      ? rec.master_metadata_album_album_name.trim()
      : undefined;

  const playedMs = toNonNegativeInt(rec.ms_played);

  return {
    timestamp,
    dayEpoch: toDayEpoch(timestamp),
    trackKey: makeTrackKey(artistName, trackName),
    trackName,
    artistName,
    albumName,
    durationMs: playedMs,
    playedMs,
    source: 'spotify-extended'
  };
}

function parseSpotifyBasicRecord(rec: Record<string, unknown>): NormalizedHistoryEvent | null {
  const trackName = typeof rec.trackName === 'string' ? rec.trackName.trim() : '';
  if (!trackName) return null;

  const timestamp = parseIsoOrUtcTimestamp(rec.endTime);
  if (timestamp === null) return null;

  const artistName =
    typeof rec.artistName === 'string' && rec.artistName.trim()
      ? rec.artistName.trim()
      : 'Unknown Artist';

  const playedMs = toNonNegativeInt(rec.msPlayed);

  return {
    timestamp,
    dayEpoch: toDayEpoch(timestamp),
    trackKey: makeTrackKey(artistName, trackName),
    trackName,
    artistName,
    durationMs: playedMs,
    playedMs,
    source: 'spotify-basic'
  };
}

function parseAppleMusicRecord(rec: Record<string, unknown>): NormalizedHistoryEvent | null {
  const trackName = typeof rec['Song Name'] === 'string' ? rec['Song Name'].trim() : '';
  if (!trackName) return null;

  const timestamp = parseIsoOrUtcTimestamp(
    rec['Event End Timestamp'] ?? rec['Event Start Timestamp']
  );
  if (timestamp === null) return null;

  const artistName =
    typeof rec['Artist Name'] === 'string' && rec['Artist Name'].trim()
      ? rec['Artist Name'].trim()
      : 'Unknown Artist';

  const albumRaw = rec['Album Name'] ?? rec['Container Name'];
  const albumName = typeof albumRaw === 'string' && albumRaw.trim() ? albumRaw.trim() : undefined;

  const playedMs = toNonNegativeInt(rec['Play Duration Milliseconds']);
  const mediaDurationMs = toNonNegativeInt(rec['Media Duration In Milliseconds']);

  return {
    timestamp,
    dayEpoch: toDayEpoch(timestamp),
    trackKey: makeTrackKey(artistName, trackName),
    trackName,
    artistName,
    albumName,
    durationMs: mediaDurationMs > 0 ? mediaDurationMs : playedMs,
    playedMs,
    source: 'apple-music'
  };
}

function parseListenBrainzRecord(rec: Record<string, unknown>): NormalizedHistoryEvent | null {
  if (!isPlainObject(rec.track_metadata)) return null;
  const meta = rec.track_metadata;

  const trackName = typeof meta.track_name === 'string' ? meta.track_name.trim() : '';
  if (!trackName) return null;

  const timestamp = parseIsoOrUtcTimestamp(rec.listened_at);
  if (timestamp === null) return null;

  const artistName =
    typeof meta.artist_name === 'string' && meta.artist_name.trim()
      ? meta.artist_name.trim()
      : 'Unknown Artist';

  const albumName =
    typeof meta.release_name === 'string' && meta.release_name.trim()
      ? meta.release_name.trim()
      : undefined;

  let durationMs = 0;
  if (isPlainObject(meta.additional_info)) {
    const info = meta.additional_info;
    if (info.duration_ms !== undefined) {
      durationMs = toNonNegativeInt(info.duration_ms);
    } else if (info.duration !== undefined) {
      durationMs = toNonNegativeInt(Number(info.duration) * 1000);
    }
  }

  return {
    timestamp,
    dayEpoch: toDayEpoch(timestamp),
    trackKey: makeTrackKey(artistName, trackName),
    trackName,
    artistName,
    albumName,
    durationMs,
    playedMs: durationMs,
    source: 'listenbrainz'
  };
}

function parseYouTubeTakeoutRecord(rec: Record<string, unknown>): NormalizedHistoryEvent | null {
  if (typeof rec.title !== 'string') return null;
  const cleanedTitle = rec.title.replace(/^Watched\s+/i, '').trim();
  if (!cleanedTitle) return null;

  const timestamp = parseIsoOrUtcTimestamp(rec.time);
  if (timestamp === null) return null;

  let artistName = 'Unknown Artist';
  if (Array.isArray(rec.subtitles) && rec.subtitles.length > 0 && isPlainObject(rec.subtitles[0])) {
    const rawSubName = rec.subtitles[0].name;
    if (typeof rawSubName === 'string' && rawSubName.trim()) {
      artistName = rawSubName.replace(/\s*-\s*Topic$/i, '').trim() || 'Unknown Artist';
    }
  }

  return {
    timestamp,
    dayEpoch: toDayEpoch(timestamp),
    trackKey: makeTrackKey(artistName, cleanedTitle),
    trackName: cleanedTitle,
    artistName,
    durationMs: 0,
    playedMs: 0,
    source: 'youtube-takeout'
  };
}

/**
 * Parse and normalize a raw external listening history JSON string or Buffer.
 * Enforces a 50 MB size guard before JSON parsing and never throws on malformed input.
 */
export function parseExternalHistoryJson(rawJson: string | Buffer): ParseHistoryResult {
  if (typeof rawJson !== 'string' && !Buffer.isBuffer(rawJson)) {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: 'Input must be a JSON string or Buffer'
    };
  }

  const byteLength = Buffer.isBuffer(rawJson) ? rawJson.byteLength : Buffer.byteLength(rawJson, 'utf8');
  if (byteLength === 0) {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: 'JSON input is empty'
    };
  }

  if (byteLength > MAX_HISTORY_JSON_BYTES) {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: `JSON payload exceeds the ${Math.round(MAX_HISTORY_JSON_BYTES / (1024 * 1024))} MB size limit`
    };
  }

  const text = Buffer.isBuffer(rawJson) ? rawJson.toString('utf8') : rawJson;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  const format = detectHistoryFormat(parsed);
  if (format === 'unknown') {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: 'Unrecognized listening history JSON format'
    };
  }

  const records = extractRecordsArray(parsed);
  if (!records) {
    return {
      ok: false,
      format: 'unknown',
      events: [],
      skipped: 0,
      error: 'Expected a JSON array of history entries'
    };
  }

  const events: NormalizedHistoryEvent[] = [];
  let skipped = 0;

  for (const item of records) {
    if (!isPlainObject(item)) {
      skipped += 1;
      continue;
    }

    let normalized: NormalizedHistoryEvent | null = null;
    switch (format) {
      case 'spotify-extended':
        normalized = parseSpotifyExtendedRecord(item);
        break;
      case 'spotify-basic':
        normalized = parseSpotifyBasicRecord(item);
        break;
      case 'apple-music':
        normalized = parseAppleMusicRecord(item);
        break;
      case 'listenbrainz':
        normalized = parseListenBrainzRecord(item);
        break;
      case 'youtube-takeout':
        normalized = parseYouTubeTakeoutRecord(item);
        break;
    }

    if (normalized) {
      events.push(normalized);
    } else {
      skipped += 1;
    }
  }

  return {
    ok: true,
    format,
    events,
    skipped
  };
}

/**
 * Register main-process IPC handler for importing external listening history JSON files.
 */
export function initializeHistoryImporter(): void {
  const channel = 'history:import-json-file';
  if (typeof ipcMain.removeHandler === 'function') {
    ipcMain.removeHandler(channel);
  }

  ipcMain.handle(channel, async (): Promise<ImportHistoryDialogResult> => {
    const selection = await dialog.showOpenDialog({
      title: 'Import Listening History JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON Files', extensions: ['json'] }]
    });

    if (selection.canceled || !selection.filePaths || selection.filePaths.length === 0) {
      return {
        canceled: true,
        ok: false,
        format: 'unknown',
        events: [],
        skipped: 0
      };
    }

    const filePath = selection.filePaths[0];
    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.size > MAX_HISTORY_JSON_BYTES) {
        return {
          canceled: false,
          filePath,
          ok: false,
          format: 'unknown',
          events: [],
          skipped: 0,
          error: `Selected file exceeds the ${Math.round(MAX_HISTORY_JSON_BYTES / (1024 * 1024))} MB size limit`
        };
      }

      const raw = await fs.promises.readFile(filePath, 'utf8');
      const parsed = parseExternalHistoryJson(raw);
      return {
        canceled: false,
        filePath,
        ...parsed
      };
    } catch (err) {
      return {
        canceled: false,
        filePath,
        ok: false,
        format: 'unknown',
        events: [],
        skipped: 0,
        error: `Failed to read history file: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  });
}
