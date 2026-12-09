import { describe, expect, it } from 'vitest';
import {
  PART_STATS,
  PART_TYPES,
  PASSENGER_KINDS,
  PASSENGER_STATS,
} from '../../../src/shared/sim/constants';

describe('constants table', () => {
  it('Plank has the lowest cost of all Part types (Req 2.2)', () => {
    for (const type of PART_TYPES) {
      if (type !== 'plank') {
        expect(PART_STATS.plank.cost).toBeLessThan(PART_STATS[type].cost);
      }
    }
  });

  it('Barrel has the highest buoyancy of all Part types (Req 2.3)', () => {
    for (const type of PART_TYPES) {
      if (type !== 'barrel') {
        expect(PART_STATS.barrel.buoyancy).toBeGreaterThan(
          PART_STATS[type].buoyancy,
        );
      }
    }
  });

  it('elephant weighs at least 3x every no-trait Passenger (Req 6.1)', () => {
    expect(PASSENGER_STATS.elephant.trait).toBe('heavy');
    const noTrait = PASSENGER_KINDS.filter(
      (kind) => PASSENGER_STATS[kind].trait === null,
    );
    expect(noTrait.length).toBeGreaterThan(0);
    for (const kind of noTrait) {
      expect(PASSENGER_STATS.elephant.weight).toBeGreaterThanOrEqual(
        3 * PASSENGER_STATS[kind].weight,
      );
    }
  });

  it('all stats are non-negative integers (Req 2.1, 4.5)', () => {
    for (const type of PART_TYPES) {
      for (const value of Object.values(PART_STATS[type])) {
        expect(Number.isSafeInteger(value) && value >= 0).toBe(true);
      }
    }
    for (const kind of PASSENGER_KINDS) {
      expect(Number.isSafeInteger(PASSENGER_STATS[kind].weight)).toBe(true);
    }
  });
});
