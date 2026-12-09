import { parseDesign } from '../shared/api';
import type { RaftDesign } from '../shared/sim/types';

// Client persistence (design: "Storage"). Wraps localStorage in try/catch
// with an in-memory fallback, because the Reddit web view may block or limit
// localStorage (sandboxed iframes throw SecurityError, full quotas throw on
// write). Values written in this session are kept in memory, so a later read
// returns them even when the backing store failed.

/** The subset of the Web Storage API the Client uses. localStorage satisfies it. */
export type KeyValueStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** Returns the backing store, or null when none exists. May throw. */
export type BackingProvider = () => KeyValueStore | null;

export const MUTE_KEY = 'by:mute';
export const REDUCED_MOTION_KEY = 'by:reducedMotion';
export const HINTS_SEEN_KEY = 'by:hintsSeen';

export function designKey(postId: string): string {
  return `by:design:${postId}`;
}

export type GameStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Saves the design for a Daily_Post (Req 19.7). */
  saveDesign(postId: string, design: RaftDesign): void;
  /** The saved design for a Daily_Post, or null when missing or unreadable. */
  loadDesign(postId: string): RaftDesign | null;
  loadFlag(key: string): boolean | null;
  saveFlag(key: string, value: boolean): void;
  loadStringList(key: string): string[];
  saveStringList(key: string, values: readonly string[]): void;
};

/** A plain in-memory KeyValueStore, used for tests and as a fallback. */
export function createMemoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/** window.localStorage when it exists. Accessing it can throw in sandboxed frames. */
export const browserLocalStorage: BackingProvider = () =>
  typeof window === 'undefined' ? null : window.localStorage;

function parseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

export function createGameStorage(
  backing: BackingProvider = browserLocalStorage
): GameStorage {
  // Session cache: key → value, or null for a key removed in this session.
  const memory = new Map<string, string | null>();

  function store(): KeyValueStore | null {
    try {
      return backing();
    } catch {
      return null;
    }
  }

  function getItem(key: string): string | null {
    if (memory.has(key)) return memory.get(key) ?? null;
    try {
      return store()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  function setItem(key: string, value: string): void {
    memory.set(key, value);
    try {
      store()?.setItem(key, value);
    } catch {
      // Kept in memory for this session.
    }
  }

  function removeItem(key: string): void {
    memory.set(key, null);
    try {
      store()?.removeItem(key);
    } catch {
      // Removed in memory for this session.
    }
  }

  return {
    getItem,
    setItem,
    removeItem,
    saveDesign(postId, design) {
      setItem(designKey(postId), JSON.stringify(design));
    },
    loadDesign(postId) {
      const text = getItem(designKey(postId));
      if (text === null) return null;
      const parsed = parseDesign(parseJson(text));
      return parsed.ok ? parsed.design : null;
    },
    loadFlag(key) {
      const text = getItem(key);
      if (text === '1') return true;
      if (text === '0') return false;
      return null;
    },
    saveFlag(key, value) {
      setItem(key, value ? '1' : '0');
    },
    loadStringList(key) {
      const text = getItem(key);
      if (text === null) return [];
      const value = parseJson(text);
      if (!Array.isArray(value)) return [];
      return value.filter((item): item is string => typeof item === 'string');
    },
    saveStringList(key, values) {
      setItem(key, JSON.stringify([...values]));
    },
  };
}

/** The app-wide storage backed by localStorage. */
export const storage: GameStorage = createGameStorage();
