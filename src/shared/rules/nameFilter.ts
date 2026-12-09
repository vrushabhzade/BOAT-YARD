import { MAX_BOAT_NAME_LENGTH, type NameRejection } from '../api';
import { nextInt, seedPrng } from '../sim/prng';
import blocklistJson from './blocklist.json';

// Name_Filter for Boat_Names (Req 16.1-16.4, 16.6). Shared so the Client can
// check a name while the player types and the Server applies exactly the same
// rules to whatever it receives.
//
// Normalisation (Req 16.2): Unicode NFKC (fullwidth and other compatibility
// forms become plain characters), whitespace runs become one space, and
// surrounding whitespace is trimmed. normalizeName is idempotent.
//
// A normalised name is accepted when, in this order:
// - it is 1-24 characters long, counted in UTF-16 code units, which is what
//   the stored-record schema and the HTML input's maxLength count (Req 16.1);
// - it contains no URL (`http:`, `://`, `www.`, or a `.com`-style domain
//   ending) and no Reddit `u/` or `r/` reference (Req 16.4);
// - it contains only letters (any script, with at most two combining marks
//   in a row), decimal digits, spaces and the punctuation ' - ! ? . ,
//   (Req 16.4). Emoji, symbols, control and format characters (such as
//   zero-width spaces) are rejected;
// - it contains no blocked word (Req 16.3).
//
// Blocklist matching works on a folded form: NFKC, lower case, accents
// stripped, the substitutions 0→o 1→i 3→e 4→a 5→s 7→t @→a $→s !→i, and every
// remaining non-letter removed (so spaces, dots and dashes between letters do
// not hide a word). blocklist.json has two lists:
// - `anywhere`: words rejected wherever they appear in the folded name.
//   Removing separators means a blocked word spread across two words of a
//   name is also caught, at the cost of rare false positives ("Fish It").
// - `wholeWord`: short words that are also parts of innocent words ("ass" in
//   "Bass", "coon" in "Raccoon", "rape" in "Grape"). They are rejected only
//   when the whole name, a whole word of the name (pieces of one word joined
//   by punctuation count, so "Boat-a.s.s" is caught), or a run of
//   single-letter words ("Big a s s Raft") folds to the word.
// In both lists repeated letters in the name are tolerated ("fuuuck"), which
// is the design's "repeated letters collapsed", except that a doubled letter
// in a blocked word must stay doubled, so "Niger" is not "nigger" and "as"
// is not "ass".
// The list ships in the Client bundle as well, which is acceptable: it is a
// common-profanity list, not a secret.

export type { NameRejection };

export type NameCheck =
  | { ok: true; name: string }
  | { ok: false; reason: NameRejection };

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

