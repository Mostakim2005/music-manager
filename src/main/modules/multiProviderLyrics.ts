// Multi-provider synced lyrics pipeline modeled on Namida's lyrics_controller.dart.
// Races LRCLIB and KuGou in parallel, deduplicates by normalized lyric fingerprint,
// filters instrumental tracks, and ranks candidates by metadata + duration match.

import * as crypto from 'crypto';

import { assertSafePublicHttpUrl } from '../utils/security';
import type { LyricCandidate } from './tagAndMetadataManager';

export interface LyricsSearchQuery {
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
}

export interface ScoredLyricCandidate extends LyricCandidate {
  score: number;
  fingerprint: string;
  instrumental?: boolean;
}

export interface MultiProviderLyricsResult {
  best: ScoredLyricCandidate | null;
  lrc: string;
  plainLyrics: string;
  source: string;
  candidates: ScoredLyricCandidate[];
}

const HTTP_USER_AGENT = 'MusicManager/5.4.2 (https://github.com/Mostakim2005/music-manager)';
const PROVIDER_TIMEOUT_MS = 8000;

const LRC_TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?\]/g;
const LRC_ENHANCED_TIMESTAMP_RE = /<(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?>/g;
const LRC_METADATA_TAG_RE =
  /^\s*\[(?:ti|ar|al|au|by|length|offset|re|ve|id|hash|sign|qq|total|tool):[^\]]*\]\s*$/i;
const INSTRUMENTAL_LINE_RE =
  /^(?:[([{\s♪♫♬~*•·\-_=.,!?/\\]*)(?:instrumental(?:\s+(?:only|version|track|mix|break))?|pure\s+music|music\s+only|no\s+lyrics|karaoke\s+only)(?:[)\]}\s♪♫♬~*•·\-_=.,!?/\\]*)$/i;
const SYMBOLS_ONLY_RE = /^[\s♪♫♬~*•·\-_=.,!?/\\()[\]{}|]+$/;

/**
 * Strips LRC timestamps and metadata tags, leaving only lyric text lines.
 */
function stripLrcFormatting(lrcText: string): string {
  if (!lrcText || typeof lrcText !== 'string') return '';
  const lines = lrcText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const cleaned: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_METADATA_TAG_RE.test(trimmed)) {
      continue;
    }
    const text = trimmed
      .replace(LRC_TIMESTAMP_RE, '')
      .replace(LRC_ENHANCED_TIMESTAMP_RE, '')
      .trim();
    if (text) {
      cleaned.push(text);
    }
  }
  return cleaned.join('\n');
}

function lrcTimeBounds(lrc: string): { first: number | null; last: number | null } {
  let first: number | null = null;
  let last: number | null = null;
  for (const line of String(lrc || '').split(/\r?\n/)) {
    LRC_TIMESTAMP_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_TIMESTAMP_RE.exec(line)) !== null) {
      const fracRaw = (match[3] || '0').slice(0, 3).padEnd(3, '0');
      const seconds =
        parseInt(match[1], 10) * 60 + parseInt(match[2], 10) + parseInt(fracRaw, 10) / 1000;
      if (first === null || seconds < first) first = seconds;
      if (last === null || seconds > last) last = seconds;
    }
  }
  return { first, last };
}

function hasSyncedTimestamps(lrc: string): boolean {
  if (!lrc) return false;
  LRC_TIMESTAMP_RE.lastIndex = 0;
  return LRC_TIMESTAMP_RE.test(lrc);
}

/**
 * Strips LRC timestamps, metadata tags, punctuation, and whitespace, then returns
 * a SHA-256 hex digest of the normalized lyric body for cross-provider deduplication.
 * Returns an empty string if no lyric content remains after normalization.
 */
export function computeLrcFingerprint(lrcText: string): string {
  const body = stripLrcFormatting(lrcText);
  if (!body) return '';

  const normalized = body.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');

  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Detects instrumental markers (`[Instrumental]`, `Instrumental`, symbol-only lines,
 * or empty synced/plain lyric bodies) so instrumentals are not falsely tagged with vocal lyrics.
 */
export function isLikelyInstrumental(
  candidate: Pick<LyricCandidate, 'syncedLyrics' | 'plainLyrics'> & { instrumental?: boolean }
): boolean {
  if (!candidate) return true;
  if (candidate.instrumental === true) return true;

  const syncedBody = stripLrcFormatting(candidate.syncedLyrics || '');
  const plainBody = stripLrcFormatting(candidate.plainLyrics || '');
  const effectiveBody = syncedBody || plainBody;

  if (!effectiveBody) {
    return true;
  }

  const lines = effectiveBody
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return true;
  }

  const meaningfulLines = lines.filter(
    (line) => !SYMBOLS_ONLY_RE.test(line) && !INSTRUMENTAL_LINE_RE.test(line)
  );

  return meaningfulLines.length === 0;
}

function normalizeMetadataText(value: string | undefined): string {
  if (!value || typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(
      /\s*[([][^)\]]*(?:feat|ft|remaster|official|video|audio|lyrics|hd|hq)[^)\]]*[)\]]/gi,
      ''
    )
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.8;

  const tokensA = new Set(a.split(' ').filter(Boolean));
  const tokensB = new Set(b.split(' ').filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  return union > 0 ? overlap / union : 0;
}

