/**
 * Pure TypeScript port of Namida's `missing_track_matcher.dart`
 * (`relocateMissingTracks`) and `backup_controller.merge.dart`
 * (`mergeLibraryBackups`).
 *
 * Zero external dependencies; compatible with both Electron main (`tsconfig.node.json`)
 * and renderer (`tsconfig.web.json`).
 */

import { buildSearchKey, cleanTrackTitle } from './stringCleanUtils';

export interface TrackMatchRecord {
  id: string;
  path: string;
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  fileSize?: number;
  /** Non-empty value on a candidate marks it as already linked to an active track. */
  linkedTrackId?: string | null;
}

export type RelocationMatchReason =
  | 'fingerprint'
  | 'exact-filename'
  | 'metadata-and-duration'
  | 'filename-similarity';

export interface RelocationPair {
  missingId: string;
  missingPath: string;
  candidateId: string;
  candidatePath: string;
  confidence: number;
  reasons: RelocationMatchReason[];
}

export interface RelocateMissingTracksOptions {
  /** Maximum allowed duration difference in seconds (default: 3). */
  maxDurationDiffSec?: number;
  /** Minimum confidence score in [0, 1] required to accept a match (default: 0.7). */
  minConfidence?: number;
  /** Candidate paths already linked to active tracks that must not be overwritten. */
  existingLinkedPaths?: Iterable<string>;
}

export interface TrackBookmark {
  id?: string;
  timeSec: number;
  label?: string;
}

export interface BackupTrackEntry {
  id: string;
  path?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  playCount?: number;
  listenSeconds?: number;
  lastPlayedAt?: number;
  tags?: string[];
  moods?: string[];
  bookmarks?: TrackBookmark[];
  youtubeId?: string | null;
  coverPath?: string | null;
  favorite?: boolean;
  rating?: number;
  [key: string]: unknown;
}

export interface BackupPlaylistEntry {
  id: string;
  name: string;
  trackIds: string[];
  tags?: string[];
  moods?: string[];
  updatedAt?: number;
}

export interface LibraryBackup {
  version?: number;
  exportedAt?: number;
  tracks: BackupTrackEntry[];
  playlists?: BackupPlaylistEntry[];
}

export interface MergeLibraryBackupsStats {
  preservedLocalCount: number;
  addedIncomingCount: number;
  mergedCount: number;
}

export interface MergedLibraryBackup extends LibraryBackup {
  stats: MergeLibraryBackupsStats;
}

const DEFAULT_MAX_DURATION_DIFF_SEC = 3;
const DEFAULT_MIN_CONFIDENCE = 0.7;

const PATH_SEPARATOR_RE = /[\\/]+/;
const DIGITS_ONLY_RE = /^\d+$/;
const LEADING_ZEROS_RE = /^0+(?=\d)/;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/+/g, '/').trim().toLowerCase();
}

function getFilename(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function stripExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot <= 0 ? filename : filename.slice(0, dot);
}

function getParentSegments(filePath: string): string[] {
  const parts = filePath.toLowerCase().split(PATH_SEPARATOR_RE).filter(Boolean);
  if (parts.length <= 1) return [];
  return parts.slice(0, -1);
}

function countCommonParents(a: string[], b: string[]): number {
  const maxCount = Math.min(a.length, b.length);
  let fromRoot = 0;
  while (fromRoot < maxCount && a[fromRoot] === b[fromRoot]) {
    fromRoot += 1;
  }
  const maxFromEnd = maxCount - fromRoot;
  let fromEnd = 0;
  while (
    fromEnd < maxFromEnd &&
    a[a.length - 1 - fromEnd] === b[b.length - 1 - fromEnd]
  ) {
    fromEnd += 1;
  }
  return fromRoot + fromEnd;
}

function extractNumbers(stem: string): Set<string> {
  const tokens = stem.toLowerCase().split(NON_WORD_RE).filter(Boolean);
  const numbers = new Set<string>();
  for (const token of tokens) {
    if (DIGITS_ONLY_RE.test(token)) {
      numbers.add(token.replace(LEADING_ZEROS_RE, ''));
    }
  }
  return numbers;
}

function hasSameNumbers(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const n of a) {
    if (!b.has(n)) return false;
  }
  return true;
}

