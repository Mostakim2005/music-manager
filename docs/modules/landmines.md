# Engineering Landmines — Deep Detail (`modules/landmines.md`)
> Full rationale, strict rules and protected code anchors for every do-not-touch engineering trap. *(Index and one-line rules live in `docs/DECISIONS_AND_TRAPS.md`; 1-line pointers live in root `AGENTS.md`.)*

## Do-Not-Touch Engineering Landmines (Traps)

### Only One FFmpeg Binary
NEVER add `ffmpeg-static` or unpack a second ffmpeg copy — it silently doubles the download by 79 MB.
* **Strict Rule:** **NEVER** reintroduce `ffmpeg-static` as a dependency or add an `asarUnpack` entry for a second ffmpeg copy.
* **Why This Trap Exists (Plain English):** Both the tag writer and the video pipeline reach ffmpeg through the single resolver. A second copy is invisible at runtime — everything still works — but the shipped artifact balloons.
* **Protected Code Anchors:**
  * `src/main/modules/youtube.ts :: getFfmpegPath`
  * `scripts/fetch-binaries.mjs`

### Linked Video Never Owns Playback
NEVER let the muted linked video register as an audible surface, or it will pause the very audio it follows.
* **Strict Rule:** **NEVER** remove the muted-element skip in the media coordinator's global play listener or claim exclusivity when entering video mode.
* **Why This Trap Exists (Plain English):** The coordinator pauses every other element when one plays. The linked video plays on purpose alongside its audio; if it ever claims ownership, the audio gets paused and playback dies.
* **Protected Code Anchors:**
  * `src/renderer/services/mediaCoordinator.ts :: initGlobalDOMListener`
  * `src/renderer/services/mediaCoordinator.ts :: toggleActiveNonAudioPlayback`
  * `src/renderer/components/lyric/MusicFull.vue :: syncVideoSlaveState`

### Audio Is The Only Master Clock
NEVER allow the linked video element to unmute, claim playback exclusivity, or act as the master clock.
* **Strict Rule:** The fullscreen player's `<video>` must remain permanently muted with zero volume and slaved to the audio element.
* **Why This Trap Exists (Plain English):** Unmuting the video or letting it pause and resume the audio causes double audio, acoustic echo and broken crossfade volume transitions. Small rate micro-adjustments eliminate drift smoothly without frame stutter.
* **Protected Code Anchors:**
  * `src/renderer/composables/useLinkedMediaSync.ts :: enforceSyncTick`
  * `src/renderer/components/lyric/MusicFull.vue :: syncVideoSlaveState`

### Cancel Fade Timer On Resume
NEVER resume audio without cancelling the pending fade-out pause, or it fires 200ms later and silently stops the sound.
* **Strict Rule:** **NEVER** remove the fade-timer cancellation from the resume path.
* **Why This Trap Exists (Plain English):** A fade-out pause schedules the real pause after a 200 ms volume fade. A quick pause-then-play leaves that timer alive; without cancellation it pauses the freshly resumed audio and the button shows playing while nothing is audible.
* **Protected Code Anchors:**
  * `src/renderer/services/audioService.ts :: cancelFadeTimer`
  * `src/renderer/services/audioService.ts :: fadeInVolume`
  * `src/renderer/services/audioService.ts :: PLAY_PAUSE_FADE_DURATION`

### Lyric Start Times Are Milliseconds
NEVER treat a lyric line's `startTime` as seconds — it is milliseconds, and only the audio time array is in seconds.
* **Strict Rule:** **NEVER** serialize or compare a lyric `startTime` without dividing or multiplying by 1000 explicitly.
* **Why This Trap Exists (Plain English):** Mixing the two units once already corrupted every exported lyric file, because `mm:ss` was written from millisecond values. The parser, the editor and the exporter must all agree on the conversion.
* **Protected Code Anchors:**
  * `src/renderer/utils/lyrics.ts :: formatLrcTimestampMs`
  * `src/renderer/utils/lyrics.ts :: parseLrcTimestamp`
  * `src/renderer/components/lyric/MusicFull.vue :: handleApplyEditedLrc`

### Store Media URLs As Local Scheme
NEVER store playable HTTP URLs in the library — keep the `local://` form and convert only at playback time.
* **Strict Rule:** **NEVER** persist the output of the playback URL conversion; always store the `local://` form.
* **Why This Trap Exists (Plain English):** Local-track identity checks, variant matching and rename tracking key off the `local://` form. Loopback URLs change between launches and break matching; Chromium also cannot seek custom schemes, so conversion must happen at load time only.
* **Protected Code Anchors:**
  * `src/renderer/utils/localMediaUrl.ts :: toPlayableMediaUrl`
  * `src/renderer/utils/persistedSong.ts :: minifySong`

