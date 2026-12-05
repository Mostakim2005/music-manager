# Product Intent & Feature Map (`PRODUCT.md`)
> Permanent source of truth for what the app must do and feel like, linking every active feature to its architecture flow, trap guards, and verification test. *(Implementation code anchors live in `docs/ARCHITECTURE.md`.)*

## 1. Core Vision & User Experience Intent
* **What This App Does (Plain English):** Music Manager is a local-first Windows desktop player for your own music files and their linked music videos. One song identity ties an audio file, optional video variants and lyrics together, and bundled `yt-dlp`/`ffmpeg` fetch and tag everything offline-first with no account or cloud library.
* **How It Must Feel to Use:** Instant local playback; audio, video, lyrics and the progress bar always share one clock and never disagree; no double audio ever; strong contrast in both light and dark themes; fully usable offline for local files; and no telemetry beyond a local error log.

## 2. Active Features (Do Not Break)

### Linked AV Playback
The song's audio always plays the sound while the video shows the picture muted beside it, so switching audio to video never interrupts anything.
* **User Intention (Non-Negotiable):** Audio and video must be linked, not competing. The video file carries no audio at all; the audio file is the only sound source and the master clock.
* **Visual / UI Behavior:** A bottom-left pill in the fullscreen player shows `Video • 360p` or `Audio • 128 kb/s` and toggles mode instantly with no gap.
* **Verified By:** `tests/portedAndNamidaFeatures.test.ts :: useLinkedMediaSync`

### One Play State For Every Button
Every play/pause button reflects the real audible state and controls whichever surface is actually playing.
* **User Intention (Non-Negotiable):** The button must never show paused while sound plays, and one click must stop everything (audio, video, MV drawer).
* **Visual / UI Behavior:** Identical play/pause icons on the PlayBar, fullscreen player, mini bars and stacked layout.
* **Verified By:** `tests/mediaCoordinator.test.ts :: pauseAllLocal`

### Per Song Media Reset
Pressing next or previous fully drops the old song's video, artwork and mode, so nothing carries over to the new song.
* **User Intention (Non-Negotiable):** Media is matched by song ID; a song without a video must never show the previous song's video or picture.
* **Visual / UI Behavior:** The video frame, quality selection and mode pill reset the instant the track changes.
* **Verified By:** `tests/playbackController.test.ts :: playTrack`

### Per Codec Video Qualities
The video source menu lists one row per height and codec with real bitrate and a single size badge, downloads video-only files, and shows tick, delete and speed states.
* **User Intention (Non-Negotiable):** Size appears once per row; codec is visible so variants can be chosen; finished downloads get a green tick and a delete button; the audio row shows its real bitrate.
* **Visual / UI Behavior:** "Video Source & Media" dialog → Qualities tab, with rows like `1080p | mp4 • av01 • 2500 kb/s | 45.2 MB`.
* **Verified By:** `tests/videoQualityHelpers.test.ts :: formatQualityRow`

### Synced Lyrics With Responsive Layout
Lyrics and the Up Next Queue share a 50/50 side column on wide windows (>=960px), or collapse to a scrollable click-to-seek strip under the artwork when narrow, with each line's start time visible.
* **User Intention (Non-Negotiable):** The lyric column must never drop broken below the player; the current line appears exactly once; clicking a line seeks; `mm:ss,ms` start times stay visible; switching between Lyrics and Queue never interrupts playback.
* **Visual / UI Behavior:** 50/50 desktop split at >=960px (track header, baked-glow artwork and waveform transport on the left; segmented Lyrics/Queue pane on the right); below 960px a three-line strip under the artwork. Per-line timestamps toggle in lyric settings.
* **Verified By:** `tests/portedAndNamidaFeatures.test.ts :: getWordFillProgress`

