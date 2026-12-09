import { z } from 'zod';

// TEMPORARY (task 3.4): response schemas for the moderator-only playtest
// diagnostics at /api/diag. They answer the platform questions recorded in
// docs/platform-notes.md. TODO: remove with the diagnostics route and panel
// in task 3.5 or 4.x.

/** Result of one platform call: its value, or the error it threw. */
export const probeSchema = z.union([
  z.strictObject({ ok: z.literal(true), value: z.json() }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
]);
export type Probe = z.infer<typeof probeSchema>;

/** GET /api/diag */
export const diagInfoSchema = z.strictObject({
  /** Fields of the Server request context (`context` from @devvit/web/server). */
  context: z.strictObject({
    postId: z.string().nullable(),
    userId: z.string().nullable(),
    subredditName: z.string().nullable(),
    username: z.string().nullable(),
    appVersion: z.string().nullable(),
    postDataPresent: z.boolean(),
    postData: z.json().nullable(),
  }),
  getCurrentUsername: probeSchema,
  getCurrentUser: probeSchema,
  modPermissions: z.array(z.string()),
  /** True when `post:{postId}:config` exists in Redis. */
  redisConfigPresent: z.boolean(),
});
export type DiagInfo = z.infer<typeof diagInfoSchema>;

/** How `exec` behaved in one probe. */
export const execOutcomeSchema = z.union([
  z.strictObject({ kind: z.literal('null') }),
  z.strictObject({
    kind: z.literal('array'),
    length: z.int().min(0),
    json: z.string(),
  }),
  z.strictObject({ kind: z.literal('threw'), error: z.string() }),
  z.strictObject({ kind: z.literal('other'), type: z.string(), json: z.string() }),
]);
export type ExecOutcome = z.infer<typeof execOutcomeSchema>;

/** POST /api/diag/exec-probe */
export const execProbeSchema = z.strictObject({
  /** watch → multi → set → exec with no outside write. */
  control: execOutcomeSchema,
  /** Value of the key after the control transaction. */
  controlValue: z.string().nullable(),
  /** watch → plain-client set → multi → set → exec. */
  conflict: execOutcomeSchema,
  /** Value after the conflict probe: 'outside' means exec did not commit. */
  conflictValue: z.string().nullable(),
  /** Whether src/server/redis/tx.ts would treat each outcome as committed. */
  txTreatsControlAsCommitted: z.boolean(),
  txTreatsConflictAsCommitted: z.boolean(),
});
export type ExecProbe = z.infer<typeof execProbeSchema>;

/** POST /api/diag/distinguish */
export const distinguishProbeSchema = z.strictObject({
  submitComment: probeSchema,
  distinguish: probeSchema,
  deleteComment: probeSchema,
});
export type DistinguishProbe = z.infer<typeof distinguishProbeSchema>;

export function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
