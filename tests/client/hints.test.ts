import { describe, expect, it } from 'vitest';
import {
  createHintStore,
  FIRST_VISIT_HINTS,
  ruleHint,
} from '../../src/client/hints';
import {
  createGameStorage,
  createMemoryStore,
  HINTS_SEEN_KEY,
} from '../../src/client/storage';
import { RULE_ORDER } from '../../src/shared/rules/validate';

describe('ruleHint', () => {
  it('states the over-budget amount', () => {
    expect(ruleHint('over_budget', { excess: 5 })).toBe(
      'That would go 5 over budget.'
    );
  });

  it('uses the required wording for the placement rules', () => {
    expect(ruleHint('sail_unsupported')).toBe(
      'A sail needs a plank or sail beneath it.'
    );
    expect(ruleHint('passenger_unsupported')).toMatch(
      /^Passengers stand on planks\./
    );
    expect(ruleHint('passenger_unsupported', { subject: 'cake' })).toMatch(
      /cake/
    );
    expect(ruleHint('no_passengers')).toBe(
      'At least one passenger must board.'
    );
  });

  it('has a non-empty message for every rule code', () => {
    for (const code of RULE_ORDER) {
      expect(ruleHint(code).length).toBeGreaterThan(0);
    }
  });
});

describe('hint store', () => {
  it('remembers dismissed first-visit hints across instances', () => {
    const backing = createMemoryStore();
    const id = FIRST_VISIT_HINTS.build.id;
    const first = createHintStore(createGameStorage(() => backing));
    expect(first.isSeen(id)).toBe(false);
    first.dismiss(id);
    first.dismiss(id);
    const second = createHintStore(createGameStorage(() => backing));
    expect(second.isSeen(id)).toBe(true);
    expect(backing.getItem(HINTS_SEEN_KEY)).toBe(JSON.stringify([id]));
  });
});
