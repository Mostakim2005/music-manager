# System Architecture & Visual Flows (`ARCHITECTURE.md`)
> Single living visual map of how the app works, why we chose each tool, the canonical index to every subsystem and flow, and safe extension recipes. *(Build and test commands live in root `AGENTS.md`; deep per-subsystem detail lives in `docs/modules/`.)*

## 1. High-Level Visual System Map
* **Plain-English Overview:** The Vue renderer owns everything the user sees and every queue, lyric and theme decision. It talks to the Electron main process through a narrow allowlisted IPC bridge, and the main process owns the disk: probing and downloading media with bundled `yt-dlp`/`ffmpeg`, writing native tags, and streaming local files back over a loopback HTTP range server. Persistence is split by purpose — Dexie in the renderer for the song library and history, WAL-mode SQLite in main for bulk library records.

```mermaid
flowchart TB
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef storeNode fill:#6d28d9,stroke:#5b21b6,color:#ffffff

    UI(["Renderer: Vue 3 views, stores, components"]):::startNode -->|user action| SVC["Renderer services: playback, DSP, library, theme"]:::processNode
    SVC -->|allowlisted IPC via preload bridge| MAIN["Main process modules: youtube, tagging, media server"]:::processNode
    MAIN -->|spawns bundled binaries| BIN[("resources/bin: yt-dlp.exe, ffmpeg.exe")]:::storeNode
    MAIN -->|loopback HTTP range stream| SVC
    SVC -->|Dexie v4 IndexedDB| DEX[("songs, variants, queues, waveforms, history")]:::storeNode
    MAIN -->|WAL-mode SQLite| SQL[(song and variant records)]:::storeNode
    SVC -->|CSS variables and Naive UI overrides| UI

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = User Interface / Entry]):::startNode
        L2[Teal = Processing Layer]:::processNode
        L3[(Green = Rendered Output)]:::outputNode
        L4[(Purple = Persistent Storage / Binaries)]:::storeNode
    end
```

## 2. Tech Stack & Why We Chose It

| Layer | Tool / Library | Plain-English Reason Why |
| :--- | :--- | :--- |
| Desktop shell | Electron 40 | Keeps one web codebase while still giving the app tray, global media keys, SMTC and unrestricted local file access. |
| Frontend | Vue 3.5 + Vite 6 (`electron-vite`) | Reactive UI with fast rebuilds, and a single config that builds main, preload and renderer together. |
| Language | TypeScript 5.9 | Catches renderer/main contract breakage before the GUI can even be opened. |
| Component kit | Naive UI 2.43 + Tailwind 3.4 + Sass | Polished theming with utility spacing, and Sass variables the Namida theme engine can drive at runtime. |
| State | Pinia 3 (+ persisted state) | One predictable store layer that survives restarts. |
| Local library | Dexie 4 / IndexedDB | Offline-first song, variant, queue and history storage with versioned schema upgrades. |
| Bulk records | `better-sqlite3` (optional) | WAL-mode SQLite behind a driver abstraction, so large libraries stay fast and degrade gracefully without the native driver. |
| Audio engine | `HTMLAudioElement` + Web Audio | One persistent element gives one clock; Web Audio adds EQ, preamp, mono and an analyser without a second decoder. |
| Media tools | Bundled `yt-dlp` + `ffmpeg` | Zero external installs; probing, video-only download, tag writing and lossless clip all work out of the box. |
| Tagging | `node-id3`, `flac-tagger`, `music-metadata` | Native ID3v2, Vorbis and MP4 atom read/write per format instead of a lowest-common-denominator path. |
| Theming | `node-vibrant` | Extracts a palette from album art for the dynamic gradient. |
| Verification | Vitest 3 | Fast node-environment unit tests covering pure logic without booting Electron. |

## 3. Subsystem & Flow Directory
*(Every entry below is defined once — either in this file or in its `docs/modules/` page. Follow the module link for full walkthroughs, diagrams and complete code anchors.)*

### Linked AV Playback Engine
The audio element is always the master clock and only sound source; the video is muted and follows it via proportional playback-rate micro-adjustments, so the two can never drift apart audibly or visually.
* **Plain-English Walkthrough:** Entering video mode never pauses the audio. Once the video's metadata is ready it is seeked to the audio's current time and plays muted, and a repeating sync tick keeps it there — nudging the rate for small drift and hard-seeking only for large drift.
* **Module:** `docs/modules/playback-engine.md`

### Single Play State Arbitration
One boolean play state, written by one rule set, drives every button, and pausing stops every surface at once.
* **Plain-English Walkthrough:** Audio events are the only writer of the flag. Late crossfade pauses are ignored while another surface owns playback, resuming cancels pending fade-out pauses, and a pause asks the media coordinator to stop every registered element.
* **Module:** `docs/modules/playback-engine.md`

