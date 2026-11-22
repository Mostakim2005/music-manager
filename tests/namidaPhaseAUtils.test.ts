import { describe, expect, it } from 'vitest';

import {
  mergeLibraryBackups,
  relocateMissingTracks,
  type LibraryBackup,
  type TrackMatchRecord
} from '../src/shared/missingTrackMatcher';
import {
  buildSearchKey,
  cleanTrackTitle,
  foldConfusables,
  normalizeString,
  stripDiacritics
} from '../src/shared/stringCleanUtils';

describe('stringCleanUtils', () => {
  it('strips Unicode diacritics, combining marks, and non-decomposing Latin characters', () => {
    expect(stripDiacritics('Caf\u00e9 Cr\u00e8me Br\u00fbl\u00e9e')).toBe('Cafe Creme Brulee');
    expect(stripDiacritics('e\u0301 a\u0300 n\u0303 u\u0308')).toBe('e a n u');
    expect(stripDiacritics('Bj\u00f8rk \u0141\u00f3d\u017a Stra\u00dfe C\u0153ur \u00c6on')).toBe(
      'Bjork Lodz Strasse Coeur AEon'
    );
  });

  it('folds full-width ASCII, curly quotes, dashes, math fonts, circled and turned Latin confusables', () => {
    expect(foldConfusables('\uff28\uff45\uff4c\uff4c\uff4f\u3000\uff37\uff4f\uff52\uff4c\uff44\uff01')).toBe(
      'Hello World!'
    );
    expect(foldConfusables('\u201cDon\u2019t Stop\u201d \u2014 Remix \u2013 Edit')).toBe(
      '"Don\'t Stop" - Remix - Edit'
    );
    expect(
      normalizeString(
        '\ud835\udc89\ud835\udc82\ud835\udc93\ud835\udc8d\ud835\udc86\ud835\udc9a\ud835\udc94 \ud835\udc8a\ud835\udc8f \ud835\udc89\ud835\udc82\ud835\udc98\ud835\udc82\ud835\udc8a\ud835\udc8a - \ud835\udc8c\ud835\udc82\ud835\udc95\ud835\udc9a \ud835\udc91\ud835\udc86\ud835\udc93\ud835\udc93\ud835\udc9a'
      )
    ).toBe('harleys in hawaii - katy perry');
    expect(
      normalizeString(
        '\ud835\udc7b\ud835\udc89\ud835\udc86 \u211a\ud835\udd66\ud835\udd5a\ud835\udd54\ud835\udd5c \uff22\uff52\uff4f\uff57\uff4e Fox \ud835\udd0d\ud835\udd32\ud835\udd2a\ud835\udd2d\ud835\udd22\ud835\udd21 \u24de\u24e5\u24d4\u24e1 \u0287\u0265\u01dd \ud835\udddf\ud835\uddee\ud835\ude07\ud835\ude06 \ud835\ude73\ud835\ude98\ud835\ude90'
      )
    ).toBe('The Quick Brown Fox Jumped over the Lazy Dog');
  });

  it('collapses whitespace, cleans track titles, and builds search keys', () => {
    expect(normalizeString('  Hello\u00a0\t\n   World  ')).toBe('Hello World');
    expect(cleanTrackTitle('Starlight (Official Music Video) [HD].mp3')).toBe('Starlight');
    expect(buildSearchKey('Bj\u00f8rk \u2014 \u201cArmy of Me!\u201d')).toBe('bjork army of me');
  });
});

