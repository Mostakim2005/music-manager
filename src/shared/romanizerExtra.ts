// Pure TypeScript Korean Hangul Revised Romanization utilities.
// Uses algorithmic Unicode Hangul syllable decomposition (\uAC00-\uD7A3)
// with zero external dependencies and zero CJK characters.

const HANGUL_SYLLABLE_START = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const HANGUL_COMPAT_JAMO_START = 0x3131;
const HANGUL_COMPAT_JAMO_END = 0x3163;

const VOWEL_COUNT = 21;
const FINAL_COUNT = 28;
const INITIAL_STRIDE = VOWEL_COUNT * FINAL_COUNT; // 588

const HANGUL_RANGE_REGEX = /[\uAC00-\uD7A3\u3131-\u3163]/;

// 19 leading consonants (Choseong), Revised Romanization of Korean
const INITIAL_CONSONANTS: readonly string[] = [
  'g',
  'kk',
  'n',
  'd',
  'tt',
  'r',
  'm',
  'b',
  'pp',
  's',
  'ss',
  '',
  'j',
  'jj',
  'ch',
  'k',
  't',
  'p',
  'h'
];

// 21 medial vowels (Jungseong), Revised Romanization of Korean
const MEDIAL_VOWELS: readonly string[] = [
  'a',
  'ae',
  'ya',
  'yae',
  'eo',
  'e',
  'yeo',
  'ye',
  'o',
  'wa',
  'wae',
  'oe',
  'yo',
  'u',
  'wo',
  'we',
  'wi',
  'yu',
  'eu',
  'ui',
  'i'
];

// 28 trailing consonants (Jongseong, index 0 = none), Revised Romanization of Korean
const FINAL_CONSONANTS: readonly string[] = [
  '',
  'k',
  'k',
  'k',
  'n',
  'n',
  'n',
  't',
  'l',
  'k',
  'm',
  'l',
  'l',
  'l',
  'p',
  'l',
  'm',
  'p',
  'p',
  't',
  't',
  'ng',
  't',
  't',
  'k',
  't',
  'p',
  't'
];

// 51 Hangul Compatibility Jamo (\u3131-\u3163) for standalone consonants/vowels
const COMPAT_JAMO_MAP: readonly string[] = [
  'g',
  'kk',
  'gs',
  'n',
  'nj',
  'nh',
  'd',
  'tt',
  'r',
  'lg',
  'lm',
  'lb',
  'ls',
  'lt',
  'lp',
  'lh',
  'm',
  'b',
  'pp',
  'bs',
  's',
  'ss',
  '',
  'j',
  'jj',
  'ch',
  'k',
  't',
  'p',
  'h',
  'a',
  'ae',
  'ya',
  'yae',
  'eo',
  'e',
  'yeo',
  'ye',
  'o',
  'wa',
  'wae',
  'oe',
  'yo',
  'u',
  'wo',
  'we',
  'wi',
  'yu',
  'eu',
  'ui',
  'i'
];

/**
 * Returns true if the input string contains any Korean Hangul syllable or compatibility jamo.
 */
export function hasHangul(text: string): boolean {
  if (!text) return false;
  return HANGUL_RANGE_REGEX.test(text);
}

/**
 * Converts Korean Hangul syllables (\uAC00-\uD7A3) and compatibility jamo (\u3131-\u3163)
 * into Revised Romanization of Korean using pure algorithmic Unicode decomposition.
 * Non-Hangul characters (Latin text, digits, whitespace, punctuation) pass through unchanged.
 */
export function romanizeHangul(text: string): string {
  if (!text) return '';

  let result = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    if (code >= HANGUL_SYLLABLE_START && code <= HANGUL_SYLLABLE_END) {
      const syllableIndex = code - HANGUL_SYLLABLE_START;
      const initialIndex = Math.floor(syllableIndex / INITIAL_STRIDE);
      const vowelIndex = Math.floor((syllableIndex % INITIAL_STRIDE) / FINAL_COUNT);
      const finalIndex = syllableIndex % FINAL_COUNT;

      result +=
        INITIAL_CONSONANTS[initialIndex] +
        MEDIAL_VOWELS[vowelIndex] +
        FINAL_CONSONANTS[finalIndex];
      continue;
    }

    if (code >= HANGUL_COMPAT_JAMO_START && code <= HANGUL_COMPAT_JAMO_END) {
      result += COMPAT_JAMO_MAP[code - HANGUL_COMPAT_JAMO_START];
      continue;
    }

    result += text[i];
  }

  return result;
}
