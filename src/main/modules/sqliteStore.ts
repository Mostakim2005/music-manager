/**
 * Main-process WAL-mode SQLite repository abstraction modeled on
 * `namico_db_wrapper` / `better-sqlite3`.
 *
 * Designed with zero required npm dependencies: dynamically probes for
 * `better-sqlite3` at runtime and reports `{ available: false, reason }`
 * gracefully when the native addon is not installed.
 */

import { createRequire } from 'module';

export interface SqliteRuntimeStatus {
  available: boolean;
  driver: 'better-sqlite3' | 'custom' | null;
  reason?: string;
}

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatementLike {
  run(...params: unknown[]): SqliteRunResult;
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(...params: unknown[]): T[];
}

export interface SqliteDatabaseLike {
  pragma(source: string, options?: { simple?: boolean }): unknown;
  exec(source: string): unknown;
  prepare(source: string): SqliteStatementLike;
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
  close(): void;
  open?: boolean;
}

export type SqliteDriverConstructor = new (
  filename: string,
  options?: { readonly?: boolean; fileMustExist?: boolean; timeout?: number }
) => SqliteDatabaseLike;

export interface SchemaMigration {
  version: number;
  name: string;
  sql: string[];
}

export interface SongRecord {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  duration_ms?: number | null;
  file_path?: string | null;
  local_url?: string | null;
  codec?: string | null;
  bitrate_kbps?: number | null;
  sample_rate?: number | null;
  bit_depth?: number | null;
  bpm?: number | null;
  musical_key?: string | null;
  audible_start_ms?: number | null;
  audible_end_ms?: number | null;
  fade_out_start_ms?: number | null;
  is_suspected_upscale?: number;
  fingerprint?: string | null;
  added_at: number;
  updated_at: number;
}

export interface VariantRecord {
  id: string;
  song_id: string;
  file_path: string;
  local_url?: string | null;
  format?: string | null;
  bitrate_kbps?: number | null;
  sample_rate?: number | null;
  bit_depth?: number | null;
  file_size_bytes?: number | null;
  is_primary?: number;
  created_at: number;
}

export interface HistoryEventRecord {
  id?: number;
  song_id: string;
  event_type: string;
  played_ms?: number;
  position_ms?: number;
  source?: string | null;
  created_at: number;
}

export interface SyncPeerRecord {
  peer_id: string;
  device_name: string;
  endpoint_url?: string | null;
  last_sync_at?: number | null;
  sync_cursor?: string | null;
  trust_state?: string;
  created_at: number;
  updated_at: number;
}

export const SCHEMA_VERSION = 1;