function tokenize(normalized: string): Set<string> {
  if (!normalized) return new Set();
  return new Set(normalized.split(' ').filter(Boolean));
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j];
  }
  return prev[n];
}

function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  const tokenScore = jaccardSimilarity(tokensA, tokensB);
  const maxLen = Math.max(a.length, b.length);
  const editScore = maxLen === 0 ? 0 : Math.max(0, 1 - levenshteinDistance(a, b) / maxLen);
  return Math.max(tokenScore, editScore * 0.65 + tokenScore * 0.35);
}

interface PreparedTrack {
  record: TrackMatchRecord;
  pathKey: string;
  filenameLower: string;
  stemKey: string;
  numbers: Set<string>;
  parents: string[];
  titleKey: string;
  artistKey: string;
  albumKey: string;
}

function prepareTrack(record: TrackMatchRecord): PreparedTrack {
  const filename = getFilename(record.path);
  const stem = stripExtension(filename);
  return {
    record,
    pathKey: normalizePathKey(record.path),
    filenameLower: filename.toLowerCase(),
    stemKey: buildSearchKey(cleanTrackTitle(stem)),
    numbers: extractNumbers(stem),
    parents: getParentSegments(record.path),
    titleKey: record.title ? buildSearchKey(cleanTrackTitle(record.title)) : '',
    artistKey: record.artist ? buildSearchKey(record.artist) : '',
    albumKey: record.album ? buildSearchKey(record.album) : ''
  };
}

interface ScoredCandidate {
  missing: PreparedTrack;
  candidate: PreparedTrack;
  confidence: number;
  commonParents: number;
  reasons: RelocationMatchReason[];
}

function scorePair(
  missing: PreparedTrack,
  candidate: PreparedTrack,
  maxDurationDiffSec: number
): ScoredCandidate | null {
  const durA = missing.record.durationSec;
  const durB = candidate.record.durationSec;
  const hasBothDurations =
    typeof durA === 'number' &&
    Number.isFinite(durA) &&
    durA > 0 &&
    typeof durB === 'number' &&
    Number.isFinite(durB) &&
    durB > 0;

  // Hard duration tolerance gate (default +-3s)
  let durationDiffSec = 0;
  if (hasBothDurations) {
    durationDiffSec = Math.abs(durA - durB);
    if (durationDiffSec > maxDurationDiffSec) {
      return null;
    }
  }

  const reasons: RelocationMatchReason[] = [];
  const exactSizeMatch =
    typeof missing.record.fileSize === 'number' &&
    missing.record.fileSize > 0 &&
    missing.record.fileSize === candidate.record.fileSize;

  const exactFilenameMatch =
    missing.filenameLower.length > 0 && missing.filenameLower === candidate.filenameLower;
  const exactStemMatch =
    missing.stemKey.length > 0 && missing.stemKey === candidate.stemKey;

  const titleSim =
    missing.titleKey && candidate.titleKey
      ? stringSimilarity(missing.titleKey, candidate.titleKey)
      : null;
  const artistSim =
    missing.artistKey && candidate.artistKey
      ? stringSimilarity(missing.artistKey, candidate.artistKey)
      : null;
  const albumSim =
    missing.albumKey && candidate.albumKey
      ? stringSimilarity(missing.albumKey, candidate.albumKey)
      : null;
  const filenameSim =
    missing.stemKey && candidate.stemKey
      ? exactStemMatch
        ? 1
        : stringSimilarity(missing.stemKey, candidate.stemKey)
      : 0;

  // Reject contradictory metadata when both title and artist are present and disagree strongly
  if (titleSim !== null && artistSim !== null && titleSim < 0.35 && artistSim < 0.35) {
    return null;
  }
  if (titleSim !== null && titleSim < 0.25 && !exactSizeMatch) {
    return null;
  }

  // Guard against numeric mismatches (e.g. "Part 1" vs "Part 2") when relying on filename similarity
  const numbersAgree = hasSameNumbers(missing.numbers, candidate.numbers);
  if (
    !numbersAgree &&
    (missing.numbers.size > 0 || candidate.numbers.size > 0) &&
    (titleSim === null || titleSim < 0.95)
  ) {
    return null;
  }

  let weightedSum = 0;
  let totalWeight = 0;

  if (titleSim !== null) {
    weightedSum += titleSim * 0.4;
    totalWeight += 0.4;
  }
  if (artistSim !== null) {
    weightedSum += artistSim * 0.22;
    totalWeight += 0.22;
  }
  if (albumSim !== null) {
    weightedSum += albumSim * 0.1;
    totalWeight += 0.1;
  }
  if (missing.stemKey && candidate.stemKey) {
    weightedSum += filenameSim * 0.2;
    totalWeight += 0.2;
  }
  if (hasBothDurations) {
    const durationCloseness = 1 - durationDiffSec / (maxDurationDiffSec + 1);
    weightedSum += durationCloseness * 0.08;
    totalWeight += 0.08;
  }

  let confidence = totalWeight > 0 ? weightedSum / totalWeight : 0;

  if (exactSizeMatch && hasBothDurations) {
    reasons.push('fingerprint');
    confidence = Math.min(1, Math.max(confidence, 0.96));
  }

  if (exactFilenameMatch || exactStemMatch) {
    reasons.push('exact-filename');
    if (titleSim === null || titleSim >= 0.7) {
      confidence = Math.min(1, Math.max(confidence, exactFilenameMatch ? 0.9 : 0.85));
    }
  }

  if (
    titleSim !== null &&
    titleSim >= 0.8 &&
    (artistSim === null || artistSim >= 0.7) &&
    (hasBothDurations || albumSim === null || albumSim >= 0.6)
  ) {
    reasons.push('metadata-and-duration');
  }

  if (filenameSim >= 0.75 && !reasons.includes('exact-filename')) {
    reasons.push('filename-similarity');
  }

  const commonParents = countCommonParents(missing.parents, candidate.parents);
  if (commonParents > 0 && confidence >= 0.6) {
    confidence = Math.min(1, confidence + Math.min(0.05, commonParents * 0.015));
  }

  confidence = Math.round(confidence * 10000) / 10000;

  return {
    missing,
    candidate,
    confidence,
    commonParents,
    reasons
  };
}