describe('relocateMissingTracks', () => {
  it('matches moved and renamed tracks within duration tolerance', () => {
    const missing: TrackMatchRecord[] = [
      {
        id: 'track-1',
        path: '/old/music/Daft Punk - Digital Love.mp3',
        title: 'Digital Love',
        artist: 'Daft Punk',
        album: 'Discovery',
        durationSec: 298
      }
    ];
    const candidates: TrackMatchRecord[] = [
      {
        id: 'cand-1',
        path: '/new/archive/Discovery/03 - Daft Punk - Digital Love (Official Audio).flac',
        title: 'Digital Love',
        artist: 'Daft Punk',
        album: 'Discovery',
        durationSec: 300
      }
    ];

    const pairs = relocateMissingTracks(missing, candidates);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].missingId).toBe('track-1');
    expect(pairs[0].candidateId).toBe('cand-1');
    expect(pairs[0].confidence).toBeGreaterThanOrEqual(0.8);
  });

  it('rejects candidates when duration difference exceeds +-3 seconds', () => {
    const missing: TrackMatchRecord[] = [
      {
        id: 'track-radio',
        path: '/music/Track One.mp3',
        title: 'Track One',
        artist: 'Artist A',
        album: 'Album X',
        durationSec: 200
      }
    ];
    const candidates: TrackMatchRecord[] = [
      {
        id: 'cand-extended',
        path: '/music/moved/Track One.mp3',
        title: 'Track One',
        artist: 'Artist A',
        album: 'Album X',
        durationSec: 206
      }
    ];

    expect(relocateMissingTracks(missing, candidates)).toHaveLength(0);
  });

  it('does not overwrite already linked candidates and enforces 1-to-1 relocation', () => {
    const missing: TrackMatchRecord[] = [
      {
        id: 'missing-1',
        path: '/old/Cafe Song.mp3',
        title: 'Caf\u00e9 Song',
        artist: 'Band',
        durationSec: 180
      },
      {
        id: 'missing-2',
        path: '/old/Cafe Song (Copy).mp3',
        title: 'Caf\u00e9 Song',
        artist: 'Band',
        durationSec: 180
      }
    ];
    const candidates: TrackMatchRecord[] = [
      {
        id: 'cand-linked',
        path: '/library/Cafe Song.mp3',
        title: 'Cafe Song',
        artist: 'Band',
        durationSec: 180,
        linkedTrackId: 'existing-active-track'
      },
      {
        id: 'cand-free',
        path: '/library/relocated/Cafe Song.mp3',
        title: 'Cafe Song',
        artist: 'Band',
        durationSec: 181
      }
    ];

    const pairs = relocateMissingTracks(missing, candidates, {
      existingLinkedPaths: ['/library/Cafe Song.mp3']
    });

    expect(pairs).toHaveLength(1);
    expect(pairs[0].candidateId).toBe('cand-free');
  });
});

describe('mergeLibraryBackups', () => {
  it('performs non-destructive max-merge of stats, union of tags/moods/bookmarks, and preserves non-empty links', () => {
    const current: LibraryBackup = {
      version: 1,
      exportedAt: 1000,
      tracks: [
        {
          id: 'song-1',
          path: '/music/song-1.flac',
          title: 'Song One',
          playCount: 12,
          listenSeconds: 2400,
          tags: ['chill', 'Synthwave'],
          moods: ['Night'],
          bookmarks: [
            { id: 'bm-1', timeSec: 42.5, label: 'Chorus' },
            { timeSec: 90, label: 'Solo' }
          ],
          youtubeId: 'yt_local_123',
          coverPath: ''
        },
        {
          id: 'song-local-only',
          path: '/music/local.mp3',
          title: 'Local Exclusive',
          playCount: 3,
          listenSeconds: 500
        }
      ]
    };

    const incoming: LibraryBackup = {
      version: 2,
      exportedAt: 2000,
      tracks: [
        {
          id: 'song-1',
          path: '/music/song-1.flac',
          title: 'Song One',
          playCount: 25,
          listenSeconds: 1800,
          tags: ['synthwave', 'Driving'],
          moods: ['night', 'Focus'],
          bookmarks: [
            { id: 'bm-1', timeSec: 42.5, label: 'Chorus' },
            { id: 'bm-2', timeSec: 15, label: 'Intro' }
          ],
          youtubeId: '',
          coverPath: '/covers/song-1.jpg'
        },
        {
          id: 'song-incoming-only',
          path: '/music/incoming.mp3',
          title: 'Incoming Exclusive',
          playCount: 7,
          listenSeconds: 1200,
          youtubeId: 'yt_in_999'
        }
      ]
    };

    const result = mergeLibraryBackups(current, incoming);

    expect(result.tracks).toHaveLength(3);
    expect(result.stats).toEqual({
      preservedLocalCount: 1,
      addedIncomingCount: 1,
      mergedCount: 1
    });

    const mergedSong1 = result.tracks.find((t) => t.id === 'song-1');
    expect(mergedSong1).toBeDefined();
    expect(mergedSong1?.playCount).toBe(25);
    expect(mergedSong1?.listenSeconds).toBe(2400);
    expect(mergedSong1?.tags).toEqual(['chill', 'Synthwave', 'Driving']);
    expect(mergedSong1?.moods).toEqual(['Night', 'Focus']);
    expect(mergedSong1?.bookmarks).toEqual([
      { id: 'bm-2', timeSec: 15, label: 'Intro' },
      { id: 'bm-1', timeSec: 42.5, label: 'Chorus' },
      { timeSec: 90, label: 'Solo' }
    ]);
    expect(mergedSong1?.youtubeId).toBe('yt_local_123');
    expect(mergedSong1?.coverPath).toBe('/covers/song-1.jpg');

    // Original inputs remain unmutated
    expect(current.tracks[0].playCount).toBe(12);
    expect(current.tracks[0].coverPath).toBe('');
  });
});
