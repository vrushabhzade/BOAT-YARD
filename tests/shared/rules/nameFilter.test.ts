import { describe, expect, it } from 'vitest';
import {
  BLOCKLIST,
  checkName,
  DEFAULT_NAME_ADJECTIVES,
  DEFAULT_NAME_MAX_NUMBER,
  DEFAULT_NAME_NOUNS,
  defaultName,
  foldName,
  normalizeName,
} from '../../../src/shared/rules/nameFilter';

// Example tests for the Name_Filter (task 6.5, Req 16.1-16.4, 16.6).
// Property 25 is covered separately in task 6.6.

describe('normalizeName (Req 16.2)', () => {
  it.each([
    ['  The   Ark  ', 'The Ark'],
    ['\tRaft\n\nOne ', 'Raft One'],
    ['Ｂｏａｔ　１', 'Boat 1'], // fullwidth letters, digit and ideographic space
    ['ﬁsh', 'fish'], // ligature
    ['', ''],
  ])('normalises %j to %j', (raw, expected) => {
    expect(normalizeName(raw)).toBe(expected);
    expect(normalizeName(normalizeName(raw))).toBe(expected);
  });
});

describe('checkName', () => {
  it('accepts plain names with letters, digits, spaces and basic punctuation', () => {
    for (const name of ["Captain's Raft", 'Ahoy! Ready?', 'Tug-Boat 7', 'Slow, Steady.', 'Café Flotte', 'Ñandú', 'ボート丸']) {
      expect(checkName(name)).toEqual({ ok: true, name });
    }
  });

  it('returns the normalised name', () => {
    expect(checkName('  Ｓｗｉｆｔ   Tub ')).toEqual({ ok: true, name: 'Swift Tub' });
  });

  it('rejects names that are empty after normalisation', () => {
    expect(checkName('')).toEqual({ ok: false, reason: 'empty' });
    expect(checkName(' \t ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('accepts 24 characters and rejects 25 (Req 16.1)', () => {
    expect(checkName('a'.repeat(24))).toEqual({ ok: true, name: 'a'.repeat(24) });
    expect(checkName('a'.repeat(25))).toEqual({ ok: false, reason: 'too_long' });
    // Surrounding whitespace does not count.
    expect(checkName(`  ${'b'.repeat(24)}  `).ok).toBe(true);
  });

  it.each([
    'http://boats.example',
    'https:boat',
    'www.boat',
    'reddit.com',
    'Join my.gg',
    'Raft.IO',
    'site.net now',
  ])('rejects the link %j', (name) => {
    expect(checkName(name)).toEqual({ ok: false, reason: 'link' });
  });

  it.each(['u/someone', 'r/boats', 'Hi /u/me', 'Go R/Raft'])(
    'rejects the mention %j',
    (name) => {
      expect(checkName(name)).toEqual({ ok: false, reason: 'mention' });
    }
  );

  it('does not mistake ordinary dots or slash-free letters for links or mentions', () => {
    expect(checkName('Mr. Comet').ok).toBe(true);
    expect(checkName('Uber Raft').ok).toBe(true);
    expect(checkName('St. Ives').ok).toBe(true);
  });

  it.each([
    ['an emoji', 'Raft 🚣'],
    ['a symbol', 'Boat #1'],
    ['an at sign', 'B@at'],
    ['a dollar sign', 'Ca$h Raft'],
    ['a control character', 'Raft\u0007'],
    ['a zero-width space', 'Ra\u200bft'],
    ['an underscore', 'Raft_One'],
    ['a long run of combining marks', 'R\u0301\u0302\u0303\u0304\u0305aft'],
    ['a slash', 'Raft/Boat'],
  ])('rejects %s', (_label, name) => {
    expect(checkName(name)).toEqual({ ok: false, reason: 'bad_chars' });
  });

  it.each([
    'Fuck Boat',
    'FUCK',
    'fuuuuck',
    'f.u.c.k',
    'f-u-c-k raft',
    'f u c k',
    'Sh1t Raft',
    'sh!t',
    'Big5h1t',
    'Fück',
    'Ｓｈｉｔ', // fullwidth
    'Boat of B1tches',
    'n1gg3r',
  ])('rejects the blocked name %j (Req 16.3)', (name) => {
    expect(checkName(name)).toEqual({ ok: false, reason: 'blocked' });
  });

  it.each(['Ass', 'Big Ass Raft', 'A55', 'a.s.s', 'asss', 'Boat-Ass', 'Coon Raft', 'Rape'])(
    'rejects the whole-word blocked name %j',
    (name) => {
      expect(checkName(name)).toEqual({ ok: false, reason: 'blocked' });
    }
  );

  it.each(['Big a s s Raft', 'x a s s', 'Boat-a.s.s', 'Mr.-c.o.c.k', 'Boat-t!t', 'Big-d!ck', 'Tug A ss S', 'ch!nk! Big', 't ! t! The', 'cch!.nkk! The'])(
    'rejects the spaced or punctuated whole-word name %j',
    (name) => {
      expect(checkName(name)).toEqual({ ok: false, reason: 'blocked' });
    }
  );

  it.each(['Bass Boat', 'Raccoon Raft', 'Grape Barge', 'As Is', 'Classic Tub', 'Sussex Sail', 'Torpedo', 'Niger River', 'Go Ok Raft', 'Big co ck', 'Co Op Raft', 'A B C', 'Ti-Tan', 'St.Ives'])(
    'accepts the innocent name %j',
    (name) => {
      expect(checkName(name)).toEqual({ ok: true, name });
    }
  );

  it('rejects every blocklist entry on its own', () => {
    for (const word of [...BLOCKLIST.anywhere, ...BLOCKLIST.wholeWord]) {
      expect(checkName(word), word).toEqual({ ok: false, reason: 'blocked' });
    }
  });
});

describe('foldName', () => {
  it('lower-cases, strips accents, maps leetspeak and drops separators', () => {
    expect(foldName('Ｆ.ü-C k!')).toBe('fucki');
    expect(foldName('0134 57 @$')).toBe('oieastas');
  });
});

describe('defaultName (Req 16.6)', () => {
  it('is deterministic per seed', () => {
    expect(defaultName(42)).toBe(defaultName(42));
    expect(defaultName(0)).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ \d{1,2}$/);
  });

  it('draws different names for different seeds', () => {
    const names = new Set(Array.from({ length: 200 }, (_, seed) => defaultName(seed)));
    expect(names.size).toBeGreaterThan(150);
  });

  it('passes checkName for every adjective, noun and number combination', () => {
    for (const adjective of DEFAULT_NAME_ADJECTIVES) {
      for (const noun of DEFAULT_NAME_NOUNS) {
        for (let n = 1; n <= DEFAULT_NAME_MAX_NUMBER; n++) {
          const name = `${adjective} ${noun} ${n}`;
          const result = checkName(name);
          if (!result.ok) throw new Error(`${name} rejected: ${result.reason}`);
        }
      }
    }
  });

  it('passes checkName for many seeds', () => {
    for (let seed = 0; seed < 2000; seed++) {
      const name = defaultName(seed * 7919);
      expect(checkName(name)).toEqual({ ok: true, name });
    }
  });
});
