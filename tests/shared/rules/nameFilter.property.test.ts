import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_BOAT_NAME_LENGTH } from '../../../src/shared/api';
import {
  BLOCKLIST,
  checkName,
  defaultName,
  normalizeName,
} from '../../../src/shared/rules/nameFilter';

// Feature: boat-yard, Property 25: Name filter
//
// For any string, `normalizeName` is idempotent. Every name accepted by
// `checkName` is 1-24 characters long, contains only allowed characters and
// contains no URL or `u/`/`r/` pattern. For any blocklisted word with random
// case, leetspeak substitutions and inserted separators, embedded in any
// string, `checkName` rejects the string. For any seed, `defaultName(seed)`
// is accepted.
//
// The character, link and mention checks below are written independently of
// rules/nameFilter.ts, from the rules documented there and in the design.
//
// **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6**

const RUNS = { numRuns: 200 };

// ---------------------------------------------------------------------------
// Independent checkers
// ---------------------------------------------------------------------------

const ALLOWED_PUNCTUATION = new Set([' ', "'", '-', '!', '?', '.', ',']);
const IS_LETTER = /^\p{L}$/u;
const IS_MARK = /^\p{M}$/u;
const IS_DIGIT = /^\p{Nd}$/u;

/** Letters, decimal digits, space and ' - ! ? . , plus at most two combining marks after a base character. */
function onlyAllowedChars(name: string): boolean {
  let marksInRow = 0;
  let first = true;
  for (const ch of name) {
    if (IS_MARK.test(ch)) {
      if (first) return false;
      marksInRow += 1;
      if (marksInRow > 2) return false;
    } else {
      marksInRow = 0;
      if (!IS_LETTER.test(ch) && !IS_DIGIT.test(ch) && !ALLOWED_PUNCTUATION.has(ch)) {
        return false;
      }
    }
    first = false;
  }
  return true;
}

const URL_TLDS = [
  'com', 'net', 'org', 'io', 'gg', 'ly', 'co', 'me', 'tv', 'xyz', 'app', 'dev',
  'info', 'biz', 'link', 'site', 'online', 'club', 'to', 'ru', 'uk', 'us',
];
const URL_PATTERNS: readonly RegExp[] = [
  /https?:/iu,
  /:\/\//u,
  /(?:^|[^\p{L}\p{Nd}])www\./iu,
  new RegExp(`[\\p{L}\\p{Nd}]\\.(?:${URL_TLDS.join('|')})(?:$|[^\\p{L}\\p{Nd}])`, 'iu'),
];
const MENTION_PATTERN = /(?:^|[^\p{L}\p{Nd}])\/?[ur]\//iu;

function looksLikeUrl(name: string): boolean {
  return URL_PATTERNS.some((pattern) => pattern.test(name));
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Pieces that mix valid name text with the things the filter must normalise or reject. */
const NAME_PIECES = [
  'a', 'B', 'z', 'Q', 'raft', 'Boat', 'Otter', 'é', 'Ñ', 'ü', 'ß', 'ボート', '丸', 'Ж', 'λ',
  '0', '7', '42', ' ', '  ', "'", '-', '!', '?', '.', ',',
  'Ａ', 'ｂ', '１', '．', '\u3000', '\u00a0', '\t', '\n', '\u2028', '\ufeff',
  'ﬁ', '\u0301', '\u0308\u0301', 'e\u0301', '\u1100\u1161',
  '_', '/', '@', '$', '#', '🚣', '\u200b', '\u0007',
  'www.', 'http:', '://', '.com', '.io', 'u/', 'r/', '/u/',
];

const arbPieceName = fc
  .array(fc.constantFrom(...NAME_PIECES), { maxLength: 14 })
  .map((pieces) => pieces.join(''));

/** Whitespace-heavy text: words separated and surrounded by runs of Unicode whitespace. */
const arbWhitespaceHeavy = fc
  .array(
    fc.oneof(
      fc.constantFrom('Raft', 'Ｂｏａｔ', 'x', '1'),
      fc
        .array(fc.constantFrom(' ', '\t', '\n', '\r', '\u3000', '\u00a0', '\u2003', '\ufeff', '\u2029'), {
          minLength: 1,
          maxLength: 4,
        })
        .map((ws) => ws.join(''))
    ),
    { maxLength: 10 }
  )
  .map((parts) => parts.join(''));

/** Fullwidth forms of printable ASCII (U+FF01-U+FF5E) mixed with ASCII. */
const arbFullwidth = fc
  .array(fc.integer({ min: 0x21, max: 0x7e }), { maxLength: 20 })
  .chain((codes) =>
    fc.array(fc.boolean(), { minLength: codes.length, maxLength: codes.length }).map((wide) =>
      codes.map((code, i) => String.fromCharCode(wide[i] === true ? code + 0xfee0 : code)).join('')
    )
  );

const arbAnyText = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 40 }),
  fc.string({ unit: 'grapheme', maxLength: 30 }),
  arbPieceName,
  arbWhitespaceHeavy,
  arbFullwidth
);

