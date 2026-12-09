import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/server/deps';
import { keys } from '../../../src/server/redis/keys';
import { labelsFor } from '../../../src/server/services/players';
import {
  anonymousLabel,
  isValidUsername,
  publicLabel,
} from '../../../src/shared/rules/publicLabel';
import { FakeRedis } from '../../fakes/fakeRedis';

// Feature: boat-yard, Property 24: Username privacy
//
// For any userId and username, `publicLabel(userId, false, username)` never
// contains the username and is a stable anonymous label for that userId.
// `publicLabel(userId, true, username)` returns the username.
//
// "Stable" is checked as: the same inputs always give the same label, and
// the label equals `anonymousLabel(userId)` (which depends on the userId
// only) whenever that label does not contain the username. Only a username
// that sits inside the default label moves the player to a fallback label.
//
// An opted-in player whose username is not Reddit-shaped stays anonymous.
// Such strings are generated with at least one username character: the
// empty string, or a string of only " " and "#", is part of every label by
// construction and is not something Reddit can return as a username.
//
// **Validates: Requirements 15.5, 18.7**

const RUNS = { numRuns: 200 };

const LABEL_SHAPE = /^(Rafter|Paddler|Sailor|Deckhand|Skipper) #[0-9A-Z]{4}$/;
const USERNAME_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
const HAS_USERNAME_CHAR = /[A-Za-z0-9_-]/;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

function charsOf(alphabet: string, minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...alphabet.split('')), { minLength, maxLength })
    .map((chars) => chars.join(''));
}

/** Reddit-style userIds: `t2_` and base36. */
const arbUserId = charsOf('0123456789abcdefghijklmnopqrstuvwxyz', 1, 10).map((s) => `t2_${s}`);

/** Applies random upper/lower case to each character. */
function randomCase(base: string): fc.Arbitrary<string> {
  return fc
    .array(fc.boolean(), { minLength: base.length, maxLength: base.length })
    .map((upper) =>
      base
        .split('')
        .map((ch, i) => (upper[i] === true ? ch.toUpperCase() : ch.toLowerCase()))
        .join('')
    );
}

/** A random-case substring of `piece` with length at least `minLength`. */
function substringOf(piece: string, minLength: number): fc.Arbitrary<string> {
  const min = Math.min(minLength, piece.length);
  return fc
    .integer({ min, max: piece.length })
    .chain((length) => fc.integer({ min: 0, max: piece.length - length }).map((start) => piece.slice(start, start + length)))
    .chain(randomCase);
}

/**
 * Valid usernames (3-20 username characters) taken from the pieces of a
 * label: its word or its 4-character hash.
 */
function insideLabel(label: string): fc.Arbitrary<string> {
  const pieces = label.split(' #').filter((p) => p.length >= 3);
  return fc.constantFrom(...pieces).chain((piece) => substringOf(piece, 3));
}

const FIXED_ADVERSARIAL = [
  'Rafter',
  'Raft',
  'aft',
  'ter',
  'Sail',
  'Sailor',
  'Paddler',
  'Deck',
  'Deckhand',
  'Skipper',
  'per',
  'and',
  '4F2K',
  '000',
  'AAAA',
];

const arbRandomValid = charsOf(USERNAME_CHARS, 3, 20);

/** Strings that are not Reddit-shaped but contain a username character. */
const arbInvalid = fc
  .oneof(
    fc.string({ minLength: 1, maxLength: 30 }),
    charsOf(USERNAME_CHARS, 1, 2),
    charsOf(USERNAME_CHARS, 21, 30),
    arbRandomValid.map((u) => `u/${u}`),
    arbRandomValid.map((u) => `${u} x`),
    fc.constantFrom('r #', 'er #', 'Ra', 'er', 'Rafter #', '#A')
  )
  .filter((s) => !isValidUsername(s) && HAS_USERNAME_CHAR.test(s));

type Case = { userId: string; username: string };

