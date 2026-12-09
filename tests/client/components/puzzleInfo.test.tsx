// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Start } from '../../../src/client/screens/Start';
import { requireLevel } from '../../../src/shared/levels';
import { configFor } from '../../../src/shared/rules/rotation';
import { BuildHarness, installDomStubs } from './harness';

// Task 5.10: twist explanation, Bonus goal and Trait lines on the Build
// screen, and the twist explanation on the Start screen (Req 6.7, 7.6, 7.7).

const LEVEL_7 = requireLevel(7);
const DAY = '2026-01-11';

beforeEach(() => {
  installDomStubs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Build screen puzzle info', () => {
  it('shows the twist name and its one-line explanation (Req 7.6)', () => {
    render(
      <BuildHarness
        level={LEVEL_7}
        config={configFor(LEVEL_7, DAY, 'wind', 'full_house')}
      />
    );
    expect(screen.getByText('Twist: Wind.')).toBeTruthy();
    expect(
      screen.getByText('Gusts push sails forward — and tip tall rafts.')
    ).toBeTruthy();
  });

  it.each([
    ['cake_dry', 'Bonus: deliver the cake without getting it wet.'],
    ['full_house', 'Bonus: bring every passenger across.'],
    ['speedy', 'Bonus: arrive within 29 s.'],
  ] as const)('shows the %s Bonus goal (Req 7.7)', (bonus, text) => {
    render(
      <BuildHarness
        level={LEVEL_7}
        config={configFor(LEVEL_7, DAY, 'rapids', bonus)}
      />
    );
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('shows one Trait line per Passenger kind and links it to the dock buttons (Req 6.7)', () => {
    render(
      <BuildHarness
        level={LEVEL_7}
        config={configFor(LEVEL_7, DAY, 'logs', 'full_house')}
      />
    );
    const list = screen.getByRole('list', { name: 'Passenger traits' });
    const items = within(list).getAllByRole('listitem');
    // Level 7 roster: elephant, cat, two ducks, bunny → four kinds.
    expect(items).toHaveLength(4);
    expect(
      within(list).getByText('Heavy — weighs as much as four bunnies.')
    ).toBeTruthy();
    expect(
      within(list).getByText('Spray-shy — leaps off if edge spray soaks it.')
    ).toBeTruthy();
    expect(
      within(list).getByText('Wanders — waddles to a free plank beside it.')
    ).toBeTruthy();
    expect(within(list).getByText('Steady passenger.')).toBeTruthy();

    const duck = screen.getByRole('button', { name: 'Duck 2' });
    expect(duck.getAttribute('aria-describedby')).toBe('trait-duck');
    expect(document.getElementById('trait-duck')?.textContent).toContain(
      'Wanders — waddles'
    );
  });
});

describe('Start screen puzzle info', () => {
  it('shows the twist name and its one-line explanation (Req 7.6)', () => {
    render(
      <Start
        config={configFor(LEVEL_7, DAY, 'low_budget', 'speedy')}
        level={LEVEL_7}
        progress={{
          loggedIn: false,
          best: null,
          streak: { current: 0, longest: 0 },
          banner: null,
        }}
        onPlay={() => {}}
      />
    );
    expect(screen.getByText('Low budget')).toBeTruthy();
    expect(screen.getByText('Tighter budget today — build lean.')).toBeTruthy();
    expect(screen.getByText('Bonus: arrive within 29 s.')).toBeTruthy();
  });
});
