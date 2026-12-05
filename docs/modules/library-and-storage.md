# Library & Storage — Deep Detail (`modules/library-and-storage.md`)
> Full walkthroughs, diagrams and code anchors for the unified song library, SQLite persistence, the listening history ledger, text normalization and backup round-trips. *(Index entries live in `docs/ARCHITECTURE.md`.)*

## Unified Song Library

### Plain-English Walkthrough
When a file is scanned, the library tries exact path, YouTube ID, acoustic fingerprint, and a normalised `artist|title` key with a duration tolerance, then falls back to fuzzy token similarity. A new song is created only when nothing matches; every match becomes another variant of the same song. Dexie v3 added `waveforms`; Dexie v4 extends `songs` with multi-entry indexes for rating, split artists, split genres, moods and tags, and adds `queues` and `smartPlaylists` tables without rewriting the v2/v3 schemas.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef storeNode fill:#6d28d9,stroke:#5b21b6,color:#ffffff

    S([Scanner walks folders]):::startNode -->|tags extracted| N[Normalized artist and title key]:::processNode
    N --> M{Match attempt}:::processNode
    M -->|path, ytId, fingerprint| E[Exact match]:::processNode
    M -->|key plus 3s duration| E
    M -->|token similarity| F[Fuzzy candidates surfaced]:::processNode
    M -->|no match| C[Create new song]:::processNode
    E --> V[(Variant linked to song)]:::storeNode
    C --> V
    F --> U([User decides]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Ingestion Trigger]):::startNode
        L2[Teal = Identity Matching]:::processNode
        L3([Green = User Decision]):::outputNode
        L4[(Purple = Dexie Persistence)]:::storeNode
    end
```

### Code Anchors
* `src/renderer/services/songLibrary.ts :: MusicManagerLibraryDB`
* `src/renderer/services/songLibrary.ts :: getLibraryDB`
* `src/renderer/services/songLibrary.ts :: computeNormKey`
* `src/renderer/services/songLibrary.ts :: ingestLocalTrack`
* `src/renderer/services/songLibrary.ts :: saveNamedQueue`
* `src/renderer/services/songLibrary.ts :: saveSmartPlaylist`
* `src/renderer/services/songLibrary.ts :: updateSongTagsAndRating`
* `src/renderer/services/songLibrary.ts :: getSongAnnotationMap`
* `src/renderer/services/songLibrary.ts :: evaluateSmartPlaylist`
* `src/renderer/services/songLibrary.ts :: getOrComputeWaveformPeaks`
* `src/renderer/utils/localMusicUtils.ts :: DEFAULT_ARTIST_EXCEPTIONS`
* `src/renderer/utils/localMusicUtils.ts :: parseMultiArtists`
* `src/renderer/utils/localMusicUtils.ts :: parseMultiGenres`
* `src/renderer/utils/localMusicUtils.ts :: setArtistSplitExceptions`
* `src/main/modules/localMusicScanner.ts :: scanMusicFilesWithStats`
* `src/main/modules/localMusicScanner.ts :: parseMetadata`
* `src/renderer/store/modules/localMusic.ts :: visibleMusicList`
* `src/renderer/store/modules/localMusic.ts :: excludedFolders`
* `src/renderer/store/modules/localMusic.ts :: minDurationSec`
* `src/renderer/store/modules/playlist.ts :: addToQueueEnd`
* `src/renderer/store/modules/playlist.ts :: undoClearPlayAll`
* `src/main/modules/audioFingerprint.ts :: computeAudioFingerprint`
* `src/main/modules/audioFingerprint.ts :: computeWaveformPeaks`
* `src/main/modules/audioFingerprint.ts :: computePeaksFromPcm`
* `src/renderer/views/local-music/index.vue :: refreshPlayCounts`
* `src/renderer/views/local-music/LocalTrackRow.vue :: playCountValue`
* `src/renderer/components/player/PlayingListDrawer.vue :: handleUndoClear`

## SQLite Persistence Store

### Plain-English Walkthrough
On open, the store detects whether a SQLite driver is available, enables WAL journaling, and applies only the migrations the database has not yet recorded. Prepared statements are cached per SQL string so repeated queries skip re-parsing.

```mermaid
flowchart TB
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([Store created]):::startNode -->|detect driver| B{Driver available}:::processNode
    B -->|yes| C[Open database and set WAL]:::processNode
    B -->|no| D["Report unavailable, keep app running"]:::trapNode
    C -->|read applied versions| E[Apply pending migrations only]:::processNode
    E --> F[(Cached prepared statements)]:::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Startup Trigger]):::startNode
        L2[Teal = Driver and Migration Logic]:::processNode
        L3([Green = Ready Store]):::outputNode
        L4[Red = Graceful Degradation]:::trapNode
    end
