import { describe, expect, it } from 'vitest';
import {
  computeLrcFingerprint,
  isLikelyInstrumental,
  scoreLyricMatch
} from '../src/main/modules/multiProviderLyrics';
import type { LyricCandidate } from '../src/main/modules/tagAndMetadataManager';

function makeCandidate(overrides: Partial<LyricCandidate> & { instrumental?: boolean } = {}) {
  return {
    id: 'test-1',
    trackName: 'Midnight City',
    artistName: 'M83',
    albumName: "Hurry Up, We're Dreaming",
    syncedLyrics: '[00:12.00]Waiting in a car\n[00:16.50]Waiting for a ride in the dark',
    plainLyrics: 'Waiting in a car\nWaiting for a ride in the dark',
    source: 'LRCLIB',
    duration: 243,
    ...overrides
  };
}

describe('multiProviderLyrics helpers', () => {
  describe('computeLrcFingerprint', () => {
    it('produces identical SHA-256 fingerprints across different timestamps, metadata tags, punctuation, and casing', () => {
      const lrcA = [
        '[ti:Midnight City]',
        '[ar:M83]',
        '[offset:0]',
        '[00:12.00]Waiting in a car,',
        '[00:16.50]Waiting for a ride in the dark!'
      ].join('\n');

      const lrcB = [
        '[00:12.45]waiting   in a   car',
        '[00:17.10]WAITING for a ride in the dark...'
      ].join('\n');

      const fpA = computeLrcFingerprint(lrcA);
      const fpB = computeLrcFingerprint(lrcB);

      expect(fpA).toMatch(/^[a-f0-9]{64}$/);
      expect(fpA).toBe(fpB);
    });

    it('produces distinct fingerprints for different lyric bodies', () => {
      const fpA = computeLrcFingerprint('[00:05.00]Hello from the other side');
      const fpB = computeLrcFingerprint('[00:05.00]Goodbye to the morning light');

      expect(fpA).not.toBe(fpB);
    });

    it('returns an empty string for empty or timestamp-only input', () => {
      expect(computeLrcFingerprint('')).toBe('');
      expect(computeLrcFingerprint('[ti:Track]\n[00:00.00]\n[00:15.20]   ')).toBe('');
    });
  });

  describe('isLikelyInstrumental', () => {
    it('detects explicit instrumental flag, instrumental markers, and empty lines', () => {
      expect(isLikelyInstrumental(makeCandidate({ instrumental: true }))).toBe(true);
      expect(
        isLikelyInstrumental(
          makeCandidate({
            syncedLyrics: '[00:00.00] [Instrumental]',
            plainLyrics: '[Instrumental]'
          })
        )
      ).toBe(true);
      expect(
        isLikelyInstrumental(
          makeCandidate({
            syncedLyrics: '[00:05.00] Instrumental\n[00:30.00] ♪ ♫',
            plainLyrics: 'Instrumental'
          })
        )
      ).toBe(true);
      expect(
        isLikelyInstrumental(
          makeCandidate({
            syncedLyrics: '[00:00.00]\n[00:10.00]',
            plainLyrics: ''
          })
        )
      ).toBe(true);
    });

    it('returns false for genuine vocal lyrics, even if a lyric line mentions the word instrumental', () => {
      expect(isLikelyInstrumental(makeCandidate())).toBe(false);
      expect(
        isLikelyInstrumental(
          makeCandidate({
            syncedLyrics:
              '[00:10.00]This instrumental beat keeps pulling me back\n[00:15.00]Dancing through the neon rain',
            plainLyrics: 'This instrumental beat keeps pulling me back\nDancing through the neon rain'
          })
        )
      ).toBe(false);
    });
  });

  describe('scoreLyricMatch', () => {
    it('rewards exact metadata matches and +/-2s duration proximity over >10s duration mismatch', () => {
      const query = {
        title: 'Midnight City',
        artist: 'M83',
        album: "Hurry Up, We're Dreaming",
        durationSec: 243
      };

      const closeDuration = makeCandidate({ duration: 244 });
      const farDuration = makeCandidate({ duration: 270 });

      const closeScore = scoreLyricMatch(query, closeDuration);
      const farScore = scoreLyricMatch(query, farDuration);

      expect(closeScore).toBeGreaterThan(farScore);
      expect(closeScore - farScore).toBeGreaterThanOrEqual(40);
    });

    it('prefers synced lyrics over plain-only lyrics when metadata and duration are identical', () => {
      const query = { title: 'Midnight City', artist: 'M83', durationSec: 243 };

      const synced = makeCandidate();
      const plainOnly = makeCandidate({ syncedLyrics: '' });

      expect(scoreLyricMatch(query, synced)).toBeGreaterThan(scoreLyricMatch(query, plainOnly));
    });

    it('ranks exact artist/title match higher than mismatched artist or instrumental candidates', () => {
      const query = { title: 'Midnight City', artist: 'M83', durationSec: 243 };

      const exact = makeCandidate();
      const wrongArtist = makeCandidate({ artistName: 'Cover Band' });
      const instrumental = makeCandidate({
        syncedLyrics: '[00:00.00][Instrumental]',
        plainLyrics: 'Instrumental'
      });

      expect(scoreLyricMatch(query, exact)).toBeGreaterThan(scoreLyricMatch(query, wrongArtist));
      expect(scoreLyricMatch(query, wrongArtist)).toBeGreaterThan(
        scoreLyricMatch(query, instrumental)
      );
    });
  });
});