/**
 * Scores a lyric candidate against a search query using title, artist, album,
 * duration delta (`+/-2s` bonus, `>10s` penalty), and synced-lyric preference.
 */
export function scoreLyricMatch(
  query: LyricsSearchQuery,
  candidate: LyricCandidate & { instrumental?: boolean }
): number {
  let score = 0;

  const qTitle = normalizeMetadataText(query.title);
  const cTitle = normalizeMetadataText(candidate.trackName);
  if (qTitle && cTitle) {
    const sim = tokenSimilarity(qTitle, cTitle);
    if (sim === 1) {
      score += 40;
    } else if (sim >= 0.8) {
      score += 28;
    } else if (sim >= 0.4) {
      score += Math.round(sim * 25);
    } else {
      score -= 10;
    }
  }

  const qArtist = normalizeMetadataText(query.artist);
  const cArtist = normalizeMetadataText(candidate.artistName);
  if (qArtist && cArtist) {
    const sim = tokenSimilarity(qArtist, cArtist);
    if (sim === 1) {
      score += 30;
    } else if (sim >= 0.8) {
      score += 22;
    } else if (sim >= 0.4) {
      score += Math.round(sim * 18);
    } else {
      score -= 12;
    }
  }

  const qAlbum = normalizeMetadataText(query.album);
  const cAlbum = normalizeMetadataText(candidate.albumName);
  if (qAlbum && cAlbum) {
    const sim = tokenSimilarity(qAlbum, cAlbum);
    if (sim === 1) {
      score += 12;
    } else if (sim >= 0.5) {
      score += 6;
    }
  }

  if (
    typeof query.durationSec === 'number' &&
    query.durationSec > 0 &&
    typeof candidate.duration === 'number' &&
    candidate.duration > 0
  ) {
    const delta = Math.abs(candidate.duration - query.durationSec);
    if (delta <= 2) {
      score += 25;
    } else if (delta <= 5) {
      score += 12;
    } else if (delta <= 10) {
      score += 4;
    } else if (delta <= 30) {
      score -= 20;
    } else {
      score -= 35;
    }
  }

  const hasSynced =
    Boolean(candidate.syncedLyrics && candidate.syncedLyrics.trim()) &&
    hasSyncedTimestamps(candidate.syncedLyrics);
  const hasPlain = Boolean(candidate.plainLyrics && candidate.plainLyrics.trim());

  if (hasSynced) {
    score += 20;
  } else if (hasPlain) {
    score += 5;
  } else {
    score -= 50;
  }

  if (isLikelyInstrumental(candidate)) {
    score -= 100;
  }

  return score;
}

function safeDecodeBase64Utf8(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const compact = raw.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return '';
  }
  try {
    const decoded = Buffer.from(compact, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/, '');
    if (decoded.includes('\0')) {
      return '';
    }
    return decoded;
  } catch {
    return '';
  }
}