/**
 * Matches moved or renamed missing tracks against discovered candidate files
 * using normalized title, artist, album, duration tolerance (+-3s), and
 * filename similarity. Returns high-confidence 1-to-1 relocation pairs without
 * overwriting existing links.
 */
export function relocateMissingTracks(
  missing: readonly TrackMatchRecord[],
  candidates: readonly TrackMatchRecord[],
  options: RelocateMissingTracksOptions = {}
): RelocationPair[] {
  const maxDurationDiffSec = options.maxDurationDiffSec ?? DEFAULT_MAX_DURATION_DIFF_SEC;
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;

  const existingLinkedPathKeys = new Set<string>();
  if (options.existingLinkedPaths) {
    for (const p of options.existingLinkedPaths) {
      if (p) existingLinkedPathKeys.add(normalizePathKey(p));
    }
  }

  const preparedMissing = missing.map(prepareTrack);
  const preparedCandidates = candidates.map(prepareTrack).filter((cand) => {
    // Do not overwrite candidates that are already linked to an active track
    if (typeof cand.record.linkedTrackId === 'string' && cand.record.linkedTrackId.trim().length > 0) {
      return false;
    }
    if (existingLinkedPathKeys.has(cand.pathKey)) {
      return false;
    }
    return true;
  });

  const scored: ScoredCandidate[] = [];
  for (const m of preparedMissing) {
    for (const c of preparedCandidates) {
      const result = scorePair(m, c, maxDurationDiffSec);
      if (result && result.confidence >= minConfidence) {
        scored.push(result);
      }
    }
  }

  scored.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (b.commonParents !== a.commonParents) return b.commonParents - a.commonParents;
    return a.candidate.record.path.localeCompare(b.candidate.record.path);
  });

  const usedMissingIds = new Set<string>();
  const usedCandidateIds = new Set<string>();
  const usedCandidatePaths = new Set<string>();
  const pairs: RelocationPair[] = [];

  for (const item of scored) {
    if (usedMissingIds.has(item.missing.record.id)) continue;
    if (usedCandidateIds.has(item.candidate.record.id)) continue;
    if (usedCandidatePaths.has(item.candidate.pathKey)) continue;

    usedMissingIds.add(item.missing.record.id);
    usedCandidateIds.add(item.candidate.record.id);
    usedCandidatePaths.add(item.candidate.pathKey);

    pairs.push({
      missingId: item.missing.record.id,
      missingPath: item.missing.record.path,
      candidateId: item.candidate.record.id,
      candidatePath: item.candidate.record.path,
      confidence: item.confidence,
      reasons: item.reasons.length > 0 ? item.reasons : ['filename-similarity']
    });
  }

  return pairs;
}

