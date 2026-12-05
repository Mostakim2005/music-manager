# Playback Engine — Deep Detail (`modules/playback-engine.md`)
> Full walkthroughs, diagrams and code anchors for linked A/V playback, play-state arbitration, per-song media lifecycle and the YouTube engine. *(Index entries live in `docs/ARCHITECTURE.md`.)*

## Linked A/V Playback Engine

### Plain-English Walkthrough
Entering video mode never pauses the audio. When the video's metadata is ready it is seeked to the audio's current time and plays muted. A repeating sync tick enforces `muted = true` and `volume = 0`, applies proportional playback-rate micro-corrections for small drift, and hard-seeks only when drift exceeds the tolerance. Streams and downloads are video-only, so no duplicated audio exists anywhere in the system.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    U([User taps video pill]):::startNode -->|keeps audio playing| A[Audio element stays master clock]:::processNode
    A -->|metadata ready| V[Muted video seeks to audio time]:::processNode
    V -->|every sync tick| S{Drift check}:::processNode
    S -->|35 to 450 ms| R[Proportional rate nudge]:::processNode
    S -->|over 450 ms| H[Hard seek video]:::processNode
    R --> O([Picture and sound stay locked]):::outputNode
    H --> O
    V -.->|if it ever claimed exclusivity| G[Audio would pause]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = User Trigger]):::startNode
        L2[Teal = Sync Processing]:::processNode
        L3([Green = Locked Output]):::outputNode
        L4[Red = Guarded Failure Mode]:::trapNode
    end
```

### Code Anchors
* `src/renderer/components/lyric/MusicFull.vue :: enterVideoMode`
* `src/renderer/components/lyric/MusicFull.vue :: syncVideoSlaveState`
* `src/renderer/components/lyric/MusicFull.vue :: onVideoTimeUpdate`
* `src/renderer/components/lyric/MusicFull.vue :: checkMediaLengthMismatch`
* `src/renderer/components/lyric/MusicFull.vue :: videoPillBadge`
* `src/renderer/composables/useLinkedMediaSync.ts :: useLinkedMediaSync`
* `src/renderer/composables/useLinkedMediaSync.ts :: enforceSyncTick`
* `src/renderer/services/audioService.ts :: getAudioElement`
* `src/renderer/store/modules/playerCore.ts :: setPlaybackMode`

## Single Play-State Arbitration

### Plain-English Walkthrough
`setIsPlay` is the only writer of the play flag. Late crossfade pause events are ignored while another surface owns playback, resuming cancels pending fade-out pauses, and pausing asks the media coordinator to stop every registered element.

```mermaid
sequenceDiagram
    participant Btn as Play button
    participant PC as playerCore
    participant AS as audioService
    participant MC as mediaCoordinator
    Btn->>PC: toggle intent
    PC->>AS: play or pause
    AS-->>PC: real audio event sets isPlay
    PC->>MC: pauseAllLocal on pause
    MC-->>PC: every registered element stopped
```

### Code Anchors
* `src/renderer/store/modules/playerCore.ts :: setIsPlay`
* `src/renderer/store/modules/playerCore.ts :: handlePause`
* `src/renderer/hooks/MusicHook.ts :: setupAudioListeners`
* `src/renderer/hooks/usePlaybackControl.ts :: playMusicEvent`
* `src/renderer/services/audioService.ts :: cancelFadeTimer`
* `src/renderer/services/audioService.ts :: fadeInVolume`
* `src/renderer/services/mediaCoordinator.ts :: pauseAllLocal`
* `src/renderer/services/mediaCoordinator.ts :: toggleActiveNonAudioPlayback`
* `src/renderer/services/mediaCoordinator.ts :: initGlobalDOMListener`

## Per-Song Media Lifecycle

### Plain-English Walkthrough
`playTrack` resets playback mode on a new song ID; the fullscreen player clears its video state, the video drawer closes, and the mode pill recomputes. Stream URLs are also prefetched per song so switching to video later is instant.

### Code Anchors
* `src/renderer/services/playbackController.ts :: playTrack`
* `src/renderer/store/modules/playerCore.ts :: resetMediaStateForNewSong`
* `src/renderer/components/lyric/MusicFull.vue :: resetVideoStateForNewSong`
* `src/renderer/components/lyric/MusicFull.vue :: prefetchVideoStream`

## YouTube Engine

### Plain-English Walkthrough
Format lists come from a `yt-dlp` JSON probe and are grouped into one row per height and codec. Downloads select the exact format ID and skip the audio merge, because linked playback supplies the sound. A four-hour cache serves stream URLs, and the older mux proxy survives only as a seek fallback.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff

    Q([Song has a YouTube link]):::startNode -->|yt-dlp probe| F[Grouped height and codec rows]:::processNode
    F -->|cache stream URL| C[Four-hour URL cache]:::processNode
    C -->|play video-only| P([Muted video ready]):::outputNode
    F -->|download exact format| D([Video-only file on disk]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Trigger]):::startNode
        L2[Teal = Probe and Cache]:::processNode
        L3([Green = Playback or File Output]):::outputNode
    end
```

### Code Anchors
* `src/main/modules/youtube.ts :: getStreamUrl`
* `src/main/modules/youtube.ts :: downloadMedia`
* `src/main/modules/youtube.ts :: getYtDlpJson`
* `src/main/modules/youtube.ts :: ensureProxyServer`
* `src/main/modules/youtube.ts :: getFfmpegPath`
* `src/main/modules/youtubeFormats.ts :: mapAndGroupFormats`
* `src/main/modules/youtubeFormats.ts :: normalizeCodec`
* `src/renderer/utils/videoQualityHelpers.ts :: getUniqueVideoHeights`
* `src/renderer/utils/videoQualityHelpers.ts :: formatQualityRow`
* `src/renderer/components/player/VideoSourcePopover.vue :: downloadVideoQuality`
* `src/renderer/components/player/SaveToDiskModal.vue :: saveSelected`

## Linked Playback Session Flow

### Plain-English Walkthrough
The user presses play, the controller resolves a playable source and starts the audio, then optionally attaches the muted video and begins drift correction. Pausing at any point routes through the coordinator, so no surface keeps running after the user stops.

```mermaid
flowchart TB
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([User presses play]):::startNode -->|resolve source| B[playTrack resolves playable URL]:::processNode
    B -->|start audio| C[Audio becomes master clock]:::processNode
    C -->|video requested| D[Attach muted video]:::processNode
    D -->|sync tick| E([Locked playback]):::outputNode
    C -->|pause| F[handlePause stops every surface]:::processNode
    E -->|next track| G[Reset media state]:::processNode
    F -.->|if fade timer left alive| H[Ghost pause 200ms later]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = User Trigger]):::startNode
        L2[Teal = Playback Processing]:::processNode
        L3([Green = Settled Playback]):::outputNode
        L4[Red = Guarded Failure Mode]:::trapNode
    end
```

### Code Anchors
* `src/renderer/services/playbackController.ts :: playTrack`
* `src/renderer/store/modules/playerCore.ts :: setIsPlay`
* `src/renderer/store/modules/playerCore.ts :: handlePause`
* `src/renderer/services/audioService.ts :: prepareGaplessNext`
* `src/renderer/services/mediaCoordinator.ts :: pauseAllLocal`
* `src/renderer/store/modules/playlist.ts :: prepareGaplessNext`