### Dexie Schema Index Versioning
NEVER add or change a Dexie index without bumping the schema version, or upgrades corrupt existing libraries.
* **Strict Rule:** **NEVER** alter index declarations in the library database factory without a new version block. Plain field additions are safe; index changes are not.
* **Why This Trap Exists (Plain English):** IndexedDB only rebuilds indexes during an explicit version upgrade; a silent index change makes existing libraries fail to open.
* **Protected Code Anchors:**
  * `src/renderer/services/songLibrary.ts :: getLibraryDB`
  * `src/renderer/services/songLibrary.ts :: MusicManagerLibraryDB`

### Rewrite Catch Comments In English
NEVER mechanically delete comments from `catch { // reason }` blocks — rewrite them in English instead.
* **Strict Rule:** **NEVER** run a comment-removal pass without the ESLint `no-empty` check afterwards; the count must stay at zero.
* **Why This Trap Exists (Plain English):** Deleting the comment leaves an empty catch, which trips `no-empty`, fails CI, and silently discards the reason an error is ignored. One sweep already produced thirteen such blocks.
* **Protected Code Anchors:**
  * `.sweep-gate.mjs :: skipPrefixes`
  * `eslint.config.mjs :: no-empty`

### Ship Only En US Locale Paks
NEVER add a locale to `build.electronLanguages` without also shipping its language bundle — and never ship bundles without matching paks.
* **Strict Rule:** **NEVER** widen `build.electronLanguages` past `['en-US']` unless the locale directory actually ships that locale.
* **Why This Trap Exists (Plain English):** Chromium copies one roughly 800 KB pak per listed language; 54 unused paks once added 44 MB to the artifact, and a listed-but-missing pak breaks startup strings.
* **Protected Code Anchors:**
  * `package.json :: build.electronLanguages`

### Sandbox Cannot Launch The GUI
NEVER treat "the packaged app exits instantly" as a regression in the agent sandbox — the GUI cannot open there.
* **Strict Rule:** **NEVER** chase startup-exit behavior from the agent shell; verify packaging changes by static artifact inspection instead.
* **Why This Trap Exists (Plain English):** The sandbox's Electron stub resolves the electron module to the npm stub, so the ready promise never fires and the process exits cleanly while looking broken. Real verification needs a desktop session.
* **Protected Code Anchors:**
  * `src/main/index.ts :: whenReady`
  * `src/main/modules/window.ts :: createMainWindow`

### Tag Releases Only From Clean Main
NEVER cut or push a release tag until all intended code commits are already committed to `main`.
* **Strict Rule:** **NEVER** tag a release until the commit tree on `main` is clean, verified and pushed.
* **Why This Trap Exists (Plain English):** Cloud builds are triggered by tags. In an earlier release the tag was placed hours before the rebrand commit reached `main`, so the shipped executables carried upstream identity and update URLs even though GitHub looked correct.
* **Protected Code Anchors:**
  * `.github/workflows/build.yml :: on.push.tags`
  * `package.json :: version`

### No Nested Outer Git Repo
NEVER maintain an outer `.git` wrapper around an active project clone.
* **Strict Rule:** **NEVER** initialize or leave an outer `.git` folder in a parent directory of the real application repository.
* **Why This Trap Exists (Plain English):** An outer repository scaffold traps git commands and coding agents into committing to the wrong repository and branch, obscuring the real git status. The original workspace scaffold was retired for exactly this reason.
* **Protected Code Anchors:**
  * `src/main/index.ts :: whenReady`

### Self Identifying Release Binaries
ALL release executables MUST follow the self-identifying name pattern stating engine, version, branch, short SHA and artifact type.
* **Strict Rule:** **NEVER** publish release binaries with generic names. Every artifact MUST state the engine, version, branch, short commit SHA and artifact type.
* **Why This Trap Exists (Plain English):** When parallel ports and multiple branches exist, users cannot tell which engine or branch an executable was compiled from. Self-identifying filenames eliminate that ambiguity.
* **Protected Code Anchors:**
  * `.github/workflows/build.yml :: Standardize Self-Identifying Binary Names`

