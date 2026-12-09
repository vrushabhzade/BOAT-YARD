import { z } from 'zod';
import {
  bonusTypeSchema,
  collectErrors,
  passengerKindSchema,
  raftDesignSchema,
  type ParseError,
} from '../api';
import type { Level } from '../sim/types';

// zod schema for handmade Level JSON (Req 10.2). The Level_Checker reports
// every error with the file name and the field path from parseLevel.
//
// All numbers are integers in Simulation units (see sim/types.ts). Every
// object is strict so a misspelt field is reported instead of ignored.

/** π/2 in µrad: the small-angle tilt model is meaningless beyond this. */
const MAX_TILT_LIMIT = 1_570_796;

const windGustSchema = z
  .strictObject({
    from: z.int().min(0),
    to: z.int().min(0),
    strength: z.int(),
  })
  .refine((g) => g.to > g.from, {
    message: 'to must be greater than from',
    path: ['to'],
  });

const rapidsSegmentSchema = z
  .strictObject({
    x0: z.int().min(0),
    x1: z.int().min(0),
    ampMul: z.int().min(0),
    currentAdd: z.int(),
  })
  .refine((s) => s.x1 > s.x0, {
    message: 'x1 must be greater than x0',
    path: ['x1'],
  });

const logSpawnSchema = z.strictObject({
  spawnTick: z.int().min(0),
  x: z.int().min(0),
});

const rosterEntrySchema = z.strictObject({
  id: z.string().min(1).max(32),
  kind: passengerKindSchema,
});

const referenceSolutionsSchema = z.strictObject({
  default: raftDesignSchema,
  wind: raftDesignSchema.exactOptional(),
  rapids: raftDesignSchema.exactOptional(),
  logs: raftDesignSchema.exactOptional(),
  low_budget: raftDesignSchema.exactOptional(),
});

export const levelSchema = z
  .strictObject({
    id: z.int().min(1).max(7),
    title: z.string().min(1).max(60),
    difficulty: z.int().min(1),
    riverLength: z.int().min(1),
    tickLimit: z.int().min(1),
    tiltLimit: z.int().min(1).max(MAX_TILT_LIMIT),
    budget: z.int().min(0),
    lowBudget: z.int().min(0),
    baseWind: z.int(),
    current: z.int(),
    waves: z.strictObject({
      amp: z.int().min(0),
      k: z.int(),
      w: z.int(),
    }),
    roster: z
      .array(rosterEntrySchema)
      .min(1)
      .superRefine((roster, ctx) => {
        const seen = new Set<string>();
        roster.forEach((entry, index) => {
          if (seen.has(entry.id)) {
            ctx.addIssue({
              code: 'custom',
              message: `duplicate roster id "${entry.id}"`,
              path: [index, 'id'],
            });
          }
          seen.add(entry.id);
        });
      }),
    wanderInterval: z.int().min(1),
    twists: z.strictObject({
      wind: z.strictObject({ gusts: z.array(windGustSchema) }),
      rapids: z.strictObject({ segments: z.array(rapidsSegmentSchema) }),
      logs: z.strictObject({ logs: z.array(logSpawnSchema) }),
    }),
    bonuses: z.array(bonusTypeSchema).min(1),
    speedyTicks: z.int().min(1).exactOptional(),
    referenceSolutions: referenceSolutionsSchema,
  })
  .superRefine((level, ctx) => {
    if (level.lowBudget > level.budget) {
      ctx.addIssue({
        code: 'custom',
        message: 'lowBudget must not exceed budget',
        path: ['lowBudget'],
      });
    }
    if (level.bonuses.includes('speedy') && level.speedyTicks === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'speedyTicks is required when bonuses include "speedy"',
        path: ['speedyTicks'],
      });
    }
  });

export type LevelParseResult =
  | { ok: true; level: Level }
  | { ok: false; errors: ParseError[] };

/** Parses Level JSON (already decoded) and reports every violation by field path. */
export function parseLevel(json: unknown): LevelParseResult {
  const result = levelSchema.safeParse(json);
  if (!result.success) {
    return { ok: false, errors: collectErrors(result.error) };
  }
  return { ok: true, level: result.data };
}