### Per Song Media Lifecycle
Video, quality and the YouTube link belong to one song ID and are fully dropped the moment the track changes.
* **Plain-English Walkthrough:** Starting a new song ID resets the playback mode; the fullscreen player clears its video state, the video drawer closes and the mode pill recomputes. Stream URLs are prefetched per song so later switching to video is instant.
* **Module:** `docs/modules/playback-engine.md`

### YouTube Engine
Bundled `yt-dlp` finds formats and downloads video-only files, while `ffmpeg` handles tag writing and the legacy stream mux fallback.
* **Plain-English Walkthrough:** Format lists come from a `yt-dlp` JSON probe and are grouped into one row per height and codec. Downloads select the exact format ID and skip the audio merge, because linked playback supplies the sound. A four-hour cache serves stream URLs.
* **Module:** `docs/modules/playback-engine.md`

### Linked Playback Session
Runs from the play click through source resolution, audio start, optional muted-video attach and sync, ending in a settled play state and a correctly reset surface on track change.
* **Plain-English Walkthrough:** The user presses play, the controller resolves a playable source and starts the audio, then optionally attaches the muted video and begins drift correction. Pausing at any point routes through the coordinator so no surface keeps running.
* **Module:** `docs/modules/playback-engine.md`

### Unified Song Library
Dexie v4 links every audio, video and lyric file to one unified song record, adding waveform cache, multi-queues, smart playlists, ratings, moods, tags, excluded folders and artist split exceptions.
* **Plain-English Walkthrough:** When a file is scanned, the library tries exact path, YouTube ID, acoustic fingerprint and a normalised artist-title key with a duration tolerance, then falls back to fuzzy token similarity. A new song is created only when nothing matches, and every match becomes another variant of the same song.
* **Module:** `docs/modules/library-and-storage.md`

### Library Ingest And Variant Matching
Takes a scanned file from disk metadata through identity matching to a stored song with a linked variant, repairable later by fingerprint or relocation.
* **Plain-English Walkthrough:** The scanner walks the folder set, extracts tags, and hands each candidate to the library which classifies it as new, exact or fuzzy. Exact matches attach a variant silently; fuzzy matches surface candidates instead of silently merging.
* **Module:** `docs/modules/library-and-storage.md`

### Sqlite Persistence Store
A WAL-mode SQLite repository with cached prepared statements, versioned schema migrations and a graceful fallback when no native driver is present.
* **Plain-English Walkthrough:** On open, the store detects whether a SQLite driver is available, enables WAL journaling, and applies only the migrations the database has not yet recorded. Prepared statements are cached per SQL string.
* **Module:** `docs/modules/library-and-storage.md`

### Listening History Ledger
A day-bucketed Dexie ledger that deduplicates plays inside a 30-second window, answers range, top-track, lost-memory and heatmap queries, and ingests five external history formats.
* **Plain-English Walkthrough:** Every qualifying play is normalised into a day bucket and rejected if the same track was already recorded inside the dedupe window. Importers detect the export format, normalise every row into that same shape, and bulk-insert in chunks.
* **Module:** `docs/modules/library-and-storage.md`

### History Import And Ledger
Reads an external export file, detects its platform format, normalises and deduplicates the events, then writes them into the day-bucketed ledger for heatmap and top-track views.
* **Plain-English Walkthrough:** The user picks a file, the main process parses and detects the platform, the batch is normalised and deduplicated, and the renderer refreshes its heatmap and summary queries.
* **Module:** `docs/modules/library-and-storage.md`

### Text Normalization And Matching
Pure shared helpers that strip diacritics, fold lookalike characters, build search keys, relocate moved or renamed tracks, and merge library backups non-destructively.
* **Plain-English Walkthrough:** Track titles are folded into a canonical search key before any comparison, so accent and full-width differences never cause a false mismatch. Relocation pairs a missing record with a candidate only inside the duration tolerance, one-to-one.
* **Module:** `docs/modules/library-and-storage.md`

### Library Backup Roundtrip
Exports playlists as M3U8 and the whole library as JSON, then restores or merges a backup without destroying newer local variants, tags or play counts.
* **Plain-English Walkthrough:** Export writes the current selection or full snapshot. Import parses it, keeps the larger play count per track, unions tags and moods, and preserves any non-empty existing link instead of overwriting it.
* **Module:** `docs/modules/library-and-storage.md`

