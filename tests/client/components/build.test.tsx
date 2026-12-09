// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildHarness, installDomStubs, localConfig } from './harness';
import type { RaftDesign } from '../../../src/shared/sim/types';

// Build screen component tests (task 2.6). Cell buttons are named
// "Row r, column c: content" with rows and columns counted from 1 and
// row 1 being the waterline row.

function cell(row: number, col: number): HTMLElement {
  return screen.getByRole('button', {
    name: new RegExp(`^Row ${row}, column ${col}:`),
  });
}

function launchButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Launch!' });
}

beforeEach(() => {
  installDomStubs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Build screen', () => {
  it('places a Part on an empty cell and removes it on a second tap (Req 1.2, 1.3)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness />);

    await user.click(screen.getByRole('button', { name: /^Plank/ }));
    await user.click(cell(1, 3));
    expect(cell(1, 3).getAttribute('aria-label')).toBe(
      'Row 1, column 3: plank'
    );
    expect(
      screen
        .getByRole('meter', { name: 'Budget used' })
        .getAttribute('aria-valuenow')
    ).toBe('3');

    await user.click(cell(1, 3));
    expect(cell(1, 3).getAttribute('aria-label')).toBe(
      'Row 1, column 3: empty'
    );
    expect(
      screen
        .getByRole('meter', { name: 'Budget used' })
        .getAttribute('aria-valuenow')
    ).toBe('0');
  });

  it('removing a Plank returns the Passenger standing on it to the dock (Req 1.3)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness />);

    await user.click(cell(1, 2));
    await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
    await user.click(cell(2, 2));
    expect(cell(2, 2).getAttribute('aria-label')).toBe(
      'Row 2, column 2: Bunny 1'
    );

    await user.click(cell(1, 2));
    expect(cell(2, 2).getAttribute('aria-label')).toBe(
      'Row 2, column 2: empty'
    );
    expect(screen.getByRole('button', { name: 'Bunny 1' })).toBeTruthy();
  });

  it('rejects an over-budget placement with a Hint naming the excess (Req 1.5)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness config={localConfig(10)} />);

    await user.click(screen.getByRole('button', { name: /^Barrel/ }));
    await user.click(cell(1, 1));
    expect(cell(1, 1).getAttribute('aria-label')).toBe(
      'Row 1, column 1: barrel'
    );

    // Barrel 8 + Plank 3 = 11, one over the Budget of 10.
    await user.click(screen.getByRole('button', { name: /^Plank/ }));
    await user.click(cell(1, 2));
    expect(cell(1, 2).getAttribute('aria-label')).toBe(
      'Row 1, column 2: empty'
    );
    expect(screen.getByText('That would go 1 over budget.')).toBeTruthy();
    expect(
      screen
        .getByRole('meter', { name: 'Budget used' })
        .getAttribute('aria-valuenow')
    ).toBe('8');
  });

  it('disables Launch with a reason for an empty design (Req 1.9)', () => {
    render(<BuildHarness />);
    expect(launchButton()).toHaveProperty('disabled', true);
    expect(screen.getByText('Add parts to build your raft.')).toBeTruthy();
  });

  it('disables Launch when no Passenger has boarded (Req 3.5)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness />);

    await user.click(cell(1, 1));
    expect(launchButton()).toHaveProperty('disabled', true);
    expect(screen.getByText('At least one passenger must board.')).toBeTruthy();
  });

  it('disables Launch for disconnected Parts (Req 1.7)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness />);

    await user.click(cell(1, 1));
    await user.click(cell(1, 5));
    expect(launchButton()).toHaveProperty('disabled', true);
    expect(screen.getByText(/Every part must touch the raft/)).toBeTruthy();
  });

  it('enables Launch for a valid design and passes it to onLaunch', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    render(<BuildHarness onLaunch={onLaunch} />);

    await user.click(cell(1, 2));
    await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
    await user.click(cell(2, 2));
    expect(launchButton()).toHaveProperty('disabled', false);

    await user.click(launchButton());
    expect(onLaunch).toHaveBeenCalledTimes(1);
    expect(onLaunch.mock.calls[0]?.[0]).toMatchObject({
      parts: [{ type: 'plank', col: 1, row: 0 }],
      passengers: [{ id: 'bunny-1', col: 1, row: 1 }],
    });
  });

  it('asks before clearing; "Keep it" keeps the design and "Yes, clear" empties it (Req 1.10)', async () => {
    const user = userEvent.setup();
    render(<BuildHarness />);

    expect(screen.getByRole('button', { name: 'Clear' })).toHaveProperty(
      'disabled',
      true
    );
    await user.click(cell(1, 1));
    await user.click(cell(1, 2));

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('Clear the whole raft?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByText('Clear the whole raft?')).toBeNull();
    expect(cell(1, 1).getAttribute('aria-label')).toBe(
      'Row 1, column 1: plank'
    );
    expect(cell(1, 2).getAttribute('aria-label')).toBe(
      'Row 1, column 2: plank'
    );

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear' }));
    expect(cell(1, 1).getAttribute('aria-label')).toBe(
      'Row 1, column 1: empty'
    );
    expect(cell(1, 2).getAttribute('aria-label')).toBe(
      'Row 1, column 2: empty'
    );
    expect(screen.getByRole('button', { name: 'Clear' })).toHaveProperty(
      'disabled',
      true
    );
  });
});