### Edit LRC Editor
"Edit LRC" opens the raw LRC with millisecond timestamps, per-line ±0.1s nudges and live playback following, and applies edits to the player instantly.
* **User Intention (Non-Negotiable):** The user must be able to fix mismatched auto-found lyrics while watching the times change live, and see the first lyric's start time next to the seek bar.
* **Visual / UI Behavior:** Button at the bottom of the lyric section; editor rows show `[mm:ss.xxx]` timestamps with nudge buttons and preview-seek.
* **Verified By:** `tests/lrcSyncHelpers.test.ts :: nudgeTimestamp`

### Lyric Timing Offset Control
A uniform-sized minus, reset and plus control with manual ±seconds input shifts lyrics live and remembers the value per song.
* **User Intention (Non-Negotiable):** All controls one size, a proper reset icon rather than a clickable label, and a manual input where `0.1` means 0.1 s and `1` means 1 s, positive or negative.
* **Visual / UI Behavior:** Bottom-right of the lyric area; the offset is remembered per song.
* **Verified By:** `tests/listeningStatsAndLrcSync.test.ts :: formatLrcTimestamp`

### Lyric Search Match Badges
Online lyric search shows every candidate with length-match and start-offset badges so the user can pick the version closest to their file.
* **User Intention (Non-Negotiable):** Never silently trust one match; show `length ✓` or `Δ ±Xs` versus the file, plus where the lyrics start.
* **Visual / UI Behavior:** "Lyric Matches" picker in the track editor after a fetch.
* **Verified By:** `tests/multiProviderLyrics.test.ts :: scoreLyricMatch`

### Audio Video Length Mismatch Warning
A glass banner warns when the linked video and the audio file have different lengths, which means they are different versions.
* **User Intention (Non-Negotiable):** Quality may differ but length must roughly match; a mismatch means lyric sync will suffer, so say so.
* **Visual / UI Behavior:** Top-center glassmorphism banner in the fullscreen player; auto-hides after a few seconds.
* **Verified By:** `tests/portedAndNamidaFeatures.test.ts :: useLinkedMediaSync`

### Save To Disk Batches
Save Audio, Save Video and Save Lyrics offer checkboxes for one-shot batch saving, persistent green "Saved" ticks, and duplicate prevention.
* **User Intention (Non-Negotiable):** The user must see what was saved and at which quality, never accidentally save the same item twice, and never wonder whether a save was cancelled.
* **Visual / UI Behavior:** "Save to Disk" dialog with per-row checkboxes, `Saved • 480p` ticks, a "Save Selected" button and an "n saved" summary chip.
* **Verified By:** `tests/videoQualityHelpers.test.ts :: isHeightDownloaded`

### In Player Metadata Editor
The "Edit Metadata, Artwork & Filename" editor is reachable from inside the player, not only from the local music list.
* **User Intention (Non-Negotiable):** Editing tags, artwork, filename and lyrics must not require going back to the library view; for songs without lyrics the editor can add or search them.
* **Visual / UI Behavior:** Edit button on the PlayBar and in the fullscreen control strip; opens the same editor as the list's edit button.
* **Verified By:** `tests/tagAndMetadataManager.test.ts :: library:export-m3u8`

### Unified Song Library
Dexie v4 unifies audio, video and lyric variants with multi-queue snapshots, rule-based smart playlists, a folder browser, ratings, moods, tags, excluded subfolders, minimum-duration filtering and artist split exceptions.
* **User Intention (Non-Negotiable):** Each song keeps one canonical identity across variants; queue clears are undoable and queues save across sessions; combined artist names (`Tyler, The Creator`, `Earth, Wind & Fire`, user allowlist) are never falsely split.
* **Visual / UI Behavior:** Local Music page offers `All Tracks`, `Folders` and `Smart Playlists` tabs, quick queue actions (`Play Next`, `Add to Queue`), a Rating/Mood/Tag editor modal, Folder Manager controls (exclusions, minimum duration, artist allowlist), and a PlayingListDrawer with Saved Queues and an Undo Clear banner.
* **Verified By:** `tests/lateralLibrary.test.ts :: parseMultiArtists`

