import 'fake-indexeddb/auto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ipcHandlers, mockShowOpenDialog } = vi.hoisted(() => {
  return {
    ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
    mockShowOpenDialog: vi.fn(async () => ({
      canceled: true,
      filePaths: [] as string[]
    }))
  };
});

vi.mock('electron', () => {
  return {
    dialog: {
      showOpenDialog: mockShowOpenDialog
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        ipcHandlers.set(channel, handler);
      }),
      removeHandler: vi.fn((channel: string) => {
        ipcHandlers.delete(channel);
      })
    }
  };
});

import {
  detectHistoryFormat,
  initializeHistoryImporter,
  MAX_HISTORY_JSON_BYTES,
  parseExternalHistoryJson
} from '../src/main/modules/historyImporter';
import {
  getDailyHeatmapCounts,
  getHistoryByDateRange,
  getHistoryLedgerDB,
  getLostMemories,
  getTopTracksInRange,
  importHistoryEventsBatch,
  MS_PER_DAY,
  recordHistoryEvent,
  resetHistoryLedgerDBInstance,
  toDayEpoch
} from '../src/renderer/services/historyLedgerService';

describe('historyImporter - external JSON format detection and parsing', () => {
  it('parses Spotify Extended Streaming History and skips null podcast rows', () => {
    const payload = [
      {
        ts: '2024-03-15T18:42:10Z',
        ms_played: 214500,
        master_metadata_track_name: 'Nights',
        master_metadata_album_artist_name: 'Frank Ocean',
        master_metadata_album_album_name: 'Blonde'
      },
      {
        ts: '2024-03-15T19:00:00Z',
        ms_played: 600000,
        master_metadata_track_name: null,
        master_metadata_album_artist_name: null
      }
    ];

    expect(detectHistoryFormat(payload)).toBe('spotify-extended');

    const result = parseExternalHistoryJson(JSON.stringify(payload));
    expect(result.ok).toBe(true);
    expect(result.format).toBe('spotify-extended');
    expect(result.skipped).toBe(1);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      trackName: 'Nights',
      artistName: 'Frank Ocean',
      albumName: 'Blonde',
      playedMs: 214500,
      durationMs: 214500,
      source: 'spotify-extended',
      timestamp: Date.parse('2024-03-15T18:42:10Z'),
      dayEpoch: Date.UTC(2024, 2, 15)
    });
  });

  it('parses Spotify Basic Streaming History with YYYY-MM-DD HH:mm timestamps', () => {
    const payload = [
      {
        endTime: '2024-04-02 09:15',
        artistName: 'Daft Punk',
        trackName: 'Instant Crush',
        msPlayed: 337000
      }
    ];

    expect(detectHistoryFormat(payload)).toBe('spotify-basic');

    const result = parseExternalHistoryJson(JSON.stringify(payload));
    expect(result.ok).toBe(true);
    expect(result.format).toBe('spotify-basic');
    expect(result.skipped).toBe(0);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      trackName: 'Instant Crush',
      artistName: 'Daft Punk',
      playedMs: 337000,
      source: 'spotify-basic',
      timestamp: Date.UTC(2024, 3, 2, 9, 15, 0),
      dayEpoch: Date.UTC(2024, 3, 2)
    });
  });

  it('parses Apple Music Play Activity JSON', () => {
    const payload = [
      {
        'Event End Timestamp': '2024-05-10T21:30:45.000Z',
        'Song Name': 'Midnight City',
        'Artist Name': 'M83',
        'Album Name': "Hurry Up, We're Dreaming",
        'Play Duration Milliseconds': 243000,
        'Media Duration In Milliseconds': 244000
      }
    ];

    expect(detectHistoryFormat(payload)).toBe('apple-music');

    const result = parseExternalHistoryJson(JSON.stringify(payload));
    expect(result.ok).toBe(true);
    expect(result.format).toBe('apple-music');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      trackName: 'Midnight City',
      artistName: 'M83',
      albumName: "Hurry Up, We're Dreaming",
      playedMs: 243000,
      durationMs: 244000,
      source: 'apple-music',
      timestamp: Date.parse('2024-05-10T21:30:45.000Z'),
      dayEpoch: Date.UTC(2024, 4, 10)
    });
  });

  it('parses Last.fm / ListenBrainz exports (array and payload wrapper)', () => {
    const payload = {
      payload: {
        listens: [
          {
            listened_at: 1715000000,
            track_metadata: {
              track_name: 'Weird Fishes/Arpeggi',
              artist_name: 'Radiohead',
              release_name: 'In Rainbows',
              additional_info: {
                duration_ms: 318000
              }
            }
          }
        ]
      }
    };

    expect(detectHistoryFormat(payload)).toBe('listenbrainz');

    const result = parseExternalHistoryJson(JSON.stringify(payload));
    expect(result.ok).toBe(true);
    expect(result.format).toBe('listenbrainz');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      trackName: 'Weird Fishes/Arpeggi',
      artistName: 'Radiohead',
      albumName: 'In Rainbows',
      durationMs: 318000,
      playedMs: 318000,
      source: 'listenbrainz',
      timestamp: 1715000000 * 1000
    });
  });

  it('parses YouTube / YouTube Music Google Takeout and cleans Watched/- Topic labels', () => {
    const payload = [
      {
        header: 'YouTube Music',
        title: 'Watched Space Song',
        titleUrl: 'https://www.youtube.com/watch?v=RBtlPT23PTM',
        subtitles: [{ name: 'Beach House - Topic', url: 'https://www.youtube.com/channel/123' }],
        time: '2024-06-18T14:20:00.500Z'
      }
    ];

    expect(detectHistoryFormat(payload)).toBe('youtube-takeout');

    const result = parseExternalHistoryJson(JSON.stringify(payload));
    expect(result.ok).toBe(true);
    expect(result.format).toBe('youtube-takeout');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      trackName: 'Space Song',
      artistName: 'Beach House',
      source: 'youtube-takeout',
      timestamp: Date.parse('2024-06-18T14:20:00.500Z'),
      dayEpoch: Date.UTC(2024, 5, 18)
    });
  });

  it('handles malformed, empty, unknown, and oversized JSON safely without throwing', () => {
    const malformed = parseExternalHistoryJson('{not valid json');
    expect(malformed.ok).toBe(false);
    expect(malformed.format).toBe('unknown');
    expect(malformed.error).toContain('Malformed JSON');

    const empty = parseExternalHistoryJson('');
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('empty');

    const unknown = parseExternalHistoryJson(JSON.stringify([{ foo: 'bar' }]));
    expect(unknown.ok).toBe(false);
    expect(unknown.format).toBe('unknown');

    const oversized = Buffer.alloc(MAX_HISTORY_JSON_BYTES + 1, 0x20);
    const sizeResult = parseExternalHistoryJson(oversized);
    expect(sizeResult.ok).toBe(false);
    expect(sizeResult.error).toContain('50 MB');
  });

  it('registers history:import-json-file IPC handler and imports a selected file', async () => {
    initializeHistoryImporter();
    const handler = ipcHandlers.get('history:import-json-file');
    expect(handler).toBeTypeOf('function');

    const tmpFile = path.join(os.tmpdir(), `mm-history-import-${Date.now()}.json`);
    const sample = [
      {
        endTime: '2024-07-01 12:00',
        artistName: 'Tame Impala',
        trackName: 'Let It Happen',
        msPlayed: 466000
      }
    ];
    fs.writeFileSync(tmpFile, JSON.stringify(sample), 'utf8');

    try {
      mockShowOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [tmpFile]
      });

      const response = (await handler!()) as Record<string, unknown>;
      expect(response.canceled).toBe(false);
      expect(response.ok).toBe(true);
      expect(response.format).toBe('spotify-basic');
      expect((response.events as unknown[]).length).toBe(1);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });
});