/** A userId with a username chosen to collide with labels where possible. */
const arbCase: fc.Arbitrary<Case> = fc.tuple(arbUserId, arbUserId).chain(([userId, otherId]) => {
  const first = anonymousLabel(userId);
  const word = first.split(' #')[0] ?? first;
  // The first fallback: the label used when the username is the first word.
  const fallback = anonymousLabel(userId, word);
  return fc
    .oneof(
      arbRandomValid,
      fc.constantFrom(...FIXED_ADVERSARIAL).chain(randomCase),
      insideLabel(first),
      insideLabel(fallback),
      insideLabel(anonymousLabel(otherId)),
      arbInvalid
    )
    .map((username) => ({ userId, username }));
});

function contains(label: string, username: string): boolean {
  return label.toLowerCase().includes(username.toLowerCase());
}

// ---------------------------------------------------------------------------
// publicLabel
// ---------------------------------------------------------------------------

describe('Property 24: Username privacy (publicLabel)', () => {
  it('without opt-in, the label is anonymous, stable and never contains the username', () => {
    fc.assert(
      fc.property(arbCase, ({ userId, username }) => {
        const label = publicLabel(userId, false, username);
        expect(label).toMatch(LABEL_SHAPE);
        expect(label).not.toBe(username);
        expect(contains(label, username)).toBe(false);
        // Same inputs, same label.
        expect(publicLabel(userId, false, username)).toBe(label);
        // The username only matters when it is inside the default label.
        const base = anonymousLabel(userId);
        if (!contains(base, username)) expect(label).toBe(base);
      }),
      RUNS
    );
  });

  it('without a username, the label is the default anonymous label for that userId', () => {
    fc.assert(
      fc.property(arbUserId, fc.boolean(), (userId, optIn) => {
        const label = publicLabel(userId, optIn);
        expect(label).toBe(anonymousLabel(userId));
        expect(label).toMatch(LABEL_SHAPE);
      }),
      RUNS
    );
  });

  it('with opt-in, a valid username is shown exactly and an invalid one stays anonymous', () => {
    fc.assert(
      fc.property(arbCase, ({ userId, username }) => {
        const label = publicLabel(userId, true, username);
        if (isValidUsername(username)) {
          expect(label).toBe(username);
        } else {
          expect(label).toBe(publicLabel(userId, false, username));
          expect(contains(label, username)).toBe(false);
        }
      }),
      RUNS
    );
  });
});

// ---------------------------------------------------------------------------
// labelsFor on the Server
// ---------------------------------------------------------------------------

type StoredPlayer = {
  userId: string;
  stored: boolean;
  showUsername: boolean;
  username: string | undefined;
};

const arbPlayers: fc.Arbitrary<StoredPlayer[]> = fc.uniqueArray(
  fc.record({
    userId: arbUserId,
    stored: fc.boolean(),
    showUsername: fc.boolean(),
    username: fc.option(fc.oneof(arbRandomValid, arbInvalid), { nil: undefined }),
  }),
  { minLength: 1, maxLength: 8, selector: (p) => p.userId }
);

const silentLog: Logger = { info: () => {}, warn: () => {}, error: () => {} };

describe('Property 24: Username privacy (labelsFor)', () => {
  it('shows the username only for players who opted in with a valid stored username', async () => {
    await fc.assert(
      fc.asyncProperty(arbPlayers, arbUserId, async (players, strangerId) => {
        const redis = new FakeRedis();
        for (const p of players) {
          if (!p.stored) continue;
          const profile = {
            streak: 0,
            longest: 0,
            showUsername: p.showUsername,
            ...(p.username === undefined ? {} : { username: p.username }),
          };
          await redis.set(keys.player(p.userId), JSON.stringify(profile));
        }

        const lookup = await labelsFor(
          { redis, log: silentLog },
          players.map((p) => p.userId)
        );

        for (const p of players) {
          const label = lookup(p.userId);
          const username = p.stored ? p.username : undefined;
          if (p.stored && p.showUsername && username !== undefined && isValidUsername(username)) {
            expect(label).toBe(username);
          } else {
            expect(label).toMatch(LABEL_SHAPE);
            if (username !== undefined) expect(contains(label, username)).toBe(false);
          }
        }

        // An id that was not looked up gets its default anonymous label.
        if (!players.some((p) => p.userId === strangerId)) {
          expect(lookup(strangerId)).toBe(anonymousLabel(strangerId));
        }
      }),
      { numRuns: 100 }
    );
  });
});