### Web Audio DSP And Gapless Pipeline
Routes audio through one guarded `AudioDspGraph` (preamp, ten-band or AutoEQ parametric filters, mono/stereo channel mode, master gain, analyser, destination) alongside a detached standby element used for gapless pre-buffering.
* **Plain-English Walkthrough:** The primary audio element is attached to the graph once and cached, so the media source is never created twice. Importing an AutoEQ profile rebuilds the filter chain. The gapless standby element stays muted and deliberately outside both the coordinator and the graph.
* **Module:** `docs/modules/audio-dsp-and-tooling.md`

### Ffmpeg Audio Tooling
Main-process lossless audio clipping, segment removal, square thumbnails and timestamp preservation, all executed through the single resolved `ffmpeg` binary with temp-file replacement.
* **Plain-English Walkthrough:** Each operation validates its paths, writes to a temp file, and only then replaces the target so a failed run can never truncate the original. Container codecs decide whether a stream copy or a re-encode is required.
* **Module:** `docs/modules/audio-dsp-and-tooling.md`

### Audio Analysis Tools
Pure-TypeScript PCM analysis: an FFT magnitude spectrum, lossless-integrity auditing that flags band-limited upscales, and rhythm analysis producing BPM plus audible start and end bounds.
* **Plain-English Walkthrough:** PCM is decoded once, framed, and transformed. A full-band spectrum passing above the cutoff is treated as genuine lossless; a hard cutoff suggests a transcode. The same framing feeds onset detection for tempo and bounds.
* **Module:** `docs/modules/audio-dsp-and-tooling.md`

### Multi Provider Lyric Ranking
Fetches lyric candidates from multiple providers, fingerprints them by content so identical lyrics dedupe regardless of timestamps, and scores them against track metadata and duration.
* **Plain-English Walkthrough:** Each provider returns candidates; the engine fingerprints and dedupes them, discards instrumental-placeholder results, then ranks by artist and title agreement plus duration proximity, preferring synced over plain text.
* **Module:** `docs/modules/audio-dsp-and-tooling.md`

### Lyric Fetch And Rank
Goes from a track with no lyrics through multi-provider fetch, fingerprint dedupe, instrumental rejection and scoring, to a ranked candidate list the user can apply.
* **Plain-English Walkthrough:** A search is issued per provider, results are normalised and deduped, and the ranked list surfaces with length and offset badges so the closest version can be chosen.
* **Module:** `docs/modules/audio-dsp-and-tooling.md`

### Lyric Pipeline
Lyrics load from sidecar files, embedded tags, cache or online providers, render with per-line millisecond timestamps and offsets, support word-by-word fill, and can be edited live in raw LRC form.
* **Plain-English Walkthrough:** Each line carries a millisecond start time; the shared clock decides the active line. Raw LRC edits are parsed straight into the live arrays and persisted to tags plus a sidecar file for local tracks, and a per-song offset shifts every line at once.
* **Module:** `docs/modules/ui-and-ux.md`

### Namida Theme Engine
Extracts an artwork seed color without oversaturating monochrome covers, pre-bakes a small artwork glow, and drives root CSS tokens, five-level Pitch Black blending, scaled radii, the 50/50 widescreen layout and Naive UI theme overrides.
* **Plain-English Walkthrough:** The active artwork is sampled for a seed color, with a saturation guard that keeps grayscale covers neutral. Those values become CSS variables and Naive UI overrides, so every surface re-themes without per-component work.
* **Module:** `docs/modules/ui-and-ux.md`

### Power UX Seekbar Overlays And Command Palette
Connects SponsorBlock and chapter seekbar overlays, live cross-tab settings filtering, a native `<dialog>` command palette, threshold-gated scrobbling and live DSP signal-path telemetry.
* **Plain-English Walkthrough:** Segment and chapter data feed the waveform overlays as marker ranges. Settings search tags every row so one query filters all tabs. The palette opens as a native top-layer dialog and searches actions plus lyric snippets.
* **Module:** `docs/modules/ui-and-ux.md`

### Tag Metadata And Lyric IO
The main process writes native tags and sidecar lyrics per format and fetches metadata and lyrics from iTunes, MusicBrainz and LRCLIB.
* **Plain-English Walkthrough:** Format decides the writer: ID3 for MP3, Vorbis for FLAC, and ffmpeg atoms for MP4-family containers. Lyric search returns candidates with duration and offset metadata so the closest version can be preferred.
* **Module:** `docs/modules/ui-and-ux.md`

### Metadata Repair And Tag Write
Detects tracks with placeholder metadata, searches online providers, previews candidates, and writes the chosen tags and lyrics back into the file plus a sidecar.
* **Plain-English Walkthrough:** Heuristics flag titles that are just the filename or artists that are missing, a search query is built from those fragments, and the accepted result is written natively and accompanied by a sidecar lyric file.
* **Module:** `docs/modules/ui-and-ux.md`

