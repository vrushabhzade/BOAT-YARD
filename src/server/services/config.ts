import { parsePuzzleConfig } from '../../shared/api';
import type { PuzzleConfig } from '../../shared/sim/types';
import type { Logger } from '../deps';
import type { RedisPort } from '../ports';
import { keys } from '../redis/keys';
import type { TxWriter } from '../redis/tx';

// The Redis copy of a post's PuzzleConfig is the Server's source of truth
// (Req 9.5): the Server never uses config values sent by the Client.

/**
 * The PuzzleConfig stored for the post, or undefined when none is stored or
 * the stored value is unreadable (logged). Redis errors propagate.
 */
export async function loadPostConfig(
  redis: RedisPort,
  postId: string,
  log?: Logger
): Promise<PuzzleConfig | undefined> {
  const text = await redis.get(keys.postConfig(postId));
  if (text === undefined) return undefined;

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    log?.error('Stored PuzzleConfig is not JSON', { postId });
    return undefined;
  }
  const parsed = parsePuzzleConfig(json);
  if (!parsed.ok) {
    log?.error('Stored PuzzleConfig is invalid', {
      postId,
      errors: parsed.errors,
    });
    return undefined;
  }
  return parsed.config;
}

export async function savePostConfig(
  redis: RedisPort,
  postId: string,
  config: PuzzleConfig
): Promise<void> {
  await redis.set(keys.postConfig(postId), JSON.stringify(config));
}

/** Queues the same write as `savePostConfig` inside a transaction. */
export async function queuePostConfig(
  tx: TxWriter,
  postId: string,
  config: PuzzleConfig
): Promise<void> {
  await tx.set(keys.postConfig(postId), JSON.stringify(config));
}