### Centralized Playback Hub And Security Boundaries
NEVER register duplicate playback-state IPC listeners across modules, disable `webSecurity` or `sandbox`, or bind LAN remote control without token authentication.
* **Strict Rule:** Route all main-process playback state updates through the playback state hub, keep `webSecurity` and `sandbox` enabled in both window modules, expose only typed bridge methods and allowlisted IPC channels from preload, and default remote control to loopback with pairing-token verification mirrored in the remote-control page.
* **Why This Trap Exists (Plain English):** Scattered playback-state listeners across several modules caused out-of-order state drift; disabling `webSecurity` and `sandbox` weakened Chromium isolation; an unrestricted renderer bridge bypassed the channel allowlist; and an unauthenticated wildcard bind exposed playback controls to any LAN device.
* **Protected Code Anchors:**
  * `src/main/modules/playbackStateHub.ts :: initializePlaybackStateHub`
  * `src/main/modules/playbackStateHub.ts :: dispatchPlayStateUpdate`
  * `src/main/modules/remoteControl.ts :: isRemoteRequestAuthorized`
  * `src/main/modules/remoteControl.ts :: resolveRemoteBindHost`
  * `resources/html/remote-control.html :: getAuthToken`
  * `src/main/modules/window.ts :: createMainWindow`
  * `src/main/lyric.ts :: loadLyricWindow`
  * `src/preload/index.ts :: VALID_INVOKE_CHANNELS`

### Single MediaElementSource Per Element
NEVER call the audio-context media-element-source factory twice on the same audio element, or attach the gapless standby element to the coordinator or the audio graph.
* **Strict Rule:** Always route DSP attachment through the cached graph attach path and keep the standby element muted and detached from both the coordinator and the audio context.
* **Why This Trap Exists (Plain English):** Chromium throws an invalid-state error if a media element source is created a second time for an already-captured element, and registering the standby element with the coordinator would falsely steal playback exclusivity from the active song.
* **Protected Code Anchors:**
  * `src/renderer/services/audioDspGraph.ts :: elementSourceCache`
  * `src/renderer/services/audioDspGraph.ts :: elementContextCache`
  * `src/renderer/services/audioService.ts :: prepareGaplessNext`
  * `src/renderer/services/audioService.ts :: standbyAudio`

### Artist Split Allowlist And Memoized Counts
Mask allowlisted artist names before splitting featured artists, and never read or parse full listening stats inside per-row child computeds.
* **Strict Rule:** Run the built-in exception list plus the persisted allowlist as token masking before any regex splitting, and compute track play counts once in the parent view, passing them into each row as a prop.
* **Why This Trap Exists (Plain English):** Naive delimiter splitting turns artists like `Tyler, The Creator` or `Earth, Wind & Fire` into broken fragments, while calling the stats summary inside every row repeats full local-storage JSON parsing across hundreds of rows on every render.
* **Protected Code Anchors:**
  * `src/renderer/utils/localMusicUtils.ts :: DEFAULT_ARTIST_EXCEPTIONS`
  * `src/renderer/utils/localMusicUtils.ts :: parseMultiArtists`
  * `src/renderer/views/local-music/index.vue :: refreshPlayCounts`
  * `src/renderer/views/local-music/LocalTrackRow.vue :: playCountValue`

### Native Dialog Command Palette
Keep the command palette on a native `<dialog closedby="any">` without manual ARIA, Escape or focus-trap overrides, and always reset the scrobble accumulators on track load and stop.
* **Strict Rule:** **NEVER** add `role="dialog"`, `aria-modal`, custom Escape handlers, inert toggling or manual focus traps to the command palette; scope `display: flex` strictly to the `[open]` selector and keep `overscroll-behavior: contain` on `:modal` and `::backdrop`. Always reset the listened-seconds and scrobbled accumulators on track load and stop.
* **Why This Trap Exists (Plain English):** Setting `display: flex` directly on `<dialog>` breaks native closed hiding, and manual focus traps or Escape listeners conflict with Chromium top-layer modal semantics. Failing to reset the accumulators causes a skipped track to inherit listen time from the prior song and double-count.
* **Protected Code Anchors:**
  * `src/renderer/components/namida/CommandPalette.vue :: .namida-command-dialog`
  * `src/renderer/components/namida/CommandPalette.vue :: onDialogClick`
  * `src/renderer/services/audioService.ts :: handleListeningStatsTick`
  * `src/renderer/services/audioService.ts :: currentTrackListenedSec`
  * `src/renderer/services/audioService.ts :: currentTrackScrobbled`

### Transitive DevDependency Advisories
NEVER weaken the security gate below production-critical, and never bump Electron major just to silence an advisory during an unrelated change.
* **Strict Rule:** Keep the security stage at `npm audit --omit=dev --audit-level=critical`. Advance the pinned Electron major only in a dedicated upgrade commit with full packaging verification. The lockfile is intentionally untracked, so audit results are advisory context rather than a reproducible lock.
* **Why This Trap Exists (Plain English):** The remaining high-severity advisories are transitive toolchain dependencies (test runner, CSS tooling, lint plugin) that never ship inside the app, plus one Electron major-version advisory. Treating them as a hard failure would block every unrelated change, while silently lowering the gate would let a genuine production issue through.
* **Protected Code Anchors:**
  * `package.json :: version`
  * `.github/workflows/ci.yml`
