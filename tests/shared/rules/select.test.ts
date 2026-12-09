import { describe, expect, it } from 'vitest';
import {
  comparePublic,
  rankOf,
  removedFromHash,
  selectPublic,
  type PublicEntry,
} from '../../../src/shared/rules/select';

// Examples for public listing selection (task 6.1). Property 23 (task 6.2)
// covers the general case.

type Row = PublicEntry & { tag: string };

const row = (userId: string, score: number, success = true): Row => ({
  userId,
  score,
  success,
  tag: `row-${userId}`,
});

const ENTRIES: Row[] = [
  row('t2_c', 30),
  row('t2_a', 50),
  row('t2_fail', 99, false),
  row('t2_e', 10),
  row('t2_b', 30),
  row('t2_d', 20),
];

const none = new Set<string>();
const ids = (rows: readonly PublicEntry[]) => rows.map((r) => r.userId);

describe('selectPublic', () => {
  it('orders by score descending, then userId ascending, and drops Failures', () => {
    expect(ids(selectPublic(ENTRIES, { removed: none, limit: 10 }))).toEqual([
      't2_a',
      't2_b',
      't2_c',
      't2_d',
      't2_e',
    ]);
  });

  it('returns at most `limit` entries, as a prefix of the full ranking', () => {
    const full = selectPublic(ENTRIES, { removed: none, limit: 10 });
    const top3 = selectPublic(ENTRIES, { removed: none, limit: 3 });
    expect(top3).toEqual(full.slice(0, 3));
    expect(selectPublic(ENTRIES, { removed: none, limit: 0 })).toEqual([]);
  });

  it('never lists removed entries or the excluded user', () => {
    const removed = new Set(['t2_a', 't2_d']);
    expect(ids(selectPublic(ENTRIES, { removed, limit: 10 }))).toEqual([
      't2_b',
      't2_c',
      't2_e',
    ]);
    expect(
      ids(selectPublic(ENTRIES, { removed, excludeUser: 't2_b', limit: 2 }))
    ).toEqual(['t2_c', 't2_e']);
  });

  it('keeps the extra fields of each entry and does not modify the input', () => {
    const before = [...ENTRIES];
    const [first] = selectPublic(ENTRIES, { removed: none, limit: 1 });
    expect(first?.tag).toBe('row-t2_a');
    expect(ENTRIES).toEqual(before);
  });

  it('rejects a negative or fractional limit', () => {
    expect(() => selectPublic(ENTRIES, { removed: none, limit: -1 })).toThrow(RangeError);
    expect(() => selectPublic(ENTRIES, { removed: none, limit: 1.5 })).toThrow(RangeError);
  });
});

describe('rankOf', () => {
  it('gives the 1-based rank among listable entries', () => {
    expect(rankOf(ENTRIES, 't2_a', none)).toBe(1);
    expect(rankOf(ENTRIES, 't2_c', none)).toBe(3);
    expect(rankOf(ENTRIES, 't2_c', new Set(['t2_a']))).toBe(2);
  });

  it('is null for a missing, removed or failed entry', () => {
    expect(rankOf(ENTRIES, 't2_nobody', none)).toBeNull();
    expect(rankOf(ENTRIES, 't2_a', new Set(['t2_a']))).toBeNull();
    expect(rankOf(ENTRIES, 't2_fail', none)).toBeNull();
  });
});

describe('helpers', () => {
  it('comparePublic is 0 only for the same user and score', () => {
    expect(comparePublic(row('t2_a', 1), row('t2_a', 1))).toBe(0);
    expect(comparePublic(row('t2_a', 2), row('t2_b', 1))).toBeLessThan(0);
    expect(comparePublic(row('t2_b', 1), row('t2_a', 1))).toBeGreaterThan(0);
  });

  it('removedFromHash reads every field of the removal hash', () => {
    expect([...removedFromHash({ t2_a: '1', t2_b: '1' })].sort()).toEqual(['t2_a', 't2_b']);
    expect(removedFromHash({}).size).toBe(0);
  });
});