```

### Code Anchors
* `src/main/modules/sqliteStore.ts :: SqliteStore`
* `src/main/modules/sqliteStore.ts :: createSqliteStore`
* `src/main/modules/sqliteStore.ts :: detectSqliteRuntime`
* `src/main/modules/sqliteStore.ts :: SCHEMA_VERSION`
* `src/main/modules/sqliteStore.ts :: CORE_SCHEMA_DDL`
* `src/main/modules/sqliteStore.ts :: SCHEMA_MIGRATIONS`
* `src/main/modules/sqliteStore.ts :: journal_mode = WAL`

## Listening History Ledger

### Plain-English Walkthrough
Every qualifying play is normalised into a day bucket and rejected if the same track was recorded inside the dedupe window. Importers detect the export format, normalise every row into that same shape, and bulk-insert in chunks so a large export cannot stall the UI.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef storeNode fill:#6d28d9,stroke:#5b21b6,color:#ffffff

    P([Playback threshold met]):::startNode -->|normalize event| N[Day bucket and track key]:::processNode
    N -->|dedupe window check| D{Already recorded}:::processNode
    D -->|yes| X([Skipped]):::outputNode
    D -->|no| W[(Ledger row written)]:::storeNode
    W --> Q["Range, top-track, lost-memory, heatmap queries"]:::processNode
    Q --> O([Heatmap and stats views]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Playback Trigger]):::startNode
        L2[Teal = Normalization and Dedupe]:::processNode
        L3([Green = Query Output]):::outputNode
        L4[(Purple = Dexie Ledger)]:::storeNode
    end
```

### Code Anchors
* `src/renderer/services/historyLedgerService.ts :: MusicManagerHistoryLedgerDB`
* `src/renderer/services/historyLedgerService.ts :: getHistoryLedgerDB`
* `src/renderer/services/historyLedgerService.ts :: recordHistoryEvent`
* `src/renderer/services/historyLedgerService.ts :: importHistoryEventsBatch`
* `src/renderer/services/historyLedgerService.ts :: getHistoryByDateRange`
* `src/renderer/services/historyLedgerService.ts :: getTopTracksInRange`
* `src/renderer/services/historyLedgerService.ts :: getLostMemories`
* `src/renderer/services/historyLedgerService.ts :: getDailyHeatmapCounts`
* `src/renderer/services/historyLedgerService.ts :: toDayEpoch`
* `src/renderer/services/historyLedgerService.ts :: buildHistoryTrackKey`
* `src/renderer/services/listeningStatsService.ts :: shouldRecordPlayThreshold`
* `src/renderer/services/listeningStatsService.ts :: removeScrobbleEntry`
* `src/renderer/services/listeningStatsService.ts :: removeTrackStat`

## Text Normalization And Matching

### Plain-English Walkthrough
Track titles are folded into a canonical search key before any comparison, so accent and full-width differences never cause a false mismatch. Relocation pairs a missing record with a candidate only inside the duration tolerance, enforcing a one-to-one match so one file cannot satisfy several records.

### Code Anchors
* `src/shared/stringCleanUtils.ts :: foldConfusables`
* `src/shared/stringCleanUtils.ts :: stripDiacritics`
* `src/shared/stringCleanUtils.ts :: normalizeString`
* `src/shared/stringCleanUtils.ts :: cleanTrackTitle`
* `src/shared/stringCleanUtils.ts :: buildSearchKey`
* `src/shared/missingTrackMatcher.ts :: relocateMissingTracks`
* `src/shared/missingTrackMatcher.ts :: mergeLibraryBackups`
* `src/shared/romanizerExtra.ts :: romanizeHangul`
* `src/shared/transliteration.ts :: detectScriptAndRomanize`
* `src/shared/transliteration.ts :: generateRomanizedLyricLrc`

## History Import And Ledger Flow

### Plain-English Walkthrough
The user picks a file, the main process parses and detects the platform, the batch is normalised and deduplicated, and the renderer refreshes its heatmap and summary queries.

```mermaid
sequenceDiagram
    participant U as User
    participant M as historyImporter
    participant L as historyLedgerService
    participant V as Heatmap and stats views
    U->>M: choose export file
    M->>M: detectHistoryFormat
    M->>M: parseExternalHistoryJson
    M->>L: importHistoryEventsBatch
    L->>L: normalize and dedupe
    L-->>V: ledger updated
    V-->>U: refreshed heatmap and top tracks
```

### Code Anchors
* `src/main/modules/historyImporter.ts :: detectHistoryFormat`
* `src/main/modules/historyImporter.ts :: parseExternalHistoryJson`
* `src/main/modules/historyImporter.ts :: initializeHistoryImporter`
* `src/main/modules/historyImporter.ts :: MAX_HISTORY_JSON_BYTES`

## Library Backup Roundtrip Flow

### Plain-English Walkthrough
Export writes the current selection or a full snapshot. Import parses it, keeps the larger play count per track, unions tags and moods, and preserves any non-empty existing link instead of overwriting it, so restoring an old backup can never destroy newer local work.

### Code Anchors
* `src/main/modules/tagAndMetadataManager.ts :: library:export-m3u8`
* `src/main/modules/tagAndMetadataManager.ts :: library:import-backup-json`
* `src/shared/missingTrackMatcher.ts :: mergeLibraryBackups`
* `src/renderer/services/songLibrary.ts :: saveNamedQueue`
* `src/renderer/services/songLibrary.ts :: saveSmartPlaylist`