async function fetchJsonSafe<T>(rawUrl: string): Promise<T | null> {
  const safeUrl = await assertSafePublicHttpUrl(rawUrl);
  const res = await fetch(safeUrl.toString(), {
    method: 'GET',
    headers: {
      'User-Agent': HTTP_USER_AGENT,
      Accept: 'application/json'
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  });

  if (!res.ok) {
    return null;
  }
  return (await res.json()) as T;
}

/**
 * Fetches synced lyrics from KuGou search and download endpoints with
 * AbortSignal.timeout(8000) and safe Base64 decoding.
 */
export async function fetchKuGouLyrics(
  title: string,
  artist?: string,
  durationSec?: number
): Promise<LyricCandidate[]> {
  if (!title || !title.trim()) {
    return [];
  }

  try {
    const keyword = [title.trim(), artist?.trim()].filter(Boolean).join(' ');
    const durationMs =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? Math.round(durationSec * 1000)
        : 0;

    const searchUrl =
      `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi` +
      `&keyword=${encodeURIComponent(keyword)}` +
      `&duration=${durationMs}&hash=`;

    const searchData = await fetchJsonSafe<{
      candidates?: Array<{
        id?: string;
        accesskey?: string;
        song?: string;
        singer?: string;
        duration?: number;
      }>;
    }>(searchUrl);

    const rawCandidates = Array.isArray(searchData?.candidates)
      ? searchData.candidates.slice(0, 5)
      : [];

    if (rawCandidates.length === 0) {
      return [];
    }

    const downloadTasks = rawCandidates.map(async (item): Promise<LyricCandidate | null> => {
      if (!item?.id || !item?.accesskey) return null;
      const downloadUrl =
        `https://lyrics.kugou.com/download?ver=1&client=pc` +
        `&id=${encodeURIComponent(item.id)}` +
        `&accesskey=${encodeURIComponent(item.accesskey)}` +
        `&fmt=lrc&charset=utf8`;

      const dlData = await fetchJsonSafe<{ content?: string }>(downloadUrl);
      const lrc = safeDecodeBase64Utf8(dlData?.content);
      if (!lrc.trim()) return null;

      const duration =
        typeof item.duration === 'number' && item.duration > 0 ? item.duration / 1000 : undefined;
      const durationDelta =
        durationSec && durationSec > 0 && duration ? duration - durationSec : undefined;
      const bounds = lrcTimeBounds(lrc);
      const plainLyrics = stripLrcFormatting(lrc);

      return {
        id: `kugou:${item.id}`,
        trackName: item.song || title.trim(),
        artistName: item.singer || artist?.trim() || '',
        albumName: '',
        syncedLyrics: hasSyncedTimestamps(lrc) ? lrc : '',
        plainLyrics,
        source: 'KuGou',
        duration,
        durationDelta,
        offsetSec: bounds.first ?? undefined,
        spanSec: bounds.last ?? undefined,
        durationMatch: typeof durationDelta === 'number' ? Math.abs(durationDelta) <= 3 : undefined
      };
    });

    const settled = await Promise.allSettled(downloadTasks);
    const results: LyricCandidate[] = [];
    for (const entry of settled) {
      if (entry.status === 'fulfilled' && entry.value) {
        results.push(entry.value);
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function fetchLrclibLyrics(
  query: LyricsSearchQuery
): Promise<Array<LyricCandidate & { instrumental?: boolean }>> {
  if (!query.title || !query.title.trim()) {
    return [];
  }

  try {
    const queryTerm = [query.title.trim(), query.artist?.trim()].filter(Boolean).join(' ');
    const url = `https://lrclib.net/api/search?q=${encodeURIComponent(queryTerm)}`;
    const rawList = await fetchJsonSafe<any[]>(url);
    if (!Array.isArray(rawList)) {
      return [];
    }

    return rawList.map((item) => {
      const duration =
        typeof item.duration === 'number' && item.duration > 0 ? item.duration : undefined;
      const syncedLyrics = typeof item.syncedLyrics === 'string' ? item.syncedLyrics : '';
      const plainLyrics = typeof item.plainLyrics === 'string' ? item.plainLyrics : '';
      const bounds = lrcTimeBounds(syncedLyrics);
      const durationDelta =
        query.durationSec && query.durationSec > 0 && duration
          ? duration - query.durationSec
          : undefined;

      return {
        id: item.id,
        trackName: item.trackName || item.name || '',
        artistName: item.artistName || '',
        albumName: item.albumName || '',
        syncedLyrics,
        plainLyrics,
        source: 'LRCLIB',
        duration,
        durationDelta,
        offsetSec: bounds.first ?? undefined,
        spanSec: bounds.last ?? undefined,
        durationMatch: typeof durationDelta === 'number' ? Math.abs(durationDelta) <= 3 : undefined,
        instrumental: Boolean(item.instrumental)
      };
    });
  } catch {
    return [];
  }
}

/**
 * Races LRCLIB and KuGou in parallel, filters instrumentals, deduplicates identical
 * lyric bodies by LRC fingerprint, and returns candidates ranked by match score.
 */
export async function fetchMultiProviderLyrics(
  query: LyricsSearchQuery
): Promise<MultiProviderLyricsResult> {
  if (!query || !query.title || !query.title.trim()) {
    return {
      best: null,
      lrc: '',
      plainLyrics: '',
      source: '',
      candidates: []
    };
  }

  const [lrclibRes, kugouRes] = await Promise.allSettled([
    fetchLrclibLyrics(query),
    fetchKuGouLyrics(query.title, query.artist, query.durationSec)
  ]);

  const rawPool: Array<LyricCandidate & { instrumental?: boolean }> = [
    ...(lrclibRes.status === 'fulfilled' ? lrclibRes.value : []),
    ...(kugouRes.status === 'fulfilled' ? kugouRes.value : [])
  ];

  const scored: ScoredLyricCandidate[] = [];
  for (const candidate of rawPool) {
    if (isLikelyInstrumental(candidate)) {
      continue;
    }
    const fingerprint = computeLrcFingerprint(candidate.syncedLyrics || candidate.plainLyrics);
    if (!fingerprint) {
      continue;
    }
    scored.push({
      ...candidate,
      score: scoreLyricMatch(query, candidate),
      fingerprint
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aSynced = Boolean(a.syncedLyrics);
    const bSynced = Boolean(b.syncedLyrics);
    if (aSynced !== bSynced) return aSynced ? -1 : 1;
    return 0;
  });

  // Deduplicate by normalized lyric fingerprint, keeping the highest-ranked candidate.
  const seenFingerprints = new Set<string>();
  const deduped: ScoredLyricCandidate[] = [];
  for (const item of scored) {
    if (seenFingerprints.has(item.fingerprint)) {
      continue;
    }
    seenFingerprints.add(item.fingerprint);
    deduped.push(item);
  }

  const best = deduped[0] || null;
  return {
    best,
    lrc: best ? best.syncedLyrics || best.plainLyrics || '' : '',
    plainLyrics: best ? best.plainLyrics || stripLrcFormatting(best.syncedLyrics) : '',
    source: best ? best.source : '',
    candidates: deduped
  };
}