### Player Look And Feel
A polished Namida-inspired player: `Lexend Deca` typography, a dynamic artwork color engine with 5-level Pitch Black mode, Material 3 pill-thumb sliders, 20px settings cards, 50/50 widescreen and stacked layouts, pre-baked 64x64 artwork glow, a WebGL2 ambient shader canvas, frosted glass playbar, hover-reveal floating lyrics, 2x2 collage cards, 3-row track tiles, karaoke word fill, a Dexie-cached acoustic waveform seekbar with seek-poke pulse, and Windows SMTC media controls.
* **User Intention (Non-Negotiable):** Clean visual hierarchy, proportional spacing, strong contrast in both themes while preserving monochrome covers without false oversaturation, 5-level Pitch Black scaling to pure AMOLED `#000`, real acoustic waveform bars for local files, and native Windows media-key and lock-screen controls.
* **Visual / UI Behavior:** 50/50 widescreen or stacked fullscreen layouts with pre-baked 64x64 artwork glow and play/pause artwork scaling; dynamic theme tokens (`--namida-seed`, `--namida-pitch-level`, `--namida-radius-mult`) driving Naive UI overrides, 47%-tinted icons and 20px settings cards; frosted glass PlayBar; 2x2 collage cards; 3-row local track tiles; interactive 140-bar waveform seekbar with 54%-width bars and a seek-poke spring pulse.
* **Verified By:** `tests/namidaTheme.test.ts :: computeNamidaCssVars`

### Audio Enhancements
10-band graphic EQ plus AutoEQ parametric filters, Preamp gain, Mono downmix, pitch-preserving playback rate, gapless next-track pre-buffering, equal-power crossfade, skip-silence, A-B loop repeat and per-track bookmarks.
* **User Intention (Non-Negotiable):** Audiophile DSP controls (AutoEQ `.txt` import, Preamp, Mono, `preservesPitch`, gapless warm standby) live cleanly inside the audio graph without duplicating a media-element source or breaking play/pause responsiveness.
* **Visual / UI Behavior:** Advanced controls popover, an EQ modal (Preamp slider, Mono and Preserve-Pitch switches, AutoEQ `.txt` upload/paste drawer, active parametric filter readout), Playback settings toggles, and an A-B pill on the PlayBar.
* **Verified By:** `tests/audioDspGraph.test.ts :: createMediaElementSource`

### Library Backup And Stats
Export and restore M3U8 playlists and JSON library snapshots, plus configurable listen-threshold scrobbling and per-entry history deletion.
* **User Intention (Non-Negotiable):** The library must survive reinstalls; stats stay local with no telemetry; quick skips never pollute play counts; and accidental plays can be deleted individually.
* **Visual / UI Behavior:** "M3U8 / Backup" toolbar menu in Local Music; a stats modal from the PlayBar with `Min Sec` / `Min %` scrobble threshold controls and delete buttons on Top Tracks and Recent History rows.
* **Verified By:** `tests/tagAndMetadataManager.test.ts :: library:import-backup-json`

### Power UX Seekbar Markers And Command Palette
Waveform seekbar overlays (A-B loop spans and ticks, clickable bookmarks, SponsorBlock segments, YouTube chapters), live all-tabs settings search, a native `<dialog>` `Ctrl+K` Command Palette with lyric-snippet matching, and Live Audio Signal Path diagnostics.
* **User Intention (Non-Negotiable):** Power users can jump anywhere via `Ctrl+K` (including searching lyrics), filter every settings tab simultaneously, see A-B loop, bookmark and SponsorBlock markers directly on the waveform, optionally auto-skip non-music YouTube segments, and inspect the live DSP signal path at a glance.
* **Visual / UI Behavior:** Translucent A-B loop span with `A`/`B` ticks, amber bookmark pins and colour-coded SponsorBlock/chapter bars on the waveform seekbar; a header search input in Settings revealing all matching items across tabs; a native top-layer `<dialog>` `Ctrl+K` palette; and a Live Audio Signal Path badge chain in the diagnostics modal.
* **Verified By:** `tests/powerUxAndMarkers.test.ts :: findActiveSkipSegment`