export const CORE_SCHEMA_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS songs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    duration_ms INTEGER,
    file_path TEXT,
    local_url TEXT,
    codec TEXT,
    bitrate_kbps INTEGER,
    sample_rate INTEGER,
    bit_depth INTEGER,
    bpm REAL,
    musical_key TEXT,
    audible_start_ms INTEGER,
    audible_end_ms INTEGER,
    fade_out_start_ms INTEGER,
    is_suspected_upscale INTEGER NOT NULL DEFAULT 0,
    fingerprint TEXT,
    added_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS variants (
    id TEXT PRIMARY KEY,
    song_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    local_url TEXT,
    format TEXT,
    bitrate_kbps INTEGER,
    sample_rate INTEGER,
    bit_depth INTEGER,
    file_size_bytes INTEGER,
    is_primary INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS history_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    played_ms INTEGER NOT NULL DEFAULT 0,
    position_ms INTEGER NOT NULL DEFAULT 0,
    source TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
  );`,
  `CREATE TABLE IF NOT EXISTS sync_peers (
    peer_id TEXT PRIMARY KEY,
    device_name TEXT NOT NULL,
    endpoint_url TEXT,
    last_sync_at INTEGER,
    sync_cursor TEXT,
    trust_state TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist);`,
  `CREATE INDEX IF NOT EXISTS idx_songs_album ON songs(album);`,
  `CREATE INDEX IF NOT EXISTS idx_songs_fingerprint ON songs(fingerprint);`,
  `CREATE INDEX IF NOT EXISTS idx_variants_song_id ON variants(song_id);`,
  `CREATE INDEX IF NOT EXISTS idx_history_song_id ON history_events(song_id);`,
  `CREATE INDEX IF NOT EXISTS idx_history_created_at ON history_events(created_at DESC);`
];

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'initial_namida_core_schema',
    sql: [...CORE_SCHEMA_DDL]
  }
];

function loadBetterSqliteDriver(): {
  driver: SqliteDriverConstructor | null;
  status: SqliteRuntimeStatus;
} {
  try {
    const localRequire =
      typeof require === 'function' ? require : createRequire(__filename);
    // Keep module name dynamic so bundlers do not require better-sqlite3 at build time.
    const moduleName = 'better-sqlite3';
    const loaded = localRequire(moduleName);
    const ctor: unknown = loaded?.default ?? loaded;
    if (typeof ctor !== 'function') {
      return {
        driver: null,
        status: {
          available: false,
          driver: null,
          reason: 'Loaded better-sqlite3 module does not export a Database constructor'
        }
      };
    }
    return {
      driver: ctor as SqliteDriverConstructor,
      status: {
        available: true,
        driver: 'better-sqlite3'
      }
    };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'better-sqlite3 is not installed';
    return {
      driver: null,
      status: {
        available: false,
        driver: null,
        reason: message
      }
    };
  }
}

/**
 * Checks whether the optional `better-sqlite3` runtime is available without throwing.
 */
export function detectSqliteRuntime(): SqliteRuntimeStatus {
  return loadBetterSqliteDriver().status;
}

/**
 * WAL-mode SQLite repository with cached prepared statements and schema migrations.
 */
export class SqliteStore {
  private db: SqliteDatabaseLike | null = null;
  private status: SqliteRuntimeStatus;
  private driverCtor: SqliteDriverConstructor | null;
  private readonly statementCache = new Map<string, SqliteStatementLike>();

  constructor(customDriver?: SqliteDriverConstructor) {
    if (customDriver) {
      this.driverCtor = customDriver;
      this.status = { available: true, driver: 'custom' };
    } else {
      const detected = loadBetterSqliteDriver();
      this.driverCtor = detected.driver;
      this.status = detected.status;
    }
  }

  public getStatus(): SqliteRuntimeStatus {
    return { ...this.status };
  }

  public isAvailable(): boolean {
    return this.status.available && this.db !== null;
  }

  /**
   * Opens a SQLite database in WAL mode and applies all pending schema migrations.
   * Returns runtime status without throwing when `better-sqlite3` is unavailable.
   */
  public open(dbPath: string): SqliteRuntimeStatus {
    if (!this.driverCtor) {
      return this.getStatus();
    }

    if (this.db) {
      this.close();
    }

    try {
      const database = new this.driverCtor(dbPath, { timeout: 5000 });
      database.pragma('journal_mode = WAL');
      database.pragma('synchronous = NORMAL');
      database.pragma('foreign_keys = ON');
      database.pragma('busy_timeout = 5000');

      this.db = database;
      this.statementCache.clear();
      this.applyMigrations();

      return this.getStatus();
    } catch (error: unknown) {
      const reason =
        error instanceof Error ? error.message : 'Failed to open SQLite database';
      this.db = null;
      this.status = {
        available: false,
        driver: null,
        reason
      };
      return this.getStatus();
    }
  }

  public close(): void {
    this.statementCache.clear();
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors if handle was already closed.
      }
      this.db = null;
    }
  }

  private requireDb(): SqliteDatabaseLike {
    if (!this.db) {
      throw new Error(
        this.status.reason
          ? `SQLite store unavailable: ${this.status.reason}`
          : 'SQLite store is not open'
      );
    }
    return this.db;
  }

  /**
   * Returns a cached prepared statement for the given SQL string.
   */
  public getStatement(sql: string): SqliteStatementLike {
    const cached = this.statementCache.get(sql);
    if (cached) {
      return cached;
    }
    const stmt = this.requireDb().prepare(sql);
    this.statementCache.set(sql, stmt);
    return stmt;
  }

  public run(sql: string, ...params: unknown[]): SqliteRunResult {
    return this.getStatement(sql).run(...params);
  }

  public get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.getStatement(sql).get<T>(...params);
  }

  public all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.getStatement(sql).all<T>(...params);
  }

  public transaction<T>(fn: () => T): T {
    const db = this.requireDb();
    const wrapped = db.transaction(fn);
    return wrapped() as T;
  }

  private applyMigrations(): void {
    const db = this.requireDb();
    db.exec(CORE_SCHEMA_DDL[0]);

    const appliedRows = this.all<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC'
    );
    const appliedVersions = new Set(appliedRows.map((row) => row.version));

    for (const migration of SCHEMA_MIGRATIONS) {
      if (appliedVersions.has(migration.version)) {
        continue;
      }
      this.transaction(() => {
        for (const statement of migration.sql) {
          db.exec(statement);
        }
        this.run(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
          migration.version,
          migration.name,
          Date.now()
        );
      });
    }
  }

  public upsertSong(song: SongRecord): SqliteRunResult {
    return this.run(
      `INSERT INTO songs (
        id, title, artist, album, duration_ms, file_path, local_url, codec,
        bitrate_kbps, sample_rate, bit_depth, bpm, musical_key,
        audible_start_ms, audible_end_ms, fade_out_start_ms,
        is_suspected_upscale, fingerprint, added_at, updated_at
      ) VALUES (
        @id, @title, @artist, @album, @duration_ms, @file_path, @local_url, @codec,
        @bitrate_kbps, @sample_rate, @bit_depth, @bpm, @musical_key,
        @audible_start_ms, @audible_end_ms, @fade_out_start_ms,
        @is_suspected_upscale, @fingerprint, @added_at, @updated_at
      )
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        artist = excluded.artist,
        album = excluded.album,
        duration_ms = excluded.duration_ms,
        file_path = excluded.file_path,
        local_url = excluded.local_url,
        codec = excluded.codec,
        bitrate_kbps = excluded.bitrate_kbps,
        sample_rate = excluded.sample_rate,
        bit_depth = excluded.bit_depth,
        bpm = excluded.bpm,
        musical_key = excluded.musical_key,
        audible_start_ms = excluded.audible_start_ms,
        audible_end_ms = excluded.audible_end_ms,
        fade_out_start_ms = excluded.fade_out_start_ms,
        is_suspected_upscale = excluded.is_suspected_upscale,
        fingerprint = excluded.fingerprint,
        updated_at = excluded.updated_at`,
      {
        album: null,
        duration_ms: null,
        file_path: null,
        local_url: null,
        codec: null,
        bitrate_kbps: null,
        sample_rate: null,
        bit_depth: null,
        bpm: null,
        musical_key: null,
        audible_start_ms: null,
        audible_end_ms: null,
        fade_out_start_ms: null,
        is_suspected_upscale: 0,
        fingerprint: null,
        ...song
      }
    );
  }

  public getSongById(id: string): SongRecord | undefined {
    return this.get<SongRecord>('SELECT * FROM songs WHERE id = ?', id);
  }

  public listSongs(limit = 500, offset = 0): SongRecord[] {
    return this.all<SongRecord>(
      'SELECT * FROM songs ORDER BY added_at DESC LIMIT ? OFFSET ?',
      limit,
      offset
    );
  }

  public deleteSong(id: string): SqliteRunResult {
    return this.run('DELETE FROM songs WHERE id = ?', id);
  }

  public upsertVariant(variant: VariantRecord): SqliteRunResult {
    return this.run(
      `INSERT INTO variants (
        id, song_id, file_path, local_url, format, bitrate_kbps,
        sample_rate, bit_depth, file_size_bytes, is_primary, created_at
      ) VALUES (
        @id, @song_id, @file_path, @local_url, @format, @bitrate_kbps,
        @sample_rate, @bit_depth, @file_size_bytes, @is_primary, @created_at
      )
      ON CONFLICT(id) DO UPDATE SET
        file_path = excluded.file_path,
        local_url = excluded.local_url,
        format = excluded.format,
        bitrate_kbps = excluded.bitrate_kbps,
        sample_rate = excluded.sample_rate,
        bit_depth = excluded.bit_depth,
        file_size_bytes = excluded.file_size_bytes,
        is_primary = excluded.is_primary`,
      {
        local_url: null,
        format: null,
        bitrate_kbps: null,
        sample_rate: null,
        bit_depth: null,
        file_size_bytes: null,
        is_primary: 0,
        ...variant
      }
    );
  }

  public listVariantsForSong(songId: string): VariantRecord[] {
    return this.all<VariantRecord>(
      'SELECT * FROM variants WHERE song_id = ? ORDER BY is_primary DESC, created_at ASC',
      songId
    );
  }

  public recordHistoryEvent(event: HistoryEventRecord): SqliteRunResult {
    return this.run(
      `INSERT INTO history_events (song_id, event_type, played_ms, position_ms, source, created_at)
       VALUES (@song_id, @event_type, @played_ms, @position_ms, @source, @created_at)`,
      {
        played_ms: 0,
        position_ms: 0,
        source: null,
        ...event
      }
    );
  }

  public listRecentHistory(limit = 100): HistoryEventRecord[] {
    return this.all<HistoryEventRecord>(
      'SELECT * FROM history_events ORDER BY created_at DESC LIMIT ?',
      limit
    );
  }

  public upsertSyncPeer(peer: SyncPeerRecord): SqliteRunResult {
    return this.run(
      `INSERT INTO sync_peers (
        peer_id, device_name, endpoint_url, last_sync_at, sync_cursor,
        trust_state, created_at, updated_at
      ) VALUES (
        @peer_id, @device_name, @endpoint_url, @last_sync_at, @sync_cursor,
        @trust_state, @created_at, @updated_at
      )
      ON CONFLICT(peer_id) DO UPDATE SET
        device_name = excluded.device_name,
        endpoint_url = excluded.endpoint_url,
        last_sync_at = excluded.last_sync_at,
        sync_cursor = excluded.sync_cursor,
        trust_state = excluded.trust_state,
        updated_at = excluded.updated_at`,
      {
        endpoint_url: null,
        last_sync_at: null,
        sync_cursor: null,
        trust_state: 'pending',
        ...peer
      }
    );
  }

  public listSyncPeers(): SyncPeerRecord[] {
    return this.all<SyncPeerRecord>(
      'SELECT * FROM sync_peers ORDER BY updated_at DESC'
    );
  }
}

export function createSqliteStore(customDriver?: SqliteDriverConstructor): SqliteStore {
  return new SqliteStore(customDriver);
}
