# Audio DSP & Tooling — Deep Detail (`modules/audio-dsp-and-tooling.md`)
> Full walkthroughs, diagrams and code anchors for the Web Audio DSP graph, gapless pre-buffering, ffmpeg audio tooling, PCM analysis and multi-provider lyric ranking. *(Index entries live in `docs/ARCHITECTURE.md`.)*

## Web Audio DSP And Gapless Pipeline

### Plain-English Walkthrough
The primary audio element is attached to the graph once and cached in weak maps, so a media element source is never created twice. Importing an EqualizerAPO or AutoEQ profile parses the preamp and filter lines and rebuilds the biquad chain. Mono downmix forces a single explicit channel count, and preserving pitch updates the vendor flags on the element. Separately, the playlist warms the next track in an isolated muted standby element that never registers with the coordinator or the graph.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    E([Primary audio element]):::startNode -->|WeakMap cached source| P[Preamp gain]:::processNode
    P -->|EQ enabled| Q[Biquad chain: 10-band or AutoEQ]:::processNode
    P -->|EQ disabled| C[Channel mode: stereo or mono]:::processNode
    Q --> C
    C --> M[Master gain plus crossfade]:::processNode
    M --> A[Analyser]:::processNode
    A --> O([AudioContext destination]):::outputNode
    N([Playlist next track]):::startNode -->|detached muted preload| S[Standby element]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Source Trigger]):::startNode
        L2[Teal = DSP Processing]:::processNode
        L3([Green = Audible Output]):::outputNode
        L4[Red = Isolated Warm Cache]:::trapNode
    end
```

### Code Anchors
* `src/renderer/services/audioDspGraph.ts :: AudioDspGraph`
* `src/renderer/services/audioDspGraph.ts :: audioDspGraph`
* `src/renderer/services/audioDspGraph.ts :: parseAutoEqProfile`
* `src/renderer/services/audioDspGraph.ts :: createDefaultEqBands`
* `src/renderer/services/audioDspGraph.ts :: elementSourceCache`
* `src/renderer/services/audioDspGraph.ts :: elementContextCache`
* `src/renderer/services/audioService.ts :: setupEQ`
* `src/renderer/services/audioService.ts :: prepareGaplessNext`
* `src/renderer/services/audioService.ts :: getSignalPathInfo`
* `src/renderer/services/audioService.ts :: setPreservesPitch`
* `src/renderer/services/audioService.ts :: setMono`
* `src/renderer/services/audioService.ts :: setPreampDb`
* `src/renderer/services/audioService.ts :: applyAutoEqText`
* `src/renderer/services/audioService.ts :: setAbLoopPointA`
* `src/renderer/services/audioService.ts :: setAbLoopPointB`
* `src/renderer/services/audioService.ts :: standbyAudio`
* `src/renderer/components/EQControl.vue :: syncFromDsp`
* `src/renderer/components/EQControl.vue :: applyPastedAutoEq`
* `src/renderer/components/EQControl.vue :: handleAutoEqFileUpload`
* `src/renderer/components/EQControl.vue :: resetParametricToGraphic`
* `src/renderer/views/set/tabs/PlaybackTab.vue :: preservesPitchEnabled`
* `src/renderer/views/set/tabs/PlaybackTab.vue :: monoAudioEnabled`
* `src/renderer/views/set/tabs/PlaybackTab.vue :: gaplessEnabled`
* `src/renderer/services/deviceEqProfiles.ts :: saveDeviceEqProfile`
* `src/renderer/services/deviceEqProfiles.ts :: getDeviceEqProfile`
* `src/renderer/services/deviceEqProfiles.ts :: applyProfileForOutputDevice`
* `src/renderer/services/deviceEqProfiles.ts :: DEVICE_EQ_PROFILES_STORAGE_KEY`

## Ffmpeg Audio Tooling

### Plain-English Walkthrough
Each operation validates its paths, writes to a temp file, and only then replaces the target, so a failed run can never truncate the original. The output container extension decides whether a stream copy is legal or a re-encode is required, which keeps lossless formats bit-exact.

```mermaid
flowchart TB
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([Clip or trim request]):::startNode -->|validate paths| B[Resolve single ffmpeg binary]:::processNode
    B -->|codec args from extension| C[Write temp output]:::processNode
    C -->|success| D[Atomically replace original]:::processNode
    D --> E([Lossless file updated]):::outputNode
    C -.->|failure| F["Temp discarded, original intact"]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = User Action]):::startNode
        L2[Teal = Lossless Processing]:::processNode
        L3([Green = Updated File]):::outputNode
        L4[Red = Safe Failure Path]:::trapNode
    end