function normalizeOnce(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

/** NFKC, whitespace runs collapsed to one space, trimmed (Req 16.2). Idempotent. */
export function normalizeName(raw: string): string {
  // One pass is a fixed point for all realistic input; the loop guarantees
  // idempotence even for odd sequences where NFKC re-introduces whitespace.
  let current = normalizeOnce(raw);
  for (let i = 0; i < 4; i++) {
    const next = normalizeOnce(current);
    if (next === current) return current;
    current = next;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Character, link and mention rules
// ---------------------------------------------------------------------------

const ALLOWED = /^[\p{L}\p{M}\p{Nd} '\-!?.,]+$/u;
const MARK_RUN = /\p{M}{3,}/u;
const LEADING_MARK = /^\p{M}/u;

const TLDS = [
  'com', 'net', 'org', 'io', 'gg', 'ly', 'co', 'me', 'tv', 'xyz', 'app', 'dev',
  'info', 'biz', 'link', 'site', 'online', 'club', 'to', 'ru', 'uk', 'us',
];
const LINK = new RegExp(
  `https?:|:\\/\\/|\\bwww\\.|(?<=[\\p{L}\\p{Nd}])\\.(?:${TLDS.join('|')})(?![\\p{L}\\p{Nd}])`,
  'iu'
);
const MENTION = /(?:^|[^\p{L}\p{Nd}])\/?[ur]\//iu;

function hasAllowedChars(name: string): boolean {
  return ALLOWED.test(name) && !MARK_RUN.test(name) && !LEADING_MARK.test(name);
}

// ---------------------------------------------------------------------------
// Blocklist
// ---------------------------------------------------------------------------

const LEET: ReadonlyMap<string, string> = new Map([
  ['0', 'o'],
  ['1', 'i'],
  ['3', 'e'],
  ['4', 'a'],
  ['5', 's'],
  ['7', 't'],
  ['@', 'a'],
  ['$', 's'],
  ['!', 'i'],
]);

const LETTER = /^\p{L}$/u;

/**
 * Folded form used for blocklist matching: NFKC, lower case, accents
 * stripped, leetspeak mapped, and only letters kept.
 */
export function foldName(text: string): string {
  const base = text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  let out = '';
  for (const ch of base) {
    const mapped = LEET.get(ch) ?? ch;
    if (LETTER.test(mapped)) out += mapped;
  }
  return out;
}

/**
 * Pattern source for a folded word in which every letter may repeat:
 * "fuck" → `f+u+c+k+`. This is the same as collapsing repeated letters in
 * the name, except that a doubled letter in the word must stay doubled, so
 * "Niger" does not match "nigger" and "as" does not match "ass".
 */
function repeatedLetters(word: string): string {
  return [...word].map((ch) => `${ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}+`).join('');
}

function foldedWords(words: readonly string[]): string[] {
  return words.map((word) => foldName(word)).filter((word) => word.length > 0);
}

/** The `anywhere` words as unanchored patterns. */
const ANYWHERE: readonly RegExp[] = foldedWords(blocklistJson.anywhere).map(
  (word) => new RegExp(repeatedLetters(word), 'u')
);

/** The `wholeWord` words as anchored patterns. */
const WHOLE_WORD: readonly RegExp[] = foldedWords(blocklistJson.wholeWord).map(
  (word) => new RegExp(`^${repeatedLetters(word)}$`, 'u')
);

/** Every blocklist entry, as written in blocklist.json. */
export const BLOCKLIST: Readonly<{
  anywhere: readonly string[];
  wholeWord: readonly string[];
}> = Object.freeze({
  anywhere: Object.freeze([...blocklistJson.anywhere]),
  wholeWord: Object.freeze([...blocklistJson.wholeWord]),
});

const SPACE_SPLIT = /\s+/u;
// Punctuation that may separate words. `!` is also leetspeak for `i`
// ("d!ck"), so tokens are cut three ways: `!` as punctuation, `!` as a
// letter, and `!` as a letter except at the ends of a space-separated word
// (so "ch!nk! Big" is read as "ch!nk" followed by an exclamation mark).
type PunctSplit = { split: RegExp; trimBang: boolean };
const PUNCT_SPLITS: readonly PunctSplit[] = [
  { split: /[-'.,?!]+/u, trimBang: false },
  { split: /[-'.,?]+/u, trimBang: false },
  { split: /[-'.,?]+/u, trimBang: true },
];
const EDGE_BANGS = /^!+(?=[^!])|(?<=[^!])!+$/gu;
// A token made of one letter, possibly repeated ("a", "ss").
const SINGLE_LETTER = /^(\p{L})\1*$/u;

function isWholeWordBlocked(folded: string): boolean {
  return folded.length > 0 && WHOLE_WORD.some((pattern) => pattern.test(folded));
}

type Token = { folded: string; word: number };

function tokenize(name: string, { split, trimBang }: PunctSplit): Token[] {
  const tokens: Token[] = [];
  name.split(SPACE_SPLIT).forEach((raw, word) => {
    // A word that is only "!" stays, so "t ! t" still reads as "tit".
    const spaceWord = trimBang ? raw.replace(EDGE_BANGS, '') : raw;
    for (const piece of spaceWord.split(split)) {
      const folded = foldName(piece);
      if (folded.length > 0) tokens.push({ folded, word });
    }
  });
  return tokens;
}

/**
 * Whole-word check over the tokens of a name. A blocked word is found when
 * it is spelled by consecutive punctuation-separated pieces of one
 * space-separated word ("Ass", "Boat-a.s.s", "Big-d!ck"), or by consecutive
 * single-letter tokens anywhere ("Big a s s Raft"). A word split by a space
 * at an arbitrary point ("co ck") is not joined, because joining neighbouring
 * words would reject innocent names such as "Go Ok Raft".
 */
function hasWholeWordRun(tokens: readonly Token[]): boolean {
  for (let start = 0; start < tokens.length; start++) {
    const first = tokens[start];
    if (first === undefined) continue;
    let sameWord = '';
    let letters = '';
    let lettersOpen = true;
    for (let end = start; end < tokens.length; end++) {
      const token = tokens[end];
      if (token === undefined) break;
      if (token.word === first.word) {
        sameWord += token.folded;
        if (isWholeWordBlocked(sameWord)) return true;
      }
      lettersOpen = lettersOpen && SINGLE_LETTER.test(token.folded);
      if (lettersOpen) {
        letters += token.folded;
        if (end > start && isWholeWordBlocked(letters)) return true;
      }
      if (token.word !== first.word && !lettersOpen) break;
    }
  }
  return false;
}

/** True when the (normalised) name contains a blocked word (Req 16.3). */
export function containsBlockedWord(name: string): boolean {
  const folded = foldName(name);
  if (ANYWHERE.some((pattern) => pattern.test(folded))) return true;
  // Whole words: the whole name, then runs of its tokens (see hasWholeWordRun).
  if (isWholeWordBlocked(folded)) return true;
  return PUNCT_SPLITS.some((punct) => hasWholeWordRun(tokenize(name, punct)));
}

// ---------------------------------------------------------------------------
// checkName
// ---------------------------------------------------------------------------

/**
 * Normalises and checks a Boat_Name. On success `name` is the normalised
 * name to store and show.
 */
export function checkName(raw: string): NameCheck {
  const name = normalizeName(raw);
  if (name.length === 0) return { ok: false, reason: 'empty' };
  if (name.length > MAX_BOAT_NAME_LENGTH) return { ok: false, reason: 'too_long' };
  if (LINK.test(name)) return { ok: false, reason: 'link' };
  if (MENTION.test(name)) return { ok: false, reason: 'mention' };
  if (!hasAllowedChars(name)) return { ok: false, reason: 'bad_chars' };
  if (containsBlockedWord(name)) return { ok: false, reason: 'blocked' };
  return { ok: true, name };
}

// ---------------------------------------------------------------------------
// Default names (Req 16.6)
// ---------------------------------------------------------------------------

export const DEFAULT_NAME_ADJECTIVES: readonly string[] = Object.freeze([
  'Jolly', 'Brave', 'Sunny', 'Lucky', 'Merry', 'Plucky', 'Cozy', 'Swift',
  'Sturdy', 'Bouncy', 'Breezy', 'Dapper', 'Gentle', 'Golden', 'Happy', 'Mighty',
  'Nimble', 'Rosy', 'Snug', 'Zippy',
]);

export const DEFAULT_NAME_NOUNS: readonly string[] = Object.freeze([
  'Otter', 'Puffin', 'Barge', 'Paddle', 'Pelican', 'Heron', 'Beaver', 'Dinghy',
  'Pebble', 'Lily', 'Willow', 'Ferry', 'Bobber', 'Clover', 'Minnow', 'Muffin',
  'Nutmeg', 'Pickle', 'Tugboat', 'Walrus',
]);

/** Largest number appended to a default name. */
export const DEFAULT_NAME_MAX_NUMBER = 99;

/**
 * A safe generated Boat_Name such as "Jolly Otter 42": an adjective and a
 * noun from fixed lists and a number from 1 to 99, chosen by the seeded PRNG.
 * Every combination passes checkName.
 */
export function defaultName(seed: number): string {
  let state = seedPrng(seed);
  const adjective = nextInt(state, DEFAULT_NAME_ADJECTIVES.length);
  state = adjective.state;
  const noun = nextInt(state, DEFAULT_NAME_NOUNS.length);
  state = noun.state;
  const number = nextInt(state, DEFAULT_NAME_MAX_NUMBER);
  return `${DEFAULT_NAME_ADJECTIVES[adjective.value] ?? 'Jolly'} ${
    DEFAULT_NAME_NOUNS[noun.value] ?? 'Otter'
  } ${number.value + 1}`;
}
