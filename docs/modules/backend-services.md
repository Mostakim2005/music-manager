# Backend Services — Deep Detail (`modules/backend-services.md`)
> Full walkthroughs, diagrams and code anchors for the local media runtime, the LAN party relay, and the music-source plugin engine. *(Index entries live in `docs/ARCHITECTURE.md`.)*

## Local Media Runtime

### Plain-English Walkthrough
Chromium cannot seek custom schemes, so a stored `local://` identity is converted to a loopback HTTP URL only at playback time. That keeps range seeking working without losing stable identity in the database, and library matching keeps working even when the port changes between launches. Cover art resolves from embedded tags first, with folder images as the fallback.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef storeNode fill:#6d28d9,stroke:#5b21b6,color:#ffffff

    A(["Stored local:// identity"]):::startNode -->|convert at load only| B[Loopback HTTP URL]:::processNode
    B -->|range request| C[Media server streams bytes]:::processNode
    C --> D([Seekable playback]):::outputNode
    E([Embedded art or folder image]):::startNode --> F[Cover resolution]:::processNode
    F --> D
    S[("Database keeps local:// form")]:::storeNode -.->|never overwritten| A

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Input]):::startNode
        L2[Teal = Conversion and Streaming]:::processNode
        L3([Green = Playable Result]):::outputNode
        L4[(Purple = Stored Identity)]:::storeNode
    end
```

### Code Anchors
* `src/renderer/utils/localMediaUrl.ts :: toPlayableMediaUrl`
* `src/renderer/utils/localMediaUrl.ts :: filePathToMediaUrl`
* `src/renderer/utils/persistedSong.ts :: minifySong`
* `src/main/modules/localMediaServer.ts :: startLocalMediaServer`
* `src/main/modules/localMediaServer.ts :: getLocalMediaBaseUrl`
* `src/main/modules/localMediaServer.ts :: registerLocalMediaIpc`
* `src/renderer/hooks/IndexDBHook.ts :: musicDB`
* `src/renderer/hooks/IndexDBHook.ts :: getMusicDBInstance`
* `src/renderer/services/osMediaSession.ts :: bindOsMediaSessionHandlers`
* `src/renderer/services/osMediaSession.ts :: updateOsMediaMetadata`
* `src/main/modules/otherApi.ts :: fetchYouTubeSuggestions`
* `src/main/modules/otherApi.ts :: initializeOtherApi`
* `src/renderer/api/search.ts :: getSearchSuggestions`
* `src/main/modules/discordRpc.ts :: resolveDiscordClientId`
* `src/main/modules/discordRpc.ts :: setDiscordClientId`
* `src/main/modules/discordRpc.ts :: initializeDiscordRpc`
* `src/main/modules/playbackStateHub.ts :: initializePlaybackStateHub`
* `src/main/modules/playbackStateHub.ts :: dispatchPlayStateUpdate`
* `src/main/modules/playbackStateHub.ts :: dispatchCurrentSongUpdate`
* `src/main/modules/remoteControl.ts :: normalizeRemoteControlConfig`
* `src/main/modules/remoteControl.ts :: isRemoteRequestAuthorized`
* `src/main/modules/remoteControl.ts :: resolveRemoteBindHost`
* `resources/html/remote-control.html :: getAuthToken`
* `resources/html/remote-control.html :: sendCommand`
* `src/main/modules/nowPlayingWebhook.ts :: broadcastNowPlayingEvent`
* `src/main/modules/nowPlayingWebhook.ts :: configureNowPlayingWebhook`
* `src/main/modules/nowPlayingWebhook.ts :: validateWebhookUrl`
* `src/main/modules/nowPlayingWebhook.ts :: initializeNowPlayingWebhook`

## LAN Party Relay

### Plain-English Walkthrough
Frames carry a kind flag and a length prefix so partial TCP reads reassemble correctly even when a frame arrives one byte at a time. Guests prove knowledge of the PIN with an HMAC proof over length-prefixed fields, which prevents field-boundary collisions. Each guest projects the host position forward instead of chasing every packet, and only hard-seeks when drift exceeds the threshold for the current play state.

```mermaid
sequenceDiagram
    participant H as Host relay
    participant G as Guest player
    participant F as Windows firewall
    H->>H: startPartyServer on party port
    H->>F: ensure allow rule
    H-->>G: share pairing PIN
    G->>H: nonce and HMAC proof
    H-->>G: paired
    H-->>G: length-prefixed state frames
    G->>G: project position and reconcile drift
```

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([Host starts party]):::startNode -->|TCP framing| B[State frames broadcast]:::processNode
    B -->|HMAC verified guest| C[Position projection]:::processNode
    C -->|drift under threshold| D([Smoothly corrected]):::outputNode
    C -->|drift over threshold| E([Hard seek]):::outputNode
    B -.->|unpaired request| X[Rejected]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Host Trigger]):::startNode
        L2[Teal = Framing and Convergence]:::processNode
        L3([Green = Corrected Playback]):::outputNode
        L4[Red = Rejected Path]:::trapNode
    end
```