```

### Code Anchors
* `src/main/modules/ffmpegTools.ts :: extractAudioRange`
* `src/main/modules/ffmpegTools.ts :: removeAudioSegments`
* `src/main/modules/ffmpegTools.ts :: squareThumbnailImage`
* `src/main/modules/ffmpegTools.ts :: preserveFileTimestamps`
* `src/main/modules/ffmpegTools.ts :: validateMediaFilePath`
* `src/main/modules/ffmpegTools.ts :: initializeFfmpegTools`
* `src/main/modules/youtube.ts :: getFfmpegPath`

## Audio Analysis Tools

### Plain-English Walkthrough
PCM is decoded once, framed, and transformed. A spectrum that still carries energy above the cutoff is treated as genuine lossless; a hard band limit suggests a transcode. The same framing feeds onset detection for tempo and audible start and end bounds.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff

    A([Audio file]):::startNode -->|decode PCM| B[Frame the samples]:::processNode
    B -->|FFT| C[Magnitude spectrum]:::processNode
    C -->|cutoff check| D([Lossless or upscale verdict]):::outputNode
    B -->|onset detection| E([BPM and audible bounds]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Input]):::startNode
        L2[Teal = Analysis]:::processNode
        L3([Green = Analysis Result]):::outputNode
    end
```

### Code Anchors
* `src/main/modules/audioAnalysisTools.ts :: decodePcmForAnalysis`
* `src/main/modules/audioAnalysisTools.ts :: computeMagnitudeSpectrum`
* `src/main/modules/audioAnalysisTools.ts :: analyzeLosslessIntegrity`
* `src/main/modules/audioAnalysisTools.ts :: analyzeRhythmAndBounds`
* `src/main/modules/audioAnalysisTools.ts :: auditFileLosslessIntegrity`
* `src/main/modules/audioAnalysisTools.ts :: analyzeFileRhythmAndBounds`
* `src/main/modules/audioAnalysisTools.ts :: initializeAudioAnalysisTools`

## Multi-Provider Lyric Ranking

### Plain-English Walkthrough
Each provider returns candidates; the engine fingerprints and dedupes them by content, discards instrumental placeholders, then ranks by artist and title agreement plus duration proximity, preferring synced over plain-only text.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([Track needs lyrics]):::startNode -->|query providers| B[Raw candidate pool]:::processNode
    B -->|content fingerprint| C[Deduped candidates]:::processNode
    C -->|instrumental check| D{Usable}:::processNode
    D -->|no| X([Rejected placeholder]):::trapNode
    D -->|yes| E[Score by metadata and duration]:::processNode
    E --> F([Ranked list returned]):::outputNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Trigger]):::startNode
        L2[Teal = Dedupe and Score]:::processNode
        L3([Green = Ranked Output]):::outputNode
        L4[Red = Rejected Candidate]:::trapNode
    end
```

### Code Anchors
* `src/main/modules/multiProviderLyrics.ts :: fetchMultiProviderLyrics`
* `src/main/modules/multiProviderLyrics.ts :: scoreLyricMatch`
* `src/main/modules/multiProviderLyrics.ts :: isLikelyInstrumental`
* `src/main/modules/multiProviderLyrics.ts :: computeLrcFingerprint`
* `src/main/modules/multiProviderLyrics.ts :: fetchKuGouLyrics`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: applyLyricCandidate`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: formatCandidateOffset`

## Lyric Fetch And Rank Flow

### Plain-English Walkthrough
A search is issued per provider, results are normalised and deduped, and the ranked list surfaces with length and offset badges so the user can pick the closest version instead of accepting the first hit.

### Code Anchors
* `src/main/modules/multiProviderLyrics.ts :: fetchMultiProviderLyrics`
* `src/main/modules/tagAndMetadataManager.ts :: lrcTimeBounds`
* `src/renderer/components/common/LocalTrackEditorModal.vue :: handleAutoFetchLyrics`
* `src/renderer/hooks/MusicHook.ts :: getLrcIndex`
