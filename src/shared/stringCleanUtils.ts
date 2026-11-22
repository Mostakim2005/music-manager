/**
 * Zero-dependency TypeScript port of Namida's `string_clean_utils`.
 *
 * Handles Unicode NFKD decomposition, combining diacritical marks (U+0300-U+036F),
 * non-decomposing Latin diacritics/ligatures, full-width ASCII & punctuation,
 * typographic quotes & dashes, mathematical/circled/turned Latin confusables,
 * and whitespace collapsing.
 */

// eslint-disable-next-line no-misleading-character-class
const COMBINING_MARKS_RE = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]+/g;
const ZERO_WIDTH_RE = /[\u200b-\u200d\u2060\ufeff]+/g;
const WHITESPACE_RE = /[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
const SYMBOLS_RE = /[!"#$%&'()*+,\-./:;<=>?@[\]{}\\^_`~|]+/g;
const SYMBOLS_AND_WHITESPACE_RE = /[!"#$%&'()*+,\-./:;<=>?@[\]{}\\^_`~|\s]+/g;

/**
 * Non-decomposing Latin diacritics and ligatures that NFKD does not split
 * into base ASCII letters + combining marks.
 */
const NON_DECOMPOSING_DIACRITICS: Readonly<Record<string, string>> = {
  '\u00c6': 'AE',
  '\u00e6': 'ae',
  '\u00d0': 'D',
  '\u00f0': 'd',
  '\u00d8': 'O',
  '\u00f8': 'o',
  '\u00de': 'Th',
  '\u00fe': 'th',
  '\u00df': 'ss',
  '\u1e9e': 'SS',
  '\u0110': 'D',
  '\u0111': 'd',
  '\u0126': 'H',
  '\u0127': 'h',
  '\u0130': 'I',
  '\u0131': 'i',
  '\u0132': 'IJ',
  '\u0133': 'ij',
  '\u0138': 'k',
  '\u013f': 'L',
  '\u0140': 'l',
  '\u0141': 'L',
  '\u0142': 'l',
  '\u0149': 'n',
  '\u014a': 'N',
  '\u014b': 'n',
  '\u0152': 'OE',
  '\u0153': 'oe',
  '\u0166': 'T',
  '\u0167': 't',
  '\u017f': 's',
  '\u0180': 'b',
  '\u0192': 'f',
  '\u0197': 'I',
  '\u019a': 'l',
  '\u0268': 'i'
};

/**
 * Explicit single-character confusables: curly quotes, typographic dashes,
 * turned/inverted Latin letters, mathematical symbol holes, and common
 * Latin-lookalike punctuation.
 */
const CONFUSABLE_MAP: Readonly<Record<string, string>> = {
  // Curly / typographic single quotes and apostrophes
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u2032': "'",
  '\u2035': "'",
  '\u02bb': "'",
  '\u02bc': "'",
  '\u02b9': "'",
  '\u00b4': "'",
  '\uff07': "'",
  // Curly / typographic double quotes
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2033': '"',
  '\u2036': '"',
  '\u00ab': '"',
  '\u00bb': '"',
  '\uff02': '"',
  // Dashes, hyphens, minus signs
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\ufe58': '-',
  '\ufe63': '-',
  '\uff0d': '-',
  // Ellipsis and middle dots
  '\u2026': '...',
  '\u00b7': ' ',
  '\u2022': ' ',
  '\u2219': ' ',
  // Full-width ideographic space
  '\u3000': ' ',
  // Turned / inverted / phonetic Latin confusables (from Namida string_clean_utils)
  '\u01dd': 'e',
  '\u0250': 'a',
  '\u0254': 'c',
  '\u025f': 'f',
  '\u0265': 'h',
  '\u026f': 'm',
  '\u0279': 'r',
  '\u0287': 't',
  '\u028c': 'v',
  '\u028d': 'w',
  '\u028e': 'y',
  // Mathematical alphanumeric symbol holes (BMP Letterlike Symbols)
  '\u2102': 'C',
  '\u210a': 'g',
  '\u210b': 'H',
  '\u210c': 'H',
  '\u210d': 'H',
  '\u210e': 'h',
  '\u2110': 'I',
  '\u2111': 'I',
  '\u2112': 'L',
  '\u2113': 'l',
  '\u2115': 'N',
  '\u2119': 'P',
  '\u211a': 'Q',
  '\u211b': 'R',
  '\u211c': 'R',
  '\u211d': 'R',
  '\u2124': 'Z',
  '\u2128': 'Z',
  '\u212c': 'B',
  '\u212d': 'C',
  '\u212f': 'e',
  '\u2130': 'E',
  '\u2131': 'F',
  '\u2133': 'M',
  '\u2134': 'o'
};

/**
 * Mathematical Alphanumeric Symbols block ranges mapping to ASCII A-Z, a-z, 0-9.
 */
const MATH_ALPHANUM_RANGES: ReadonlyArray<readonly [start: number, end: number, base: number]> = [
  // Bold A-Z, a-z
  [0x1d400, 0x1d419, 0x41],
  [0x1d41a, 0x1d433, 0x61],
  // Italic A-Z, a-z
  [0x1d434, 0x1d44d, 0x41],
  [0x1d44e, 0x1d467, 0x61],
  // Bold Italic A-Z, a-z
  [0x1d468, 0x1d481, 0x41],
  [0x1d482, 0x1d49b, 0x61],
  // Script A-Z, a-z
  [0x1d49c, 0x1d4b5, 0x41],
  [0x1d4b6, 0x1d4cf, 0x61],
  // Bold Script A-Z, a-z
  [0x1d4d0, 0x1d4e9, 0x41],
  [0x1d4ea, 0x1d503, 0x61],
  // Fraktur A-Z, a-z
  [0x1d504, 0x1d51d, 0x41],
  [0x1d51e, 0x1d537, 0x61],
  // Double-Struck A-Z, a-z
  [0x1d538, 0x1d551, 0x41],
  [0x1d552, 0x1d56b, 0x61],
  // Bold Fraktur A-Z, a-z
  [0x1d56c, 0x1d585, 0x41],
  [0x1d586, 0x1d59f, 0x61],
  // Sans-Serif A-Z, a-z
  [0x1d5a0, 0x1d5b9, 0x41],
  [0x1d5ba, 0x1d5d3, 0x61],
  // Sans-Serif Bold A-Z, a-z
  [0x1d5d4, 0x1d5ed, 0x41],
  [0x1d5ee, 0x1d607, 0x61],
  // Sans-Serif Italic A-Z, a-z
  [0x1d608, 0x1d621, 0x41],
  [0x1d622, 0x1d63b, 0x61],
  // Sans-Serif Bold Italic A-Z, a-z
  [0x1d63c, 0x1d655, 0x41],
  [0x1d656, 0x1d66f, 0x61],
  // Monospace A-Z, a-z
  [0x1d670, 0x1d689, 0x41],
  [0x1d68a, 0x1d6a3, 0x61],
  // Bold, Double-Struck, Sans-Serif, Sans-Serif Bold, Monospace digits 0-9
  [0x1d7ce, 0x1d7d7, 0x30],
  [0x1d7d8, 0x1d7e1, 0x30],
  [0x1d7e2, 0x1d7eb, 0x30],
  [0x1d7ec, 0x1d7f5, 0x30],
  [0x1d7f6, 0x1d7ff, 0x30]
];

/**
 * Common noisy release/video suffixes appended to downloaded track titles.
 */
const TITLE_NOISE_PATTERNS: ReadonlyArray<RegExp> = [
  /\s*[([{\s]\s*(?:official\s+)?(?:music\s+|lyric\s+|lyrics\s+|audio\s+|hd\s+|4k\s+)?(?:video|audio|mv|m\/v|visualizer|lyrics?|clip|track|stream)\s*[)\]}\s]\s*/gi,
  /\s*[([{\s]\s*(?:hd|hq|4k|uhd|1080p|720p|60fps|hi-?res|lossless|flac|mp3|320\s*kbps|explicit|clean|topic)\s*[)\]}\s]\s*/gi
];

const TRACK_EXTENSION_RE = /\.(?:mp3|flac|m4a|aac|ogg|opus|wav|wma|alac|aiff|webm|mkv|mp4)$/i;

/**
 * Folds full-width ASCII/punctuation, curly quotes/dashes, circled/parenthesized/
 * squared Latin characters, mathematical alphanumeric symbols, and turned Latin
 * confusables into plain ASCII equivalents.
 */
export function foldConfusables(input: string): string {
  if (!input) return '';

  let out = '';
  for (const ch of input) {
    const mapped = CONFUSABLE_MAP[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }

    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      out += ch;
      continue;
    }

    // Full-width ASCII variants U+FF01..U+FF5E -> U+0021..U+007E
    if (cp >= 0xff01 && cp <= 0xff5e) {
      out += String.fromCharCode(cp - 0xfee0);
      continue;
    }

    // Parenthesized Latin small letters U+249C..U+24B5 -> a..z
    if (cp >= 0x249c && cp <= 0x24b5) {
      out += String.fromCharCode(0x61 + (cp - 0x249c));
      continue;
    }

    // Circled Latin capital letters U+24B6..U+24CF -> A..Z
    if (cp >= 0x24b6 && cp <= 0x24cf) {
      out += String.fromCharCode(0x41 + (cp - 0x24b6));
      continue;
    }

    // Circled Latin small letters U+24D0..U+24E9 -> a..z
    if (cp >= 0x24d0 && cp <= 0x24e9) {
      out += String.fromCharCode(0x61 + (cp - 0x24d0));
      continue;
    }

    // Circled digits 1..9 (U+2460..U+2468) and 0 (U+24EA)
    if (cp >= 0x2460 && cp <= 0x2468) {
      out += String.fromCharCode(0x31 + (cp - 0x2460));
      continue;
    }
    if (cp === 0x24ea) {
      out += '0';
      continue;
    }

    // Squared / Negative Circled / Negative Squared Latin capital letters
    if (cp >= 0x1f130 && cp <= 0x1f149) {
      out += String.fromCharCode(0x41 + (cp - 0x1f130));
      continue;
    }
    if (cp >= 0x1f150 && cp <= 0x1f169) {
      out += String.fromCharCode(0x41 + (cp - 0x1f150));
      continue;
    }
    if (cp >= 0x1f170 && cp <= 0x1f189) {
      out += String.fromCharCode(0x41 + (cp - 0x1f170));
      continue;
    }

    // Mathematical Alphanumeric Symbols (U+1D400..U+1D7FF)
    if (cp >= 0x1d400 && cp <= 0x1d7ff) {
      let replaced = false;
      for (const [start, end, base] of MATH_ALPHANUM_RANGES) {
        if (cp >= start && cp <= end) {
          out += String.fromCharCode(base + (cp - start));
          replaced = true;
          break;
        }
      }
      if (replaced) continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Strips Unicode diacritics using NFKD decomposition and removes combining
 * marks (including U+0300-U+036F), plus maps non-decomposing Latin characters
 * and ligatures (e.g. o-slash, l-stroke, eszett, ae, oe) to ASCII.
 */
export function stripDiacritics(input: string): string {
  if (!input) return '';

  const decomposed = input.normalize('NFKD').replace(COMBINING_MARKS_RE, '');
  let out = '';
  for (const ch of decomposed) {
    const mapped = NON_DECOMPOSING_DIACRITICS[ch];
    out += mapped !== undefined ? mapped : ch;
  }
  return out;
}

/**
 * Full string normalization: folds confusables, strips diacritics/combining
 * marks, removes zero-width characters, collapses whitespace to single spaces,
 * and trims leading/trailing whitespace. Preserves letter casing.
 */
export function normalizeString(input: string): string {
  if (!input) return '';
  const folded = foldConfusables(input);
  const stripped = stripDiacritics(folded);
  return stripped.replace(ZERO_WIDTH_RE, '').replace(WHITESPACE_RE, ' ').trim();
}

/**
 * Removes ASCII punctuation/symbols from text.
 */
export function removeSymbols(input: string): string {
  if (!input) return '';
  return input.replace(SYMBOLS_RE, '');
}

/**
 * Removes ASCII punctuation/symbols and all whitespace from text.
 */
export function removeSymbolsAndWhitespaces(input: string): string {
  if (!input) return '';
  return input.replace(SYMBOLS_AND_WHITESPACE_RE, '');
}

/**
 * Normalizes a track title and strips common media/download noise suffixes
 * such as `(Official Video)`, `[Official Audio]`, `(Lyrics)`, `[HD]`, or
 * trailing audio file extensions.
 */
export function cleanTrackTitle(input: string): string {
  if (!input) return '';
  let cleaned = normalizeString(input).replace(TRACK_EXTENSION_RE, '');
  for (const pattern of TITLE_NOISE_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ');
  }
  return cleaned.replace(WHITESPACE_RE, ' ').trim();
}

/**
 * Builds a deterministic lowercase, diacritic-free, symbol-stripped,
 * whitespace-collapsed search key suitable for indexing and fuzzy matching.
 */
export function buildSearchKey(input: string): string {
  if (!input) return '';
  const normalized = normalizeString(input).toLowerCase();
  return normalized.replace(SYMBOLS_RE, ' ').replace(WHITESPACE_RE, ' ').trim();
}