/** Leetspeak substitutions the filter documents: 0→o 1→i 3→e 4→a 5→s 7→t @→a $→s !→i. */
const LEET_FOR: ReadonlyMap<string, readonly string[]> = new Map([
  ['o', ['0']],
  ['i', ['1', '!']],
  ['e', ['3']],
  ['a', ['4', '@']],
  ['s', ['5', '$']],
  ['t', ['7']],
]);

const COMBINING_ACCENTS = ['\u0301', '\u0300', '\u0308', '\u0302'];

/**
 * Separators the folded form drops between letters, all allowed name
 * characters. An underscore (not allowed, so the name is rejected as bad
 * characters) is mixed in occasionally. `!` is excluded because the filter
 * reads it as leetspeak for `i`.
 *
 * `anywhere` words may be split by any separator, spaces included. For
 * `wholeWord` words the filter documents spaces as word boundaries, so a
 * space may split the word only when every letter is spaced out ("a s s");
 * a word split by a space at an arbitrary point ("co ck") is a documented
 * limitation that avoids rejecting names such as "Go Ok Raft".
 */
const SEPARATORS = [' ', '.', '-', "'", ',', '?'];
const NON_SPACE_SEPARATORS = ['.', '-', "'", ',', '?'];

type LetterStyle = {
  upper: boolean;
  leet: number | undefined;
  extra: number;
  accent: string | undefined;
  fullwidth: boolean;
  separator: string | undefined;
};

const arbLetterStyle = (separators: readonly string[]): fc.Arbitrary<LetterStyle> =>
  fc.record({
    upper: fc.boolean(),
    leet: fc.option(fc.nat({ max: 7 }), { nil: undefined, freq: 2 }),
    extra: fc.oneof(
      { weight: 3, arbitrary: fc.constant(0) },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: 2 }) }
    ),
    accent: fc.option(fc.constantFrom(...COMBINING_ACCENTS), { nil: undefined, freq: 6 }),
    fullwidth: fc.boolean(),
    separator: fc.option(
      fc.oneof(
        { weight: 12, arbitrary: fc.constantFrom(...separators) },
        { weight: 1, arbitrary: fc.constant('_') }
      ),
      { nil: undefined, freq: 2 }
    ),
  });

function widen(ch: string): string {
  const code = ch.charCodeAt(0);
  return ch.length === 1 && code >= 0x21 && code <= 0x7e ? String.fromCharCode(code + 0xfee0) : ch;
}

/**
 * Obfuscates a blocked word: each letter keeps its own position and may be
 * repeated (so every letter appears at least as often as in the word, and a
 * doubled letter stays doubled), upper-cased, replaced by a leetspeak
 * character, accented, written fullwidth, and followed by a separator.
 */
function obfuscate(word: string, styles: readonly LetterStyle[]): string {
  const letters = [...word];
  let out = '';
  letters.forEach((letter, i) => {
    const style = styles[i];
    if (style === undefined) {
      out += letter;
      return;
    }
    const leetOptions = LEET_FOR.get(letter);
    const leet =
      style.leet !== undefined && leetOptions !== undefined
        ? leetOptions[style.leet % leetOptions.length]
        : undefined;
    let ch = leet ?? (style.upper ? letter.toUpperCase() : letter);
    if (style.fullwidth) ch = widen(ch);
    if (leet === undefined && style.accent !== undefined) ch += style.accent;
    out += ch.repeat(1 + style.extra);
    if (i < letters.length - 1 && style.separator !== undefined) out += style.separator;
  });
  return out;
}

const arbObfuscated = (words: readonly string[], separators: readonly string[] = SEPARATORS) =>
  fc.constantFrom(...words).chain((word) =>
    fc
      .array(arbLetterStyle(separators), { minLength: [...word].length, maxLength: [...word].length })
      .map((styles) => ({ word, text: obfuscate(word, styles) }))
  );

/** Every letter spaced out ("a  s s"), each letter otherwise obfuscated as above. */
const arbSpacedOut = (words: readonly string[]) =>
  fc.constantFrom(...words).chain((word) =>
    fc
      .record({
        styles: fc.array(arbLetterStyle(NON_SPACE_SEPARATORS), {
          minLength: [...word].length,
          maxLength: [...word].length,
        }),
        gap: fc.constantFrom(' ', '  ', ' . ', ' - '),
      })
      .map(({ styles, gap }) => ({
        word,
        text: [...word]
          .map((letter, i) => obfuscate(letter, styles.slice(i, i + 1)))
          .join(gap),
      }))
  );

