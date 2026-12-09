import { describe, expect, it } from 'vitest';
import {
  applyStreakSuccess,
  readStreak,
  type StreakProfile,
} from '../../../src/shared/rules/streak';

const fresh: StreakProfile = { streak: 0, longest: 0 };

describe('applyStreakSuccess', () => {
  it('starts a Streak at 1 for a first on-day Success', () => {
    expect(applyStreakSuccess(fresh, '2026-01-10', '2026-01-10')).toEqual({
      streak: 1,
      longest: 1,
      lastSuccessDay: '2026-01-10',
    });
  });

  it('increments when the last Success was the previous day, across a year boundary', () => {
    const p = { streak: 4, longest: 4, lastSuccessDay: '2025-12-31' };
    expect(applyStreakSuccess(p, '2026-01-01', '2026-01-01')).toEqual({
      streak: 5,
      longest: 5,
      lastSuccessDay: '2026-01-01',
    });
  });

  it('resets to 1 after a gap and keeps the longer longest', () => {
    const p = { streak: 6, longest: 9, lastSuccessDay: '2026-01-07' };
    expect(applyStreakSuccess(p, '2026-01-10', '2026-01-10')).toEqual({
      streak: 1,
      longest: 9,
      lastSuccessDay: '2026-01-10',
    });
  });

  it('leaves the profile unchanged for a second Success on the same day', () => {
    const p = { streak: 3, longest: 3, lastSuccessDay: '2026-01-10' };
    expect(applyStreakSuccess(p, '2026-01-10', '2026-01-10')).toBe(p);
  });

  it('leaves the profile unchanged for a late Success (Req 12.7)', () => {
    const p = { streak: 2, longest: 5, lastSuccessDay: '2026-01-09' };
    expect(applyStreakSuccess(p, '2026-01-09', '2026-01-10')).toBe(p);
    expect(applyStreakSuccess(fresh, '2026-01-01', '2026-01-10')).toBe(fresh);
  });

  it('raises longest when the current Streak passes it', () => {
    const p = { streak: 3, longest: 3, lastSuccessDay: '2026-01-09' };
    expect(applyStreakSuccess(p, '2026-01-10', '2026-01-10').longest).toBe(4);
  });

  it('preserves other profile fields and does not mutate the input', () => {
    const p = { streak: 1, longest: 1, lastSuccessDay: '2026-01-09', showUsername: true };
    const next = applyStreakSuccess(p, '2026-01-10', '2026-01-10');
    expect(next).toEqual({
      streak: 2,
      longest: 2,
      lastSuccessDay: '2026-01-10',
      showUsername: true,
    });
    expect(p).toEqual({ streak: 1, longest: 1, lastSuccessDay: '2026-01-09', showUsername: true });
  });

  it('throws RangeError for invalid days', () => {
    expect(() => applyStreakSuccess(fresh, '2026-02-30', '2026-02-30')).toThrow(RangeError);
    expect(() => applyStreakSuccess(fresh, 'yesterday', '2026-01-10')).toThrow(RangeError);
  });
});

describe('readStreak', () => {
  it('returns the stored Streak when the last Success was today or yesterday', () => {
    const p = { streak: 4, longest: 7, lastSuccessDay: '2026-01-09' };
    expect(readStreak(p, '2026-01-09')).toEqual({ current: 4, longest: 7 });
    expect(readStreak(p, '2026-01-10')).toEqual({ current: 4, longest: 7 });
  });

  it('returns current 0 after a gap of more than one day (Req 12.6)', () => {
    const p = { streak: 4, longest: 7, lastSuccessDay: '2026-01-09' };
    expect(readStreak(p, '2026-01-11')).toEqual({ current: 0, longest: 7 });
  });

  it('returns current 0 when there is no Success yet', () => {
    expect(readStreak(fresh, '2026-01-10')).toEqual({ current: 0, longest: 0 });
  });
});
