# Architectural Decisions, Waivers & Landmines (`DECISIONS_AND_TRAPS.md`)
> Records architectural pivots, intentional audit/UI waivers, who made each choice, and the index of critical engineering traps never to touch. *(Full trap rationale and protected anchors live in `docs/modules/landmines.md`; 1-line pointers live in root `AGENTS.md`.)*

## 1. Architectural Decisions, Pivots & Audit Waivers

### Linked Muted Video With Master Audio
Video mode plays the audio file as the only sound source while a muted video follows its clock, replacing the old pause-audio-play-video design that caused double audio and desync.
* **Decision Maker:** Human (user: "I want audio and video linked... download the video without its audio")
* **Options Considered:**
  * **Rejected:** Pause the audio element and let the video play its own merged audio track. This caused double audio whenever both surfaces ran, a roughly one-second gap from crossfade and stream resolution, stale late pause events flipping the button, and shared-clock drift.
  * **Chosen:** Audio stays the master clock and only sound source; the video element is muted and slave-synced with hard seeks only beyond the drift tolerance. Video-only media makes this the natural model.
* **Visual Pivot Map:**

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef failedNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff
    classDef activeNode fill:#15803d,stroke:#14532d,color:#ffffff

    subgraph Failed["Old Approach (Rejected)"]
        A1[Pause audio]:::failedNode -->|video plays own audio| A2[Double audio and one-second gap]:::failedNode
        A2 -->|competing events| A3[Button desyncs from reality]:::failedNode
    end

    subgraph Active["Current Approach (Active)"]
        B1[Audio keeps playing]:::activeNode -->|muted video joins same clock| B2["One sound, one state, no gap"]:::activeNode
    end

    subgraph Legend["Legend (Color Guide)"]
        L1[Red = Rejected Path]:::failedNode
        L2[Green = Active Path]:::activeNode
    end