const BENIGN_WORDS = ['', '', 'Big', 'Old', 'The', 'Raft', 'Boat', 'Captain', 'Tug', 'Jolly', 'A', 'Mr.', '7', 'Wave', 'Ｓｕｎ'];
const arbBenign = fc.constantFrom(...BENIGN_WORDS);

/** `anywhere` words may be glued to the surrounding text or separated from it. */
const arbAnywhereName = fc
  .record({
    prefix: arbBenign,
    before: fc.constantFrom('', ' ', '-', '.'),
    blocked: arbObfuscated(BLOCKLIST.anywhere),
    after: fc.constantFrom('', ' ', '-', '.'),
    suffix: arbBenign,
  })
  .map(({ prefix, before, blocked, after, suffix }) => ({
    word: blocked.word,
    name: `${prefix}${before}${blocked.text}${after}${suffix}`,
  }));

/** `wholeWord` words sit at a word boundary: the string ends, spaces or punctuation. */
const WORD_BOUNDARIES = [' ', '  ', '-', ', ', '! ', '? ', "'", '.', ' - '];
const arbWholeWordName = fc
  .record({
    prefix: arbBenign,
    before: fc.constantFrom(...WORD_BOUNDARIES),
    blocked: fc.oneof(
      { weight: 3, arbitrary: arbObfuscated(BLOCKLIST.wholeWord, NON_SPACE_SEPARATORS) },
      { weight: 1, arbitrary: arbSpacedOut(BLOCKLIST.wholeWord) }
    ),
    after: fc.constantFrom(...WORD_BOUNDARIES),
    suffix: arbBenign,
  })
  .map(({ prefix, before, blocked, after, suffix }) => ({
    word: blocked.word,
    name: `${prefix === '' ? '' : prefix + before}${blocked.text}${suffix === '' ? '' : after + suffix}`,
  }));

function expectRejected(name: string): void {
  const result = checkName(name);
  expect(result.ok, `accepted ${JSON.stringify(name)}`).toBe(false);
  const normalised = normalizeName(name);
  const otherwiseValid =
    normalised.length >= 1 &&
    normalised.length <= MAX_BOAT_NAME_LENGTH &&
    onlyAllowedChars(normalised) &&
    !looksLikeUrl(normalised) &&
    !MENTION_PATTERN.test(normalised);
  if (otherwiseValid) expect(result).toEqual({ ok: false, reason: 'blocked' });
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe('Property 25: Name filter', () => {
  it('normalizeName is idempotent', () => {
    fc.assert(
      fc.property(arbAnyText, (raw) => {
        const once = normalizeName(raw);
        expect(normalizeName(once)).toBe(once);
      }),
      { numRuns: 500 }
    );
  });

  it('accepted names are 1-24 characters, use only allowed characters and hold no URL or mention', () => {
    fc.assert(
      fc.property(fc.oneof(arbAnyText, arbPieceName, arbPieceName), (raw) => {
        const result = checkName(raw);
        if (!result.ok) return;
        const { name } = result;
        expect(name).toBe(normalizeName(raw));
        expect(name.length).toBeGreaterThanOrEqual(1);
        expect(name.length).toBeLessThanOrEqual(MAX_BOAT_NAME_LENGTH);
        expect(onlyAllowedChars(name), name).toBe(true);
        expect(looksLikeUrl(name), name).toBe(false);
        expect(MENTION_PATTERN.test(name), name).toBe(false);
        // Stable: the stored name passes again unchanged.
        expect(normalizeName(name)).toBe(name);
        expect(checkName(name)).toEqual({ ok: true, name });
      }),
      { numRuns: 1000 }
    );
  });

  it('rejects obfuscated `anywhere` words embedded in any text', () => {
    fc.assert(
      fc.property(arbAnywhereName, ({ name }) => expectRejected(name)),
      RUNS
    );
  });

  it('rejects obfuscated `wholeWord` words that stand as a word of the name', () => {
    fc.assert(
      fc.property(arbWholeWordName, ({ name }) => expectRejected(name)),
      RUNS
    );
  });

  it('rejects obfuscated blocked words inside arbitrary text', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary', maxLength: 10 }),
        arbObfuscated(BLOCKLIST.anywhere),
        fc.string({ unit: 'binary', maxLength: 10 }),
        (before, blocked, after) => {
          expect(checkName(`${before}${blocked.text}${after}`).ok).toBe(false);
        }
      ),
      RUNS
    );
  });

  it('defaultName(seed) is accepted for any 32-bit seed', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.integer(), fc.nat({ max: 0xffff_ffff })),
        (seed) => {
          const name = defaultName(seed);
          expect(checkName(name)).toEqual({ ok: true, name });
        }
      ),
      RUNS
    );
  });
});
