import type { Level, LevelId } from '../sim/types';
import { levelHash } from './hash';
import level1Json from './level-1.json';
import level2Json from './level-2.json';
import level3Json from './level-3.json';
import level4Json from './level-4.json';
import level5Json from './level-5.json';
import level6Json from './level-6.json';
import level7Json from './level-7.json';
import { parseLevel } from './schema';

export { canonicalJson, levelHash } from './hash';

// The shipped Levels, bundled into both the Client and the Server. Each file
// is parsed once at module load and an invalid file throws, so a broken Level
// fails every test and build instead of reaching players. The Level_Checker
// (tools/check-levels.ts) reports the same problems with file names and
// field paths.
//
// Exactly 7 Levels ship (Req 10.1), one per weekday. Shipped files are never
// edited: old posts keep the rules their levelHash names.

const LEVEL_SOURCES: ReadonlyArray<{ file: string; json: unknown }> = [
  { file: 'level-1.json', json: level1Json },
  { file: 'level-2.json', json: level2Json },
  { file: 'level-3.json', json: level3Json },
  { file: 'level-4.json', json: level4Json },
  { file: 'level-5.json', json: level5Json },
  { file: 'level-6.json', json: level6Json },
  { file: 'level-7.json', json: level7Json },
];

const LEVEL_IDS: readonly LevelId[] = [1, 2, 3, 4, 5, 6, 7];

export function isLevelId(id: number): id is LevelId {
  return LEVEL_IDS.some((known) => known === id);
}

function load(): Level[] {
  const levels: Level[] = [];
  for (const { file, json } of LEVEL_SOURCES) {
    const parsed = parseLevel(json);
    if (!parsed.ok) {
      const detail = parsed.errors
        .map((e) => `${e.path}: ${e.message}`)
        .join('; ');
      throw new Error(`Invalid Level file ${file}: ${detail}`);
    }
    if (levels.some((l) => l.id === parsed.level.id)) {
      throw new Error(`Duplicate Level id ${parsed.level.id} in ${file}`);
    }
    levels.push(Object.freeze(parsed.level));
  }
  return levels.sort((a, b) => a.id - b.id);
}

/** Every shipped Level, ordered by id. */
export const LEVELS: readonly Level[] = Object.freeze(load());

/** Level id → levelHash for every shipped Level. */
export const LEVEL_HASHES: Readonly<Partial<Record<LevelId, string>>> =
  Object.freeze(
    Object.fromEntries(LEVELS.map((level) => [level.id, levelHash(level)])),
  );

/** The shipped Level with this id, or undefined when no such Level ships. */
export function getLevel(id: LevelId): Level | undefined {
  return LEVELS.find((level) => level.id === id);
}

/** The shipped Level with this id; throws when it is missing. */
export function requireLevel(id: LevelId): Level {
  const level = getLevel(id);
  if (level === undefined) {
    throw new RangeError(`Level ${id} is not shipped`);
  }
  return level;
}