function pickNonEmptyString(
  primary: string | null | undefined,
  secondary: string | null | undefined
): string | null | undefined {
  if (typeof primary === 'string' && primary.trim().length > 0) {
    return primary.trim();
  }
  if (typeof secondary === 'string' && secondary.trim().length > 0) {
    return secondary.trim();
  }
  return primary === null || secondary === null ? null : undefined;
}

function unionStringList(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const append = (items?: readonly string[]): void => {
    if (!items) return;
    for (const raw of items) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const key = buildSearchKey(trimmed) || trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
  };
  append(primary);
  append(secondary);
  return out;
}

function unionBookmarks(
  primary: readonly TrackBookmark[] | undefined,
  secondary: readonly TrackBookmark[] | undefined
): TrackBookmark[] {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const out: TrackBookmark[] = [];

  const append = (items?: readonly TrackBookmark[]): void => {
    if (!items) return;
    for (const bm of items) {
      if (!bm || typeof bm.timeSec !== 'number' || !Number.isFinite(bm.timeSec)) continue;
      const id = typeof bm.id === 'string' && bm.id.trim().length > 0 ? bm.id.trim() : undefined;
      const label = typeof bm.label === 'string' ? bm.label.trim() : '';
      const timeBucket = Math.round(bm.timeSec * 100);
      const compositeKey = `${timeBucket}|${label.toLowerCase()}`;

      if ((id && seenIds.has(id)) || seenKeys.has(compositeKey)) continue;
      if (id) seenIds.add(id);
      seenKeys.add(compositeKey);

      out.push({
        ...(id ? { id } : {}),
        timeSec: bm.timeSec,
        ...(label ? { label } : {})
      });
    }
  };

  append(primary);
  append(secondary);
  out.sort((a, b) => a.timeSec - b.timeSec);
  return out;
}

function cloneTrackEntry(track: BackupTrackEntry): BackupTrackEntry {
  return {
    ...track,
    tags: unionStringList(track.tags, undefined),
    moods: unionStringList(track.moods, undefined),
    bookmarks: unionBookmarks(track.bookmarks, undefined)
  };
}

function mergeTrackEntries(
  current: BackupTrackEntry,
  incoming: BackupTrackEntry
): BackupTrackEntry {
  const playCount = Math.max(current.playCount ?? 0, incoming.playCount ?? 0);
  const listenSeconds = Math.max(current.listenSeconds ?? 0, incoming.listenSeconds ?? 0);
  const lastPlayedAt =
    current.lastPlayedAt !== undefined || incoming.lastPlayedAt !== undefined
      ? Math.max(current.lastPlayedAt ?? 0, incoming.lastPlayedAt ?? 0)
      : undefined;

  const youtubeId = pickNonEmptyString(current.youtubeId, incoming.youtubeId);
  const coverPath = pickNonEmptyString(current.coverPath, incoming.coverPath);

  return {
    ...incoming,
    ...current,
    id: current.id || incoming.id,
    path: pickNonEmptyString(current.path, incoming.path) ?? undefined,
    title: pickNonEmptyString(current.title, incoming.title) ?? undefined,
    artist: pickNonEmptyString(current.artist, incoming.artist) ?? undefined,
    album: pickNonEmptyString(current.album, incoming.album) ?? undefined,
    durationSec: current.durationSec ?? incoming.durationSec,
    playCount,
    listenSeconds,
    ...(lastPlayedAt !== undefined ? { lastPlayedAt } : {}),
    tags: unionStringList(current.tags, incoming.tags),
    moods: unionStringList(current.moods, incoming.moods),
    bookmarks: unionBookmarks(current.bookmarks, incoming.bookmarks),
    youtubeId,
    coverPath,
    favorite: Boolean(current.favorite || incoming.favorite),
    rating:
      current.rating !== undefined || incoming.rating !== undefined
        ? Math.max(current.rating ?? 0, incoming.rating ?? 0)
        : undefined
  };
}