```

* **Code Anchors:**
  * `src/renderer/components/lyric/MusicFull.vue :: enterVideoMode`
  * `src/renderer/components/lyric/MusicFull.vue :: syncVideoSlaveState`
  * `src/renderer/store/modules/playerCore.ts :: setPlaybackMode`

### Video Only Media By Default
Videos are streamed and downloaded without an audio track at all, since linked playback supplies the sound from the song file.
* **Decision Maker:** Human (user suggestion: "download the video without its audio (video-only)")
* **Options Considered:**
  * **Rejected:** Merged best-video plus best-audio via `yt-dlp`/`ffmpeg`, plus the ffmpeg DASH mux proxy for streaming. That duplicated audio in every file, and the proxy stream was unseekable.
  * **Chosen:** Best-video or an exact format ID with no merge; streams return the video-only URL directly, which is range-seekable. The mux proxy survives only as a legacy seek fallback.
* **Code Anchors:**
  * `src/main/modules/youtube.ts :: downloadMedia`
  * `src/main/modules/youtube.ts :: getStreamUrl`
  * `src/renderer/components/player/VideoSourcePopover.vue :: downloadVideoQuality`

### Per Song Media Reset
All media state is dropped on track change because video, artwork and quality belong to a song ID, never to the session.
* **Decision Maker:** Human (bug report: "after pressing next... the old artwork and video stay")
* **Options Considered:**
  * **Rejected:** Lazy overwriting of video state only when the new song has its own video. That left stale frames and a wrong pill whenever the next song was audio-only.
  * **Chosen:** Synchronous reset on track change plus a full local reset in the fullscreen player on song-ID change.
* **Code Anchors:**
  * `src/renderer/services/playbackController.ts :: playTrack`
  * `src/renderer/store/modules/playerCore.ts :: resetMediaStateForNewSong`
  * `src/renderer/components/lyric/MusicFull.vue :: resetVideoStateForNewSong`

### One Writer For Play State
The play flag has one writer and pause stops every surface, instead of audio, video and MV each flipping it independently.
* **Decision Maker:** Agent - Approved By Human
* **Options Considered:**
  * **Rejected:** Each media surface set the shared flag from its own events. Late crossfade pauses and video pauses overwrote each other and the button drifted from reality.
  * **Chosen:** Audio events own the flag (with guards for other surfaces), all buttons route through one toggle path, and pausing stops every registered element.
* **Code Anchors:**
  * `src/renderer/store/modules/playerCore.ts :: setIsPlay`
  * `src/renderer/store/modules/playerCore.ts :: handlePause`
  * `src/renderer/hooks/usePlaybackControl.ts :: playMusicEvent`
  * `src/renderer/services/mediaCoordinator.ts :: pauseAllLocal`

### Lazy IndexedDB Proxy
The Dexie library handle is a lazy proxy so bundled module evaluation order can never crash startup again.
* **Decision Maker:** Agent - Approved By Human
* **Options Considered:**
  * **Rejected:** A top-level awaited database handle at module root. Bundle chunk hoisting called the handle before initialization, which threw a reference error and crashed the renderer on packaged startup.
  * **Chosen:** Export a lazy proxy whose methods await an internal singleton, with guards for headless tests.
* **Code Anchors:**
  * `src/renderer/hooks/IndexDBHook.ts :: musicDB`
  * `src/renderer/hooks/IndexDBHook.ts :: getMusicDBInstance`

### Single FFmpeg Binary
Exactly one ffmpeg copy ships and one resolver points to it, cutting 79 MB from the portable build.
* **Decision Maker:** Agent - Approved By Human
* **Options Considered:**
  * **Rejected:** Let the tag manager use the `ffmpeg-static` npm copy while the YouTube module used the bundled `resources/bin` executable. Two identical 79 MB binaries shipped.
  * **Chosen:** Every caller resolves through a single resolver; the `ffmpeg-static` package was removed entirely.
* **Code Anchors:**
  * `src/main/modules/youtube.ts :: getFfmpegPath`
  * `scripts/fetch-binaries.mjs`

### English Only Source With Documented Exemptions
All source text, comments and network endpoints are English and local-first, removing legacy Chinese Kugou HTTP proxies and dead Netease API stubs, with deliberate CJK data exemptions guarded by a regression gate.
* **Decision Maker:** Human (requirement from the rebrand and audit)
* **Options Considered:**
  * **Rejected:** Blanket-delete every CJK character, or leave legacy Kugou/Netease stubs returning empty success responses. Blanket deletion destroyed the romanisation lookup tables, while legacy stubs silently dropped user actions and sent plaintext HTTP traffic to Kugou.
  * **Chosen:** Translate real source text, remove the dead Netease stubs, replace the Kugou suggestion proxy with local library matches plus HTTPS YouTube suggestions, and keep the transliteration tables, locale bundles, playlist-header matcher and font-preview sample — proven by the sweep gate.
* **Code Anchors:**
  * `.sweep-gate.mjs :: skipPrefixes`
  * `src/shared/transliteration.ts :: detectScriptAndRomanize`
  * `src/main/modules/otherApi.ts :: fetchYouTubeSuggestions`
  * `src/renderer/api/search.ts :: getSearchSuggestions`

### PolyForm Noncommercial Licensing
The project ships under PolyForm Noncommercial 1.0.0 with all upstream MIT and Apache credits kept in `THIRD_PARTY_NOTICES.md`.
* **Decision Maker:** Human (user preference)
* **Options Considered:**
  * **Rejected:** Plain MIT for everything. The user wants noncommercial terms for their own work.
  * **Chosen:** The license file is strictly PolyForm Noncommercial 1.0.0; upstream MIT portions and all bundled libraries are credited with license links in the notices file.
* **Code Anchors:**
  * `LICENSE`
  * `THIRD_PARTY_NOTICES.md :: Ships inside the app`
  * `THIRD_PARTY_NOTICES.md :: Build / test only`

### Independent Derivative Of AlgerMusicPlayer
The project is an independent derivative of AlgerMusicPlayer re-rooted into a new repository rather than a GitHub fork, keeping upstream commit ancestry and crediting YesPlayMusic ports explicitly.
* **Decision Maker:** Human
* **Options Considered:**
  * **Rejected:** Use the GitHub fork button. That ties the project permanently to upstream's network graph, makes the attribution remote writable by habit, and obscures which commits are original work.
  * **Chosen:** Re-root the history into a new repository, keep a read-only `upstream` remote strictly for reference and cherry-picks, and document the fork point plus a file-level origin map.
* **Code Anchors:**
  * `UPSTREAM.md`
  * `THIRD_PARTY_NOTICES.md :: Ships inside the app`

### Cloud Built Tag Triggered Releases
Pushing a `v*` tag triggers a cloud build that attaches both the portable `.exe` and the NSIS installer to the GitHub Release, instead of storing build artifacts locally or in git history.
* **Decision Maker:** Human (delivered; previously tracked as a wishlist item)
* **Options Considered:**
  * **Rejected:** Commit built binaries to the repository or publish only from a local desktop build. That bloats history and makes the shipped artifact unverifiable against a commit.
  * **Chosen:** The tag-triggered workflow runs the whole verification and packaging chain, then attaches self-identifying artifacts to the release. GitHub stays the single source of truth and no heavy binary ever enters git history.
* **Code Anchors:**
  * `.github/workflows/build.yml :: Standardize Self-Identifying Binary Names`
  * `package.json :: version`

### GitHub Migration Completed
The local workspace to GitHub migration completed successfully, and the one real defect it surfaced — a release cut before the rebrand commit — was fixed by re-cutting from a clean `main` rather than moving the published tag.
* **Decision Maker:** Human (audit reviewed and follow-up release authorised)
* **Options Considered:**
  * **Rejected:** Re-point the already-published tag at the rebrand commit. Anyone who had downloaded the earlier binaries would silently hold a build that no longer matched the tag, and the published digests would become wrong.
  * **Chosen:** Cut a fresh release from a clean `main`, which preserves the audit trail and puts the rebrand into the shipped binaries. Source, history, documentation, licensing and CI all landed correctly in the same migration, and no legacy content was lost — earlier documentation was archived rather than deleted.
* **Code Anchors:**
  * `UPSTREAM.md`
  * `.github/workflows/build.yml :: Standardize Self-Identifying Binary Names`

---

## 2. Do-Not-Touch Engineering Landmines (Trap Index)
*(Every trap below is defined in full — strict rule, plain-English rationale and protected code anchors — in `docs/modules/landmines.md`. The slugs in this table are the canonical cross-link targets used across `docs/` and root `AGENTS.md`.)*

| Trap Slug | One-Line Stop Sign |
| :--- | :--- |
| `TRAP: Only-One-FFmpeg-Binary` | NEVER add `ffmpeg-static` or unpack a second ffmpeg copy — it silently doubles the download by 79 MB. |
| `TRAP: Linked-Video-Never-Owns-Playback` | NEVER let the muted linked video register as an audible surface, or it pauses the audio it follows. |
| `TRAP: Audio-Is-The-Only-Master-Clock` | NEVER let the linked video unmute, claim exclusivity, or become the master clock. |
| `TRAP: Cancel-Fade-Timer-On-Resume` | NEVER resume without cancelling the pending fade-out pause, or it fires 200ms later. |
| `TRAP: Lyric-Start-Times-Are-Milliseconds` | NEVER treat a lyric `startTime` as seconds — it is milliseconds. |
| `TRAP: Store-Media-URLs-As-Local-Scheme` | NEVER persist playable HTTP URLs — keep `local://` and convert only at playback. |
| `TRAP: Dexie-Schema-Index-Versioning` | NEVER change a Dexie index without a new schema version block. |
| `TRAP: Rewrite-Catch-Comments-In-English` | NEVER machine-strip catch comments; keep the ESLint `no-empty` count at zero. |
| `TRAP: Ship-Only-En-US-Locale-Paks` | NEVER widen `build.electronLanguages` past `['en-US']`. |
| `TRAP: Sandbox-Cannot-Launch-The-GUI` | NEVER chase startup-exit behavior from the agent shell; the GUI cannot open there. |
| `TRAP: Tag-Releases-Only-From-Clean-Main` | NEVER push a `v*` tag until every intended commit is on `main`. |
| `TRAP: No-Nested-Outer-Git-Repo` | NEVER keep an outer `.git` wrapper above the app repository. |
| `TRAP: Self-Identifying-Release-Binaries` | NEVER publish generically named release binaries — state engine, version, branch, SHA and type. |
| `TRAP: Centralized-Playback-Hub-And-Security-Boundaries` | NEVER duplicate playback-state listeners, disable `webSecurity`/`sandbox`, or bind LAN control unauthenticated. |
| `TRAP: Single-MediaElementSource-Per-Element` | NEVER create a media-element source twice, or attach the gapless standby element to the graph. |
| `TRAP: Artist-Split-Allowlist-And-Memoized-Counts` | NEVER split allowlisted artists naively, or parse full stats inside per-row computeds. |
| `TRAP: Native-Dialog-Command-Palette` | NEVER add manual ARIA/focus traps to the native dialog; always reset scrobble accumulators. |
| `TRAP: Transitive-DevDependency-Advisories` | NEVER weaken the security gate below production-critical to silence dev-only advisories. |

Canonical definitions: `docs/modules/landmines.md`.