describe('historyLedgerService - Dexie day-bucketed ledger', () => {
  beforeEach(async () => {
    resetHistoryLedgerDBInstance();
    const db = getHistoryLedgerDB();
    await db.events.clear();
  });

  afterEach(() => {
    resetHistoryLedgerDBInstance();
  });

  it('deduplicates recordHistoryEvent within a 30-second window', async () => {
    const baseTs = Date.UTC(2025, 0, 10, 12, 0, 0);

    const first = await recordHistoryEvent({
      timestamp: baseTs,
      trackName: 'Nights',
      artistName: 'Frank Ocean',
      durationMs: 300_000,
      source: 'local'
    });
    expect(first.inserted).toBe(true);
    expect(first.duplicate).toBe(false);

    const dup = await recordHistoryEvent({
      timestamp: baseTs + 20_000,
      trackName: 'Nights',
      artistName: 'Frank Ocean',
      durationMs: 300_000,
      source: 'local'
    });
    expect(dup.inserted).toBe(false);
    expect(dup.duplicate).toBe(true);

    const later = await recordHistoryEvent({
      timestamp: baseTs + 35_000,
      trackName: 'Nights',
      artistName: 'Frank Ocean',
      durationMs: 300_000,
      source: 'local'
    });
    expect(later.inserted).toBe(true);
  });

  it('bulk imports with dedup and computes range queries, top tracks, lost memories, and heatmap', async () => {
    const nowMs = Date.UTC(2025, 5, 1, 12, 0, 0);
    const oldDay = nowMs - 120 * MS_PER_DAY;
    const recentDay = nowMs - 2 * MS_PER_DAY;

    const batch = [
      // 5 plays of an old favorite (Lost Memory candidate)
      ...Array.from({ length: 5 }, (_, idx) => ({
        timestamp: oldDay + idx * 120_000,
        trackName: 'Old Favorite',
        artistName: 'Classic Band',
        durationMs: 200_000,
        playedMs: 200_000,
        source: 'spotify-extended'
      })),
      // Duplicate within 30s of idx 0
      {
        timestamp: oldDay + 10_000,
        trackName: 'Old Favorite',
        artistName: 'Classic Band',
        durationMs: 200_000,
        playedMs: 200_000,
        source: 'spotify-extended'
      },
      // Recent track (not a lost memory)
      ...Array.from({ length: 6 }, (_, idx) => ({
        timestamp: recentDay + idx * 120_000,
        trackName: 'Recent Hit',
        artistName: 'New Artist',
        durationMs: 180_000,
        playedMs: 180_000,
        source: 'local'
      }))
    ];

    const imported = await importHistoryEventsBatch(batch);
    expect(imported.inserted).toBe(11);
    expect(imported.skippedDuplicates).toBe(1);
    expect(imported.skippedInvalid).toBe(0);

    const recentEvents = await getHistoryByDateRange(recentDay, nowMs);
    expect(recentEvents).toHaveLength(6);

    const topTracks = await getTopTracksInRange(oldDay, nowMs, 5);
    expect(topTracks).toHaveLength(2);
    expect(topTracks[0].trackName).toBe('Recent Hit');
    expect(topTracks[0].playCount).toBe(6);
    expect(topTracks[1].trackName).toBe('Old Favorite');
    expect(topTracks[1].playCount).toBe(5);

    const lost = await getLostMemories(5, 90, 10, nowMs);
    expect(lost).toHaveLength(1);
    expect(lost[0].trackName).toBe('Old Favorite');
    expect(lost[0].playCount).toBe(5);
    expect(lost[0].daysSinceLastPlayed).toBeGreaterThanOrEqual(119);

    const heatmap = await getDailyHeatmapCounts(7, nowMs);
    expect(heatmap).toHaveLength(7);
    const recentBucket = heatmap.find((d) => d.dayEpoch === toDayEpoch(recentDay));
    expect(recentBucket?.count).toBe(6);
  });
});
