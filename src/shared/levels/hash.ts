import { fnv1a } from '../sim/prng';
import type { Level } from '../sim/types';

// Stable Level fingerprint stored in every PuzzleConfig (`levelHash`), so a
// Daily_Post can detect that the Level it was created with has changed.
// Shipped Level files are never edited; the hash makes an accidental edit
// visible instead of silently changing an old post's rules.

/**
 * JSON with object keys sorted at every depth and no whitespace. Array order
 * is kept (it is meaningful: roster order, gust order). `undefined` object
 * values are dropped, as JSON.stringify does.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

/** `L{id}-{8 hex digits}`: fnv1a over the canonical JSON of the whole Level. */
export function levelHash(level: Level): string {
  const hex = fnv1a(canonicalJson(level)).toString(16).padStart(8, '0');
  return `L${level.id}-${hex}`;
}
