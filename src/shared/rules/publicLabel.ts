import { fnv1a } from '../sim/prng';

// Public labels for players (Req 15.5, 18.6-18.8).
//
// A player who opted in (Display_Name_Opt_In) appears under their plain
// Reddit username, without a "u/" prefix: the label is app-rendered text,
// and a bare name does not read as a mention or link. Everyone else, and an
// opted-in player whose username is missing or malformed, appears under an
// anonymous label such as "Rafter #4F2K" derived from the userId only.
//
// The anonymous label never contains the username, compared without case.
// A valid Reddit username is 3-20 characters from [A-Za-z0-9_-], so it can
// only occur inside one of the label's words or its 4-character hash (the
// " #" between them is not a username character). The candidate words have
// pairwise disjoint 3-letter substrings, so a username can sit inside at
// most one of them, and each later candidate also gets a fresh hash. The
// first candidate that does not contain the username is used. For a given
// userId the label is stable: callers on the Server pass the username only
// when it is stored, and a username that is not inside candidate 0, which
// is nearly every username, always gets candidate 0.

/** Reddit usernames: 3-20 letters, digits, '_' or '-'. */
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,20}$/;

/** True for a string that has the shape of a Reddit username. */
export function isValidUsername(name: string): boolean {
  return USERNAME_PATTERN.test(name);
}

/** Words of the anonymous label; no two share a 3-letter substring. */
const LABEL_WORDS = ['Rafter', 'Paddler', 'Sailor', 'Deckhand', 'Skipper'] as const;

/** Candidates tried before falling back to the first one. */
const MAX_CANDIDATES = 20;

function hashTag(seed: string): string {
  return fnv1a(seed).toString(36).padStart(7, '0').slice(-4).toUpperCase();
}

function candidate(userId: string, index: number): string {
  const word = LABEL_WORDS[index % LABEL_WORDS.length] ?? LABEL_WORDS[0];
  const tag = hashTag(index === 0 ? userId : `${userId}#${index}`);
  return `${word} #${tag}`;
}

/**
 * The anonymous label of `userId`, avoiding `avoid` (the player's username,
 * when known) as a case-insensitive substring.
 */
export function anonymousLabel(userId: string, avoid?: string): string {
  const first = candidate(userId, 0);
  const needle = avoid?.toLowerCase();
  if (needle === undefined || needle === '') return first;
  for (let i = 0; i < MAX_CANDIDATES; i++) {
    const label = candidate(userId, i);
    if (!label.toLowerCase().includes(needle)) return label;
  }
  return first;
}

/**
 * The label shown for `userId` in public responses: the username when the
 * player opted in and the username is valid, otherwise the anonymous label.
 */
export function publicLabel(userId: string, optIn: boolean, username?: string): string {
  if (optIn && username !== undefined && isValidUsername(username)) return username;
  return anonymousLabel(userId, username);
}
