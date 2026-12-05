# UI & UX — Deep Detail (`modules/ui-and-ux.md`)
> Full walkthroughs, diagrams and code anchors for the lyric pipeline, the Namida theme engine, power-user seekbar overlays with the command palette, and tag/metadata IO. *(Index entries live in `docs/ARCHITECTURE.md`.)*

## Lyric Pipeline

### Plain-English Walkthrough
Each line carries a millisecond start time; the shared clock decides the active line. Raw LRC edits are parsed straight into the live arrays and persisted to tags plus a sidecar file for local tracks, and a per-song offset shifts every line at once.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef storeNode fill:#6d28d9,stroke:#5b21b6,color:#ffffff

    A(["Sidecar, embedded tag, cache or provider"]):::startNode -->|parse LRC| B[Line array with ms start times]:::processNode
    B -->|shared clock| C[Active line and word fill]:::processNode
    C --> D([Rendered lyric column or strip]):::outputNode
    B -->|per-song offset| C
    E([User edits raw LRC]):::startNode -->|apply| B
    B -->|save| S[(Tags plus sidecar file)]:::storeNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Input Trigger]):::startNode
        L2[Teal = Timing and Render Logic]:::processNode
        L3([Green = On-Screen Lyrics]):::outputNode
        L4[(Purple = Persisted Lyrics)]:::storeNode
    end
```

### Code Anchors
* `src/renderer/hooks/MusicHook.ts :: getLrcIndex`
* `src/renderer/hooks/MusicHook.ts :: setAudioTime`
* `src/renderer/hooks/MusicHook.ts :: setCorrectionTime`
* `src/renderer/hooks/MusicHook.ts :: correctionTimeMap`
* `src/renderer/utils/lyrics.ts :: formatLrcTimestamp`
* `src/renderer/utils/lyrics.ts :: formatLrcTimestampMs`
* `src/renderer/utils/lyrics.ts :: parseLrcTimestamp`
* `src/renderer/utils/lyrics.ts :: nudgeTimestamp`
* `src/renderer/utils/lyrics.ts :: getWordFillProgress`
* `src/renderer/components/lyric/MusicFull.vue :: handleApplyEditedLrc`
* `src/renderer/components/lyric/MusicFull.vue :: rawLrcString`
* `src/renderer/components/lyric/MusicFull.vue :: lineTimeLabel`
* `src/renderer/components/lyric/MusicFull.vue :: underArtworkLyricLines`
* `src/renderer/components/lyric/MusicFull.vue :: showUnderArtworkLyrics`
* `src/renderer/components/lyric/MusicFull.vue :: rightPaneTab`
* `src/renderer/components/lyric/MusicFull.vue :: onQueueDrop`
* `src/renderer/components/lyric/MusicFull.vue :: getKaraokeWordProgress`
* `src/renderer/components/common/LrcSynchronizerModal.vue :: nudgeLine`
* `src/renderer/components/common/LrcSynchronizerModal.vue :: commitTimestampEdit`
* `src/renderer/components/lyric/LyricCorrectionControl.vue :: nudge`
* `src/renderer/components/lyric/LyricCorrectionControl.vue :: applyDraft`
* `src/renderer/types/lyric.ts :: LyricConfig`

## Namida Theme Engine

### Plain-English Walkthrough
The active artwork is sampled for a seed color, with a saturation guard that keeps grayscale covers neutral and a vibrant-palette fallback if sampling is blocked. Those values become root CSS variables and Naive UI overrides, so every surface re-themes without per-component work. The artwork glow is pre-blurred once per track into a small offscreen canvas rather than applying an expensive live full-screen blur.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff

    A([Active track artwork]):::startNode -->|sample pixels| B[Seed color with saturation guard]:::processNode
    A -->|pre-blur once| G[Small baked glow canvas]:::processNode
    S([Pitch level and radius settings]):::startNode --> C[CSS variable computation]:::processNode
    B --> C
    C --> D[Root tokens plus Naive UI overrides]:::processNode
    D --> E([Every surface re-themed]):::outputNode
    G --> E

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Theme Inputs]):::startNode
        L2[Teal = Color and Token Computation]:::processNode
        L3([Green = Themed Interface]):::outputNode
    end
```

### Code Anchors
* `src/renderer/composables/useNamidaTheme.ts :: useNamidaTheme`
* `src/renderer/composables/useNamidaTheme.ts :: extractSeedRgbFromUrl`
* `src/renderer/composables/useNamidaTheme.ts :: applyNamidaThemeToDocument`
* `src/renderer/utils/namidaThemeEngine.ts :: extractSeedRgbFromImageData`
* `src/renderer/utils/namidaThemeEngine.ts :: computeNamidaCssVars`
* `src/renderer/utils/namidaThemeEngine.ts :: buildNaiveThemeOverrides`
* `src/renderer/utils/linearColor.ts :: extractVibrantPalette`
* `src/renderer/utils/linearColor.ts :: applyDynamicPaletteToRoot`
* `src/renderer/composables/useBakedArtworkGlow.ts :: useBakedArtworkGlow`
* `src/renderer/composables/useBakedArtworkGlow.ts :: bakeArtworkGlow`
* `src/renderer/utils/waveformHelpers.ts :: computeSeekPokeScale`
* `src/renderer/utils/waveformHelpers.ts :: dedupeArtworkCovers`
* `src/renderer/components/namida/MultiArtworkCard.vue :: gridTiles`
* `src/renderer/components/namida/NamidaAmbientCanvas.vue :: renderLoop`
* `src/renderer/components/namida/NamidaAmbientCanvas.vue :: hexToRgbNormalized`
* `src/renderer/components/player/PlayBar.vue :: drawLiveWaveform`
* `src/renderer/components/player/NamidaStackedPlayer.vue :: currentLyricSub`
* `src/renderer/styles/namida.css :: :root`
* `src/renderer/styles/namida.css :: .n-slider`
* `src/renderer/styles/namida.css :: .namida-karaoke-word`
* `src/renderer/views/set/SettingSection.vue :: .namida-settings-card`