describe('Build screen: Boat_Name field (Req 16.1, 16.5)', () => {
  function nameInput(): HTMLInputElement {
    const input = screen.getByLabelText('Boat name');
    if (!(input instanceof HTMLInputElement)) throw new Error('not an input');
    return input;
  }

  async function buildOneBunny(user: ReturnType<typeof userEvent.setup>) {
    await user.click(cell(1, 2));
    await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
    await user.click(cell(2, 2));
  }

  it('limits the field to 24 characters and notes the default name', () => {
    render(<BuildHarness />);
    expect(nameInput().maxLength).toBe(24);
    expect(screen.getByText("Leave it empty and we'll pick a name for you.")).toBeTruthy();
  });

  it('launches with the normalised accepted name', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn<(design: RaftDesign) => void>();
    render(<BuildHarness onLaunch={onLaunch} />);
    await buildOneBunny(user);
    await user.type(nameInput(), '  The   Ark ');
    await user.click(launchButton());
    expect(onLaunch.mock.calls[0]?.[0].name).toBe('The Ark');
  });

  it('asks for a different name on rejection and keeps the design unchanged', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn<(design: RaftDesign) => void>();
    render(<BuildHarness onLaunch={onLaunch} />);
    await buildOneBunny(user);
    await user.type(nameInput(), 'Ark');
    // One edit, as a paste would make it.
    fireEvent.change(nameInput(), { target: { value: 'Ark u/someone' } });

    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText(
        "Please pick a different name. Names can't mention users or subreddits."
      )
    ).toBeTruthy();
    // The field keeps the typed text, the raft is untouched and Launch still
    // works with the last accepted name.
    expect(nameInput().value).toBe('Ark u/someone');
    expect(cell(1, 2).getAttribute('aria-label')).toBe('Row 1, column 2: plank');
    expect(cell(2, 2).getAttribute('aria-label')).toBe('Row 2, column 2: Bunny 1');
    expect(launchButton()).toHaveProperty('disabled', false);
    await user.click(launchButton());
    expect(onLaunch.mock.calls[0]?.[0]).toEqual({
      v: 1,
      parts: [{ type: 'plank', col: 1, row: 0 }],
      passengers: [{ id: 'bunny-1', col: 1, row: 1 }],
      name: 'Ark',
    });
  });

  it('keeps the name when the raft is cleared', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn<(design: RaftDesign) => void>();
    render(<BuildHarness onLaunch={onLaunch} />);
    await user.type(nameInput(), 'Keeper');
    await user.click(cell(1, 1));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear' }));
    expect(nameInput().value).toBe('Keeper');
    await buildOneBunny(user);
    await user.click(launchButton());
    expect(onLaunch.mock.calls[0]?.[0].name).toBe('Keeper');
  });
});
