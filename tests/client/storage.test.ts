import { describe, expect, it } from 'vitest';
import {
  createGameStorage,
  createMemoryStore,
  designKey,
  HINTS_SEEN_KEY,
  MUTE_KEY,
  type KeyValueStore,
} from '../../src/client/storage';
import { calmDesign } from '../fixtures/calmLevel';

function throwingStore(): KeyValueStore {
  return {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };
}

describe('client storage', () => {
  it('saves designs under by:design:{postId}', () => {
    const backing = createMemoryStore();
    createGameStorage(() => backing).saveDesign('t3_abc', calmDesign);
    expect(backing.getItem(designKey('t3_abc'))).toBe(
      JSON.stringify(calmDesign)
    );
    expect(designKey('t3_abc')).toBe('by:design:t3_abc');
  });

  it('keeps designs for different posts apart', () => {
    const store = createGameStorage(createMemoryStore);
    store.saveDesign('a', calmDesign);
    expect(store.loadDesign('b')).toBeNull();
  });

  it('returns null for missing, malformed or structurally invalid designs', () => {
    const backing = createMemoryStore();
    const store = createGameStorage(() => backing);
    expect(store.loadDesign('p')).toBeNull();
    backing.setItem(designKey('p'), '{not json');
    expect(store.loadDesign('p')).toBeNull();
    backing.setItem(
      designKey('p'),
      JSON.stringify({ v: 2, parts: [], passengers: [] })
    );
    expect(store.loadDesign('p')).toBeNull();
  });

  it('falls back to memory when localStorage throws', () => {
    const store = createGameStorage(throwingStore);
    store.saveDesign('p', calmDesign);
    store.saveFlag(MUTE_KEY, true);
    expect(store.loadDesign('p')).toStrictEqual(calmDesign);
    expect(store.loadFlag(MUTE_KEY)).toBe(true);
  });

  it('falls back to memory when there is no localStorage at all', () => {
    const store = createGameStorage(() => null);
    store.saveStringList(HINTS_SEEN_KEY, ['first:build']);
    expect(store.loadStringList(HINTS_SEEN_KEY)).toStrictEqual(['first:build']);
  });

  it('remembers a removal even when the backing store cannot remove', () => {
    const backing = createMemoryStore();
    backing.setItem(MUTE_KEY, '1');
    const store = createGameStorage(() => ({
      getItem: (key) => backing.getItem(key),
      setItem: (key, value) => backing.setItem(key, value),
      removeItem: () => {
        throw new Error('SecurityError');
      },
    }));
    store.removeItem(MUTE_KEY);
    expect(store.loadFlag(MUTE_KEY)).toBeNull();
  });

  it('reads flags and string lists defensively', () => {
    const backing = createMemoryStore();
    const store = createGameStorage(() => backing);
    backing.setItem(MUTE_KEY, 'yes');
    expect(store.loadFlag(MUTE_KEY)).toBeNull();
    backing.setItem(HINTS_SEEN_KEY, JSON.stringify(['a', 3, 'b']));
    expect(store.loadStringList(HINTS_SEEN_KEY)).toStrictEqual(['a', 'b']);
    backing.setItem(HINTS_SEEN_KEY, '"a"');
    expect(store.loadStringList(HINTS_SEEN_KEY)).toStrictEqual([]);
  });
});