## Power-UX Seekbar Overlays And Command Palette

### Plain-English Walkthrough
Segment and chapter data feed the waveform overlays as marker ranges. Settings search tags every row so one query filters all tabs at once. The palette opens as a native top-layer dialog and searches actions plus lyric snippets. Scrobbling is gated behind a listen threshold so a quick skip never inflates play counts.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff

    SB([SponsorBlock and chapters]):::startNode --> W[Waveform marker overlays]:::processNode
    AS([Audio clock and DSP info]):::startNode --> W
    AS --> D[Live signal path diagnostics]:::processNode
    K([Ctrl+K pressed]):::startNode --> P[Native dialog palette]:::processNode
    P --> R([Action or lyric snippet result]):::outputNode
    W --> O([Clickable seek targets]):::outputNode
    D --> O

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Trigger]):::startNode
        L2[Teal = Overlay and Search Logic]:::processNode
        L3([Green = Interactive Result]):::outputNode
    end
```

### Code Anchors
* `src/renderer/services/sponsorBlockService.ts :: fetchSponsorBlockSegments`
* `src/renderer/services/sponsorBlockService.ts :: parseChaptersFromDescription`
* `src/renderer/services/sponsorBlockService.ts :: findActiveSkipSegment`
* `src/renderer/components/namida/NamidaWaveformSeekbar.vue :: abLoopOverlay`
* `src/renderer/components/namida/NamidaWaveformSeekbar.vue :: renderedBookmarks`
* `src/renderer/components/namida/NamidaWaveformSeekbar.vue :: renderedSegments`
* `src/renderer/components/namida/NamidaWaveformSeekbar.vue :: triggerPoke`
* `src/renderer/views/set/keys.ts :: SETTINGS_SEARCH_KEY`
* `src/renderer/views/set/index.vue :: settingsSearchQuery`
* `src/renderer/views/set/index.vue :: isSearchingSettings`
* `src/renderer/views/set/SettingItem.vue :: matchesSearch`
* `src/renderer/utils/commandPaletteHelpers.ts :: searchCommandPaletteItems`
* `src/renderer/utils/commandPaletteHelpers.ts :: extractLyricSnippet`
* `src/renderer/components/namida/CommandPalette.vue :: openPalette`
* `src/renderer/components/namida/CommandPalette.vue :: executeItem`
* `src/renderer/components/namida/CommandPalette.vue :: .namida-command-dialog`
* `src/renderer/components/player/DiagnosticsModal.vue :: refreshSignalPath`
* `src/renderer/services/audioService.ts :: getSignalPathInfo`
* `src/renderer/services/listeningStatsService.ts :: shouldRecordPlayThreshold`
* `src/renderer/components/player/ListeningStatsModal.vue :: saveThresholdConfig`

## Tag Metadata And Lyric IO

### Plain-English Walkthrough
Format decides the writer: ID3 for MP3, Vorbis comments for FLAC, and ffmpeg atoms for the MP4 family. Lyric search returns candidates with duration and offset metadata so the closest version can be preferred rather than the first hit.

### Code Anchors
* `src/main/modules/tagAndMetadataManager.ts :: fetchFromITunes`
* `src/main/modules/tagAndMetadataManager.ts :: fetchFromMusicBrainz`
* `src/main/modules/tagAndMetadataManager.ts :: lrcTimeBounds`
* `src/main/modules/tagAndMetadataManager.ts :: local-music:update-tags-and-file`
* `src/main/modules/tagAndMetadataManager.ts :: library:export-m3u8`
* `src/main/modules/tagAndMetadataManager.ts :: library:import-backup-json`
* `src/renderer/hooks/useLocalTrackEditor.ts :: useLocalTrackEditor`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: handleSave`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: handleAutoFetchLyrics`

## Metadata Repair And Tag Write Flow

### Plain-English Walkthrough
Heuristics flag titles that are just the filename and artists that are missing or placeholders. A search query is built from those fragments, the accepted result is written natively into the file, and a sidecar lyric file accompanies it so external players see the same lyrics.

```mermaid
flowchart TB
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff

    A([Track selected for repair]):::startNode -->|heuristics| B{Needs repair}:::processNode
    B -->|no| X([Left untouched]):::outputNode
    B -->|yes| C[Search query from fragments]:::processNode
    C -->|provider lookup| D[Ranked candidates]:::processNode
    D -->|user accepts| E[Write native tags]:::processNode
    E --> F([File plus sidecar lyrics updated]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Trigger]):::startNode
        L2[Teal = Repair and Write Logic]:::processNode
        L3([Green = Final File State]):::outputNode
    end
```

### Code Anchors
* `src/renderer/hooks/useLocalTrackEditor.ts :: useLocalTrackEditor`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: handleAutoFetchLyrics`
* `src/main/modules/tagAndMetadataManager.ts :: local-music:update-tags-and-file`
* `src/main/modules/multiProviderLyrics.ts :: fetchMultiProviderLyrics`