### Local Media Backend
Local files stream through a loopback HTTP range server with cover extraction and background scanning, alongside native OS notifications, configurable Discord Rich Presence, hybrid local plus HTTPS YouTube search suggestions, and an opt-in token-gated LAN remote control.
* **User Intention (Non-Negotiable):** Seeking must work on every local format, library identity must survive renames, and any LAN-exposed control surface must stay authenticated and loopback-bound by default.
* **Visual / UI Behavior:** Instant seek on local files, cover art from embedded art or folder images, merged local+online search suggestions, and a separate `resources/html/remote-control.html` page for authorised LAN devices.
* **Verified By:** `tests/portedAndNamidaFeatures.test.ts :: bindOsMediaSessionHandlers`

### Namida Text Normalization And Repair
Namida-ported text normalization, non-destructive backup merging and fuzzy relocation of missing tracks, plus algorithmic Hangul romanization.
* **User Intention (Non-Negotiable):** Library import and export must resolve fuzzy titles and moved files without mangling accents, full-width characters, confusables or Korean text.
* **Visual / UI Behavior:** Missing tracks re-link after a folder move; merged backups keep every variant, tag and play count; Korean titles display romanized.
* **Verified By:** `tests/namidaPhaseAUtils.test.ts :: relocateMissingTracks`

### Lossless Audio Tooling
Lossless ffmpeg clip and trim operations with silence detection, PCM waveform peak extraction, pure-TypeScript FFT spectral analysis for fake-lossless detection, and rhythm/BPM estimation.
* **User Intention (Non-Negotiable):** Audio editing must never re-encode lossless files when a stream copy is possible, and quality auditing must work without adding native binary dependencies.
* **Visual / UI Behavior:** Lossless clip exports, real seekbar waveforms, a quality indicator flagging a cutoff frequency (full-band versus a ~14 kHz MP3 transcode), and BPM metadata on local tracks.
* **Verified By:** `tests/audioAnalysisTools.test.ts :: analyzeLosslessIntegrity`

### Multi Provider Lyric Fetching
Fetches and ranks lyric candidates across multiple providers with SHA-256 content fingerprinting and instrumental detection.
* **User Intention (Non-Negotiable):** Never accept the first lyric result blindly; dedupe identical lyrics regardless of timestamps, casing or tags, and prefer synced over plain-only text.
* **Visual / UI Behavior:** Candidate list with metadata, duration and offset badges, and a dedupe that collapses identical lyric bodies.
* **Verified By:** `tests/multiProviderLyrics.test.ts :: isLikelyInstrumental`

### Per Device EQ Profiles
Saves and automatically re-applies a full EQ and DSP profile whenever the audio output device changes.
* **User Intention (Non-Negotiable):** Headphones and speakers need different correction; switching devices must restore the right profile automatically instead of re-tuning by hand.
* **Visual / UI Behavior:** Device-aware AutoEQ preset auto-switching on audio device change, with save, list, update and delete per device.
* **Verified By:** `tests/namidaPhaseA3.test.ts :: applyProfileForOutputDevice`

### Now Playing Webhook
Broadcasts the current track to a user-configured webhook URL after URL validation.
* **User Intention (Non-Negotiable):** External tools (stream overlays, automation) should react to track changes, and the URL must be validated so the app never posts to an unsafe target.
* **Visual / UI Behavior:** Settings field for the webhook URL with validation feedback; broadcasts fire on track change.
* **Verified By:** `tests/portedAndNamidaFeatures.test.ts :: bindOsMediaSessionHandlers`

