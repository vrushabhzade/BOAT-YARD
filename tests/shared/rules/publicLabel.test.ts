import { describe, expect, it } from 'vitest';
import {
  anonymousLabel,
  isValidUsername,
  publicLabel,
} from '../../../src/shared/rules/publicLabel';

// Example tests for public labels (task 6.7, Req 18.7). Property 24 is
// covered by task 6.8.

describe('publicLabel', () => {
  it('shows the plain username when the player opted in', () => {
    expect(publicLabel('t2_abc', true, 'raft_fan')).toBe('raft_fan');
  });

  it('is anonymous when the player has not opted in', () => {
    const label = publicLabel('t2_abc', false, 'raft_fan');
    expect(label).toBe(anonymousLabel('t2_abc'));
    expect(label).not.toContain('raft_fan');
  });

  it('is anonymous when opted in without a valid username', () => {
    expect(publicLabel('t2_abc', true)).toBe(anonymousLabel('t2_abc'));
    expect(publicLabel('t2_abc', true, '')).toBe(anonymousLabel('t2_abc'));
    expect(publicLabel('t2_abc', true, 'has space')).not.toContain('has space');
    expect(publicLabel('t2_abc', true, 'u/raft_fan')).not.toContain('raft_fan');
  });
});

describe('anonymousLabel', () => {
  it('is stable per userId and differs between userIds', () => {
    expect(anonymousLabel('t2_alice')).toBe(anonymousLabel('t2_alice'));
    expect(anonymousLabel('t2_alice')).not.toBe(anonymousLabel('t2_bob'));
    expect(anonymousLabel('t2_alice')).toMatch(/^Rafter #[0-9A-Z]{4}$/);
  });

  it('never contains the username, compared without case', () => {
    const userId = 't2_alice';
    const base = anonymousLabel(userId);
    const tag = base.slice('Rafter #'.length);
    // Usernames that sit inside the first candidate's word or hash.
    for (const username of ['raf', 'RAFTER', 'fte', tag.slice(0, 3), tag.toLowerCase()]) {
      const label = publicLabel(userId, false, username);
      expect(label.toLowerCase()).not.toContain(username.toLowerCase());
      // Stable for the same inputs.
      expect(publicLabel(userId, false, username)).toBe(label);
    }
    // Any other username keeps the first candidate.
    expect(publicLabel(userId, false, 'alice')).toBe(base);
  });
});

describe('isValidUsername', () => {
  it('accepts Reddit-shaped usernames only', () => {
    expect(isValidUsername('raft_fan')).toBe(true);
    expect(isValidUsername('A-1')).toBe(true);
    expect(isValidUsername('ab')).toBe(false);
    expect(isValidUsername('a'.repeat(21))).toBe(false);
    expect(isValidUsername('bad name')).toBe(false);
    expect(isValidUsername('u/raft')).toBe(false);
  });
});
