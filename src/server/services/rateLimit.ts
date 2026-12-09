import type { RedisPort } from '../ports';
import { keys } from '../redis/keys';

// Submission rate limit (Req 9.7): at most 30 submissions per player per
// 60-second window.
//
// Fixed window per UTC minute, as in the design: the counter key is
// `rl:{userId}:{minute}` with minute = floor(now / 60 000). Once a player
// passes 30 in a window, every further submission in that window is rejected
// until the next minute starts, and `retryAfter` says how many seconds that
// is. A fixed window lets a burst of up to 60 straddle a minute boundary;
// that is accepted, since the limit only protects Server CPU and Redis.
//
// Rejected requests still increment the counter, which is harmless: the
// window ends at the same time either way. The key expires after 120 s so
// old windows clean themselves up.

export const RATE_LIMIT_MAX = 30;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_KEY_TTL_S = 120;

export type RateLimitResult =
  | { ok: true; count: number }
  | { ok: false; count: number; retryAfter: number };

/** The fixed window index for an instant. */
export function rateLimitWindow(nowMs: number): number {
  return Math.floor(nowMs / RATE_LIMIT_WINDOW_MS);
}

/** Whole seconds until the next window starts, at least 1. */
export function secondsToNextWindow(nowMs: number): number {
  const nextStart = (rateLimitWindow(nowMs) + 1) * RATE_LIMIT_WINDOW_MS;
  return Math.max(1, Math.ceil((nextStart - nowMs) / 1000));
}

/**
 * Counts one submission for `userId` and reports whether it is allowed.
 * Redis errors propagate (the route maps them to 503).
 */
export async function checkRateLimit(
  redis: RedisPort,
  userId: string,
  nowMs: number,
  max: number = RATE_LIMIT_MAX,
  keyOf: (userId: string, minute: number) => string = keys.rateLimit
): Promise<RateLimitResult> {
  const key = keyOf(userId, rateLimitWindow(nowMs));
  const count = await redis.incrBy(key, 1);
  if (count === 1) await redis.expire(key, RATE_LIMIT_KEY_TTL_S);
  if (count > max) {
    return { ok: false, count, retryAfter: secondsToNextWindow(nowMs) };
  }
  return { ok: true, count };
}
