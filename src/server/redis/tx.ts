import type { RedisPort, RedisTxCommand, RedisTxPort } from '../ports';

// Optimistic Redis transactions with retry (design "Transaction contention").
//
// One attempt is: watch the keys, let `body` read through the plain client
// and decide, then either release the watch (skip) or queue the writes after
// `multi` and `exec`. Reads go through the plain client because commands on
// the real transaction client resolve to the client, not to values; a read
// made after `watch` is still covered by the watch.
//
// `exec` signals a conflict (a watched key changed) in one of three ways,
// depending on the client: it resolves to null, resolves to an array with
// fewer replies than queued commands (the real client gives `[]`), or
// throws. All three count as "not committed" and the attempt is retried.

export const DEFAULT_TX_ATTEMPTS = 3;

/** Thrown when every attempt hit a conflict. Routes map it to 503. */
export class TransactionConflictError extends Error {
  readonly attempts: number;

  constructor(attempts: number, keys: readonly string[], cause?: unknown) {
    super(
      `Redis transaction on ${keys.join(', ')} did not commit after ${attempts} attempts`,
      cause === undefined ? undefined : { cause }
    );
    this.name = 'TransactionConflictError';
    this.attempts = attempts;
  }
}

/** The write commands a transaction body may queue. */
export type TxWriter = Pick<RedisTxPort, RedisTxCommand>;

export type TxWrites = (tx: TxWriter) => Promise<void>;

/** What the body decided: commit writes, or leave Redis unchanged. */
export type TxPlan<T> =
  | { kind: 'commit'; value: T; writes: TxWrites }
  | { kind: 'skip'; value: T };

/** Queue `writes` and return `value` once they commit. */
export function commit<T>(value: T, writes: TxWrites): TxPlan<T> {
  return { kind: 'commit', value, writes };
}

/** Write nothing and return `value` (releases the watch). */
export function skip<T>(value: T): TxPlan<T> {
  return { kind: 'skip', value };
}

export type TxBody<T> = (
  redis: RedisPort,
  attempt: number
) => Promise<TxPlan<T>>;

export type TxOptions = { maxAttempts?: number };

/** Wraps the transaction client and counts the commands queued through it. */
function countingWriter(tx: RedisTxPort): { writer: TxWriter; count: () => number } {
  let queued = 0;
  const queue = async (run: () => Promise<unknown>): Promise<RedisTxPort> => {
    queued++;
    await run();
    return tx;
  };
  const writer: TxWriter = {
    set: (...args) => queue(() => tx.set(...args)),
    del: (...args) => queue(() => tx.del(...args)),
    incrBy: (...args) => queue(() => tx.incrBy(...args)),
    expire: (...args) => queue(() => tx.expire(...args)),
    hSet: (...args) => queue(() => tx.hSet(...args)),
    hSetNX: (...args) => queue(() => tx.hSetNX(...args)),
    hDel: (...args) => queue(() => tx.hDel(...args)),
    zAdd: (...args) => queue(() => tx.zAdd(...args)),
    zRem: (...args) => queue(() => tx.zRem(...args)),
  };
  return { writer, count: () => queued };
}

/** Best-effort cleanup; the original error matters more than this one. */
async function quietly(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // Ignored: the transaction is abandoned either way.
  }
}

type Attempt<T> = { committed: true; value: T } | { committed: false; error?: unknown };

async function attemptOnce<T>(
  redis: RedisPort,
  watchKeys: readonly string[],
  body: TxBody<T>,
  attempt: number
): Promise<Attempt<T>> {
  const tx = await redis.watch(...watchKeys);

  let plan: TxPlan<T>;
  try {
    plan = await body(redis, attempt);
  } catch (error) {
    await quietly(() => tx.unwatch());
    throw error;
  }

  if (plan.kind === 'skip') {
    await tx.unwatch();
    return { committed: true, value: plan.value };
  }

  await tx.multi();
  const { writer, count } = countingWriter(tx);
  try {
    await plan.writes(writer);
  } catch (error) {
    await quietly(() => tx.discard());
    throw error;
  }

  if (count() === 0) {
    // Nothing to commit. An empty exec reply could not be told apart from a
    // conflict, so treat it like a skip.
    await tx.discard();
    return { committed: true, value: plan.value };
  }

  let results: unknown[] | null;
  try {
    results = await tx.exec();
  } catch (error) {
    return { committed: false, error };
  }
  if (results === null || results.length < count()) {
    return { committed: false };
  }
  return { committed: true, value: plan.value };
}

/**
 * Runs `body` inside an optimistic transaction on `watchKeys`, retrying on
 * conflict up to `maxAttempts` times in total (default 3). Errors thrown by
 * `watch`, `body` or the queued writes are not retried.
 */
export async function withTransaction<T>(
  redis: RedisPort,
  watchKeys: readonly string[],
  body: TxBody<T>,
  options: TxOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_TX_ATTEMPTS;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be a positive integer: ${maxAttempts}`);
  }
  if (watchKeys.length === 0) {
    throw new RangeError('withTransaction needs at least one key to watch');
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await attemptOnce(redis, watchKeys, body, attempt);
    if (result.committed) return result.value;
    lastError = result.error;
  }
  throw new TransactionConflictError(maxAttempts, watchKeys, lastError);
}