### Listening History Ledger
Day-bucketed Dexie listening history with heatmap and top-track analytics, 30-second deduplication, and ingestion of external history exports from Spotify, Apple Music, Last.fm, ListenBrainz and YouTube Music.
* **User Intention (Non-Negotiable):** Persistent granular daily play logs, a seamless migration path off major streaming platforms, and no duplicate entries from repeated resume events.
* **Visual / UI Behavior:** Date-grouped playback timeline, a heatmap view, and a single-dialog multi-format history import with preview.
* **Verified By:** `tests/historyImporter.test.ts :: parseExternalHistoryJson`

### Lan Listening Party
Low-latency LAN listening party with 5-byte length-prefixed TCP framing, HMAC-SHA256 PIN pairing and drift convergence, plus a Windows Firewall rule helper.
* **User Intention (Non-Negotiable):** Synchronised multi-room listening on the local network with no cloud dependency, and pairing that cannot be joined without the PIN.
* **Visual / UI Behavior:** Broadcast/join interface with automatic firewall configuration and automatic playback drift correction.
* **Verified By:** `tests/lanSyncAndParty.test.ts :: computePairingHmac`

### Sqlite Persistence Store
WAL-mode SQLite repository abstraction with cached prepared statements, versioned schema migrations and a graceful no-driver fallback.
* **User Intention (Non-Negotiable):** High-performance persistent storage for large libraries that degrades gracefully when the native driver is unavailable, and never corrupts an existing database on upgrade.
* **Visual / UI Behavior:** Invisible to the user; surfaces as runtime status and faster large-library queries.
* **Verified By:** `tests/audioAnalysisTools.test.ts :: computeMagnitudeSpectrum`

### Music Source Plugin Engine
A sandboxed plugin engine that installs external music sources, detects the MusicFree dialect, and resolves songs through an ordered fallback chain of built-in and plugin providers.
* **User Intention (Non-Negotiable):** Extra sources must be installable without rebuilding the app, and third-party plugin code must never run with full renderer privileges.
* **Visual / UI Behavior:** Source manager in Settings; playback silently falls back through the provider chain and reports which provider won.
* **Verified By:** `tests/musicSourcePlugin.test.ts :: detectMusicSourcePluginDialect`

## 3. Planned Features & App-Merge Wishlist

### Desktop GUI Verification
Run the manual desktop verification checklist against a fresh portable build, since the agent sandbox cannot launch the GUI.
* **User Intention:** Prove playback, linked video, lyric editing and save flows visually before wider use.
* **Target Integration Point:** A freshly built `npm run build:portable` artifact, exercised on a real desktop session.

### Smaller Portable Through Pruning
Reduce `app.asar` weight by proving duplicate or unused dependencies unreferenced before removing them.
* **User Intention:** A leaner download without losing functionality.
* **Target Integration Point:** The `package.json` production dependency tree, verified against real importers.

### Installer Verification On Real Machine
Install and uninstall the NSIS setup once on a real machine to confirm shortcuts and clean removal.
* **User Intention:** Portable stays the default; the installer is optional convenience and must cleanly uninstall.
* **Target Integration Point:** The `-Setup.exe` asset attached to a cloud release.

### Backfill Earlier Release Tags
Optionally backfill releases for earlier version tags so the Releases page shows real downloadable history.
* **User Intention:** Anyone browsing the Releases page should see a continuous, buildable history rather than a single starting point.
* **Target Integration Point:** Git tags on `main` plus the tag-triggered release workflow.

### Upstream AlgerMusicPlayer Revisit
Revisit specific upstream AlgerMusicPlayer fixes worth porting, without adopting the removed Netease cloud layer or non-English locales.
* **User Intention:** Keep useful upstream bug fixes flowing in while staying local-first and English-only.
* **Target Integration Point:** The `upstream` remote, cherry-picked per fix rather than merged wholesale.