### Local Media Runtime
Local files stream through a loopback range-capable server with cover extraction and background scanning, alongside native OS notifications, configurable Discord Rich Presence, hybrid local plus HTTPS search suggestions, an opt-in token-gated LAN remote control and a validated now-playing webhook.
* **Plain-English Walkthrough:** Chromium cannot seek custom schemes, so a stored `local://` identity is converted to a loopback HTTP URL only at playback time. That keeps range seeking working without losing stable identity in the database.
* **Module:** `docs/modules/backend-services.md`

### Local File Playback
Converts a stored local identity into a seekable loopback URL, streams byte ranges to the audio element, and resolves cover art from embedded tags or folder images.
* **Plain-English Walkthrough:** The stored scheme is converted at load time, the server answers range requests, and artwork resolves from embedded art first with folder images as the fallback.
* **Module:** `docs/modules/backend-services.md`

### Lan Party Relay
A local-network listening party relay using length-prefixed TCP frames, HMAC-SHA256 PIN pairing, host-position projection for drift convergence, and a Windows Firewall rule helper.
* **Plain-English Walkthrough:** Frames carry a kind flag and a length prefix so partial TCP reads reassemble correctly. Guests prove knowledge of the PIN with an HMAC proof, and each guest projects the host position forward instead of chasing every packet.
* **Module:** `docs/modules/backend-services.md`

### Lan Party Session
Starts a host relay, pairs guests with a six-digit PIN, streams synchronised playback state, and converges each guest's player onto the host position.
* **Plain-English Walkthrough:** The host starts the relay and shares a PIN. A guest pairs, receives state frames, and reconciles its player using drift thresholds — small drift is corrected by position projection, large drift by a hard seek.
* **Module:** `docs/modules/backend-services.md`

### Music Source Plugin Engine
Installs external music sources, detects the MusicFree plugin dialect, runs plugin code inside a worker sandbox, and resolves songs through an ordered fallback chain of built-in and plugin providers.
* **Plain-English Walkthrough:** A plugin is parsed for dialect and metadata, then executed in a dedicated worker rather than the renderer. Resolution asks each provider in order and stops at the first usable result, recording the attempt trail.
* **Module:** `docs/modules/backend-services.md`

### Song Source Resolution
Takes a song identity and walks the ordered provider chain — built-in then plugins — until a playable URL is produced, recording every failed attempt.
* **Plain-English Walkthrough:** The resolver asks each provider for a URL, records the reason for any failure, and returns the first success along with the attempt trail so the UI can explain fallbacks.
* **Module:** `docs/modules/backend-services.md`

## 4. Recipes: How to Add New Things Safely
* **Add a video format field (codec, fps, size):**
  1. Extend the format mapping in `src/main/modules/youtubeFormats.ts :: mapAndGroupFormats` and its format interface.
  2. Surface it in `src/renderer/utils/videoQualityHelpers.ts :: formatQualityRow`.
  3. Render it in `src/renderer/components/player/VideoSourcePopover.vue :: downloadVideoQuality`.
* **Add a main-process capability:**
  1. Create a module under `src/main/modules/` and register its IPC handlers in an `initialize...` function.
  2. Add the channel to the allowlists in `src/preload/index.ts :: VALID_INVOKE_CHANNELS`.
  3. Call it from a renderer service; never touch `fs` from the renderer.
* **Add a player control or toggle:**
  1. Add state and the action in `src/renderer/store/modules/playerCore.ts :: setIsPlay`.
  2. Route clicks through `src/renderer/hooks/usePlaybackControl.ts :: playMusicEvent` so play state stays single-sourced.
* **Add a lyric display option:**
  1. Add the field to `src/renderer/types/lyric.ts :: LyricConfig` and its default.
  2. Add the toggle in the lyric settings UI.
  3. Consume it in `src/renderer/components/lyric/MusicFull.vue :: rightPaneTab`.
* **Add a history import format:**
  1. Extend the format union in `src/main/modules/historyImporter.ts :: detectHistoryFormat`.
  2. Add a normaliser branch in `src/main/modules/historyImporter.ts :: parseExternalHistoryJson`.
  3. Cover it in `tests/historyImporter.test.ts :: parseExternalHistoryJson`.
* **Change the Dexie schema:** bump the version block in `src/renderer/services/songLibrary.ts :: getLibraryDB` — see `Dexie Schema Index Versioning`.
* **Update project documentation:** every doc item needs a `### [TYPE: Slug] | Aliases: ...` header with an immediate `> **1-Line Summary:**` line, `path :: symbol` anchors with no line numbers, and cross-links that resolve inside `docs/`.