function mergePlaylists(
  current: readonly BackupPlaylistEntry[] | undefined,
  incoming: readonly BackupPlaylistEntry[] | undefined
): BackupPlaylistEntry[] | undefined {
  if (!current && !incoming) return undefined;
  const byId = new Map<string, BackupPlaylistEntry>();

  for (const pl of current ?? []) {
    byId.set(pl.id, {
      ...pl,
      trackIds: Array.from(new Set(pl.trackIds)),
      tags: unionStringList(pl.tags, undefined),
      moods: unionStringList(pl.moods, undefined)
    });
  }

  for (const pl of incoming ?? []) {
    const existing = byId.get(pl.id);
    if (!existing) {
      byId.set(pl.id, {
        ...pl,
        trackIds: Array.from(new Set(pl.trackIds)),
        tags: unionStringList(pl.tags, undefined),
        moods: unionStringList(pl.moods, undefined)
      });
    } else {
      byId.set(pl.id, {
        ...existing,
        name: pickNonEmptyString(existing.name, pl.name) ?? existing.name,
        trackIds: Array.from(new Set([...existing.trackIds, ...pl.trackIds])),
        tags: unionStringList(existing.tags, pl.tags),
        moods: unionStringList(existing.moods, pl.moods),
        updatedAt: Math.max(existing.updatedAt ?? 0, pl.updatedAt ?? 0)
      });
    }
  }

  return Array.from(byId.values());
}

/**
 * Non-destructively merges an incoming library backup into the current library:
 * - Preserves all local tracks and appends incoming-only tracks.
 * - Keeps max `playCount` and max `listenSeconds`.
 * - Unions `tags`, `moods`, and `bookmarks` without duplicates.
 * - Preserves non-empty `youtubeId` and `coverPath` values without clobbering.
 */
export function mergeLibraryBackups(
  current: LibraryBackup,
  incoming: LibraryBackup
): MergedLibraryBackup {
  const mergedTracks: BackupTrackEntry[] = [];
  const indexById = new Map<string, number>();
  const indexByPath = new Map<string, number>();

  for (const track of current.tracks) {
    const idx = mergedTracks.length;
    mergedTracks.push(cloneTrackEntry(track));
    if (track.id) indexById.set(track.id, idx);
    if (track.path) indexByPath.set(normalizePathKey(track.path), idx);
  }

  let mergedCount = 0;
  let addedIncomingCount = 0;

  for (const incomingTrack of incoming.tracks) {
    let existingIdx = incomingTrack.id ? indexById.get(incomingTrack.id) : undefined;
    if (existingIdx === undefined && incomingTrack.path) {
      existingIdx = indexByPath.get(normalizePathKey(incomingTrack.path));
    }

    if (existingIdx !== undefined) {
      const mergedEntry = mergeTrackEntries(mergedTracks[existingIdx], incomingTrack);
      mergedTracks[existingIdx] = mergedEntry;
      if (mergedEntry.id) indexById.set(mergedEntry.id, existingIdx);
      if (mergedEntry.path) indexByPath.set(normalizePathKey(mergedEntry.path), existingIdx);
      mergedCount += 1;
    } else {
      const idx = mergedTracks.length;
      const cloned = cloneTrackEntry(incomingTrack);
      mergedTracks.push(cloned);
      if (cloned.id) indexById.set(cloned.id, idx);
      if (cloned.path) indexByPath.set(normalizePathKey(cloned.path), idx);
      addedIncomingCount += 1;
    }
  }

  const playlists = mergePlaylists(current.playlists, incoming.playlists);

  return {
    version: Math.max(current.version ?? 1, incoming.version ?? 1),
    exportedAt: Math.max(current.exportedAt ?? 0, incoming.exportedAt ?? 0),
    tracks: mergedTracks,
    ...(playlists !== undefined ? { playlists } : {}),
    stats: {
      preservedLocalCount: current.tracks.length - mergedCount,
      addedIncomingCount,
      mergedCount
    }
  };
}