### Code Anchors
* `src/main/modules/partyRelayServer.ts :: startPartyServer`
* `src/main/modules/partyRelayServer.ts :: stopPartyServer`
* `src/main/modules/partyRelayServer.ts :: initializePartyRelay`
* `src/main/modules/partyRelayServer.ts :: DEFAULT_PARTY_PORT`
* `src/main/modules/lanSync/protocol.ts :: encodeSyncFrame`
* `src/main/modules/lanSync/protocol.ts :: SyncFrameDecoder`
* `src/main/modules/lanSync/protocol.ts :: generatePairingPin`
* `src/main/modules/lanSync/protocol.ts :: generatePairingNonce`
* `src/main/modules/lanSync/protocol.ts :: computePairingHmac`
* `src/main/modules/lanSync/protocol.ts :: verifyPairingHmac`
* `src/main/modules/lanSync/protocol.ts :: computeSyncTrackFingerprint`
* `src/main/modules/lanSync/protocol.ts :: SYNC_MAX_FRAME_BYTES`
* `src/renderer/services/partyController.ts :: reconcilePartyPlayback`
* `src/renderer/services/partyController.ts :: shouldHardSeek`
* `src/renderer/services/partyController.ts :: computeTargetPlaybackPosition`
* `src/main/modules/windowsFirewall.ts :: ensureWindowsFirewallRule`
* `src/main/modules/windowsFirewall.ts :: checkWindowsFirewallRule`
* `src/main/modules/windowsFirewall.ts :: buildFirewallAllowCommand`
* `src/main/modules/windowsFirewall.ts :: escapePowerShellSingleQuoted`

## Music Source Plugin Engine

### Plain-English Walkthrough
A plugin is parsed for dialect and metadata, then executed in a dedicated worker rather than the renderer. Resolution asks each provider in order and stops at the first usable result, recording the attempt trail so the UI can explain why a fallback happened.

```mermaid
flowchart LR
    %% Color Definitions (Obsidian & GitHub compatible)
    classDef startNode fill:#1d4ed8,stroke:#1e3a8a,color:#ffffff
    classDef processNode fill:#0f766e,stroke:#115e59,color:#ffffff
    classDef outputNode fill:#15803d,stroke:#14532d,color:#ffffff
    classDef trapNode fill:#b91c1c,stroke:#7f1d1d,color:#ffffff

    A([Plugin script installed]):::startNode -->|dialect detection| B[Registered provider]:::processNode
    B -->|worker sandbox| C[Isolated execution]:::processNode
    C -->|playable URL| D([Playback ready]):::outputNode
    C -.->|throws or times out| X[Next provider in chain]:::trapNode

    subgraph Legend["Legend (Color Guide)"]
        L1([Blue = Install Trigger]):::startNode
        L2[Teal = Sandboxed Execution]:::processNode
        L3([Green = Resolved Source]):::outputNode
        L4[Red = Isolated Failure Path]:::trapNode
    end
```

### Code Anchors
* `src/renderer/services/musicSource/registry.ts :: useMusicSourceRegistry`
* `src/renderer/services/musicSource/registry.ts :: pluginToProvider`
* `src/renderer/services/musicSource/resolver.ts :: resolveSong`
* `src/renderer/services/musicSource/types.ts :: MusicSourceProvider`
* `src/renderer/services/musicSource/pluginStore.ts :: MusicSourcePluginStore`
* `src/renderer/services/musicSource/PluginSandboxRunner.ts :: PluginSandboxRunner`
* `src/renderer/services/musicSourcePluginProtocol.ts :: getPluginQuality`
* `src/main/modules/pluginMediaProxy.ts :: initPluginMediaProxy`

## Local File Playback Flow

### Plain-English Walkthrough
The stored scheme is converted at load time, the server answers range requests, and artwork resolves from embedded art first with folder images as the fallback. Because conversion happens only at playback, renaming or moving the file never corrupts the stored identity.

### Code Anchors
* `src/renderer/utils/localMediaUrl.ts :: toPlayableMediaUrl`
* `src/main/modules/localMediaServer.ts :: startLocalMediaServer`
* `src/renderer/services/audioService.ts :: getAudioElement`
* `src/renderer/utils/localMusicUtils.ts :: toSongResult`

## Song Source Resolution Flow

### Plain-English Walkthrough
The resolver asks each provider for a URL, records the reason for any failure, and returns the first success along with the attempt trail so the UI can explain fallbacks to the user.

### Code Anchors
* `src/renderer/services/musicSource/resolver.ts :: resolveSong`
* `src/renderer/services/musicSource/registry.ts :: useMusicSourceRegistry`
* `src/main/modules/youtube.ts :: getStreamUrl`
* `src/main/modules/pluginMediaProxy.ts :: initPluginMediaProxy`

## Lan Party Session Flow

### Plain-English Walkthrough
The host starts the relay and shares a six-digit PIN. A guest pairs with an HMAC proof, receives state frames, and reconciles its player using drift thresholds, so small drift is corrected by position projection and only large drift triggers a hard seek.

### Code Anchors
* `src/main/modules/partyRelayServer.ts :: startPartyServer`
* `src/main/modules/partyRelayServer.ts :: initializePartyRelay`
* `src/main/modules/lanSync/protocol.ts :: computePairingHmac`
* `src/main/modules/lanSync/protocol.ts :: verifyPairingHmac`
* `src/renderer/services/partyController.ts :: reconcilePartyPlayback`
* `src/renderer/services/partyController.ts :: shouldHardSeek`
* `src/main/modules/windowsFirewall.ts :: ensureWindowsFirewallRule`
