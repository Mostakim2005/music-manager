# Project Operating Instructions (`AGENTS.md`)
> Inherits universal operating rules, tool routing, security boundaries, and delivery workflow from global `AGENTS.md`. Do not duplicate those rules here.

## 1. Run & Recover
- **Build bundle (generates type stubs):** `npm run build` (`electron-vite build`)
- **Typecheck & tests:** `npm run typecheck && npm test`
- **Full local sweep:** `npm run test:all` (typecheck + vitest + `.sweep-gate.mjs` + i18n lint)
- **Smoke check:** `python scripts/validate-repo.py` and `npm test`.

## 2. Repository Identity & Stack
- **Project Name:** Music Manager
- **Verification Mode:** `GitHub-First (Remote Configured)` — `origin` is `Mostakim2005/music-manager`; `upstream` is read-only `algerkong/AlgerMusicPlayer` (never push to `upstream`).
- **Runtime / Stack:** Node.js 20+ (CI pins `node-version: 20`), TypeScript 5.9, Electron 40 + Vue 3.5 + Vite 6 (`electron-vite`) + Pinia 3 + Naive UI 2.43 + Tailwind 3.4 + Sass.
- **Target OS / Output:** Windows 10/11 x64 — `MusicManager-Electron-Chromium-v<Version>-branch-<BranchSlug>-<ShortSHA>-<Type>.<ext>` (portable `.exe` & NSIS installer).
- **Tools & Local Ports:** Bundled `yt-dlp` and `ffmpeg` under `resources/bin/` via `scripts/fetch-binaries.mjs` on `postinstall` (no `%LOCALAPPDATA%\SharedLibraries`). Ports: remote-control HTTP `31888` (`127.0.0.1`), LAN Listening Party relay `31890`, ephemeral local media range server.

## 3. Verification & Build Commands
*(Mirrored in `.github/workflows/ci.yml`.)*
- **Format & Lint:** `npm run lint` (`eslint ./src --fix` + `npm run lint:i18n`); `@typescript-eslint/no-empty` must stay 0.
- **Typecheck:** `npm run typecheck` (`typecheck:node` then `typecheck:web`; run `npm run build` first on fresh clone).
- **Unit Tests:** `npm test` (`vitest run`, 29 files / 253 tests).
- **English Sweep Gate:** `node .sweep-gate.mjs` (0 non-exempt CJK lines).
- **Security Scan:** `npm audit --omit=dev --audit-level=critical`.
- **Build & Packaging:** `npm run build`, `npm run build:portable`, `npm run build:installer`.
- **Structure & Doc Parity:** `python scripts/validate-repo.py`.

## 4. Repository Layout
- `.github/workflows/` — `ci.yml` (push/PR verification), `build.yml` (tag `v*` releases), `pr-check.yml` (commitlint).
- `src/main/` — Electron main process (`index.ts`, `lyric.ts`, `modules/`).
- `src/preload/` — context bridge (`window.api` allowlisted IPC).
- `src/renderer/` — Vue 3 UI (`views/`, `components/`, `stores/`, `services/`, Dexie IndexedDB).
- `src/shared/` — cross-process types, string cleaners, missing-track matcher, romanizers.
- `src/i18n/lang/` — `en-US` only (deliberate CJK exemption).
- `resources/` — icons, `html/remote-control.html`, `bin/`.
- `tests/` — Vitest unit tests (`tests/**/*.test.ts`).
- `scripts/` — build, packaging, i18n, `validate-repo.py`, `report-ci-failure.py`.
- `docs/` — Plain Markdown documentation (`PRODUCT.md`, `ARCHITECTURE.md`, `DECISIONS_AND_TRAPS.md`, `modules/`). `docs/private/` is gitignored.
- `preview/` — `preview/visual-guide.html` (HTML never lives inside `docs/`).

## 5. Critical Trap Warnings
*(Full rationale and code anchors live in `docs/DECISIONS_AND_TRAPS.md` and `docs/modules/landmines.md`.)*
- **Only One FFmpeg Binary:** Never reintroduce `ffmpeg-static`; resolve via `getFfmpegPath()`.
- **Linked Video Never Owns Playback / Audio Is Master Clock:** `<video>` is permanently muted and slaved to `<audio>`.
- **Cancel Fade Timer On Resume:** Resume must call `cancelFadeTimer()` or a ghost pause fires 200ms later.
- **Lyric Start Times Are Milliseconds:** `ILyricText.startTime` is ms; only `lrcTimeArray` is seconds.
- **Store Media URLs As Local Scheme:** Persist `local://`; convert with `toPlayableMediaUrl()` at playback only.
- **Dexie Schema Index Versioning:** Bump Dexie version block on any index change.
- **Rewrite Catch Comments In English:** Preserve `catch { // reason }` comments; keep `no-empty` at 0.
- **Ship Only `en-US` Locale Paks:** Never widen `build.electronLanguages` past `['en-US']`.
- **Sandbox Cannot Launch GUI:** Verify packaging statically in agent shell.
- **Tag Releases Only From Clean Main / No Nested Outer Git / Self-Identifying Binaries:** Keep repo unnested, `main` clean before tagging, and use full self-identifying binary filenames.
- **Centralized Playback Hub & Security Boundaries:** One hub, `webSecurity`/`sandbox` on, LAN control token-gated, DSP only via `audioDspGraph`, mask allowlisted artists, native `<dialog closedby="any">`.
- **Transitive DevDependency Advisories:** Gate `npm audit` on production `--omit=dev --audit-level=critical`.
