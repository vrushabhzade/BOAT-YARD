import { describe, expect, it } from 'vitest';
import type { RedisPort } from '../../../src/server/ports';
import {
  commit,
  skip,
  TransactionConflictError,
  withTransaction,
} from '../../../src/server/redis/tx';
import {
  FakeRedis,
  runInterleaved,
  type ExecConflictMode,
} from '../../fakes/fakeRedis';

// withTransaction (task 3.3): watch → read → decide → multi/exec, retrying
// up to 3 times when exec reports a conflict in any of its three forms.

const KEY = 'counter';
const MODES: readonly ExecConflictMode[] = ['empty', 'null', 'throw'];

/** Read-modify-write increment of KEY; returns the value it wrote. */
function increment(redis: RedisPort): Promise<number> {
  return withTransaction(redis, [KEY], async (read) => {
    const next = Number((await read.get(KEY)) ?? '0') + 1;
    return commit(next, async (tx) => {
      await tx.set(KEY, String(next));
    });
  });
}

function txCalls(redis: FakeRedis, method: string): number {
  return redis.calls.filter((c) => c.tx && c.method === method).length;
}

describe('withTransaction', () => {
  it('commits the queued writes and returns the value', async () => {
    const redis = new FakeRedis();
    await redis.set(KEY, '4');
    expect(await increment(redis)).toBe(5);
    expect(await redis.get(KEY)).toBe('5');
    expect(txCalls(redis, 'exec')).toBe(1);
  });

  it('skip releases the watch and writes nothing', async () => {
    const redis = new FakeRedis();
    const value = await withTransaction(redis, [KEY], async () => skip('kept'));
    expect(value).toBe('kept');
    expect(await redis.get(KEY)).toBeUndefined();
    expect(txCalls(redis, 'unwatch')).toBe(1);
    expect(txCalls(redis, 'multi')).toBe(0);
  });

  it('a commit with no writes behaves like skip', async () => {
    const redis = new FakeRedis();
    const value = await withTransaction(redis, [KEY], async () =>
      commit(7, async () => {})
    );
    expect(value).toBe(7);
    expect(txCalls(redis, 'exec')).toBe(0);
    expect(txCalls(redis, 'discard')).toBe(1);
  });

  describe.each(MODES)("with exec conflict mode '%s'", (mode) => {
    it('retries after a conflict and then commits', async () => {
      const redis = new FakeRedis({ execConflict: mode });
      const attempts: number[] = [];
      const value = await withTransaction(redis, [KEY], async (read, attempt) => {
        attempts.push(attempt);
        if (attempt === 1) await read.set(KEY, 'changed by someone else');
        return commit(attempt, async (tx) => {
          await tx.set(KEY, `attempt ${attempt}`);
        });
      });
      expect(attempts).toEqual([1, 2]);
      expect(value).toBe(2);
      expect(await redis.get(KEY)).toBe('attempt 2');
    });

    it('gives up after 3 attempts with TransactionConflictError', async () => {
      const redis = new FakeRedis({ execConflict: mode });
      let calls = 0;
      const run = withTransaction(redis, [KEY], async (read) => {
        calls++;
        await read.set(KEY, `interference ${calls}`);
        return commit(null, async (tx) => {
          await tx.set(KEY, 'never');
        });
      });
      await expect(run).rejects.toBeInstanceOf(TransactionConflictError);
      await expect(run).rejects.toMatchObject({ attempts: 3 });
      expect(calls).toBe(3);
      expect(await redis.get(KEY)).toBe('interference 3');
    });

    it('loses no increments under interleaving', async () => {
      for (let seed = 0; seed < 40; seed++) {
        const redis = new FakeRedis({ execConflict: mode });
        const tasks = [0, 1, 2, 3].map(() => (client: FakeRedis) => increment(client));
        const { results } = await runInterleaved(redis, tasks, { seed });
        const committed = results.filter((r) => r.status === 'fulfilled').length;
        for (const r of results) {
          if (r.status === 'rejected') {
            expect(r.reason).toBeInstanceOf(TransactionConflictError);
          }
        }
        expect(Number((await redis.get(KEY)) ?? '0')).toBe(committed);
      }
    });

    it('two concurrent increments both commit', async () => {
      for (let seed = 0; seed < 40; seed++) {
        const redis = new FakeRedis({ execConflict: mode });
        const tasks = [0, 1].map(() => (client: FakeRedis) => increment(client));
        const { results } = await runInterleaved(redis, tasks, { seed });
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect(await redis.get(KEY)).toBe('2');
      }
    });
  });

  it('does not retry when the body throws, and releases the watch', async () => {
    const redis = new FakeRedis();
    let calls = 0;
    const run = withTransaction(redis, [KEY], async () => {
      calls++;
      throw new Error('bad state');
    });
    await expect(run).rejects.toThrow('bad state');
    expect(calls).toBe(1);
    expect(txCalls(redis, 'unwatch')).toBe(1);
  });

  it('discards the transaction when queuing a write throws', async () => {
    const redis = new FakeRedis();
    redis.failWhen((call) =>
      call.tx && call.method === 'set' ? new Error('queue failed') : undefined
    );
    const run = withTransaction(redis, [KEY], async () =>
      commit(1, async (tx) => {
        await tx.set(KEY, '1');
      })
    );
    await expect(run).rejects.toThrow('queue failed');
    expect(txCalls(redis, 'discard')).toBe(1);
    expect(await redis.get(KEY)).toBeUndefined();
  });

  it('propagates a watch failure without retrying', async () => {
    const redis = new FakeRedis();
    redis.failNext('watch', new Error('redis down'));
    await expect(increment(redis)).rejects.toThrow('redis down');
    expect(redis.calls.filter((c) => c.method === 'watch')).toHaveLength(1);
  });

  it('rejects an empty key list and a bad attempt count', async () => {
    const redis = new FakeRedis();
    await expect(
      withTransaction(redis, [], async () => skip(0))
    ).rejects.toThrow(RangeError);
    await expect(
      withTransaction(redis, [KEY], async () => skip(0), { maxAttempts: 0 })
    ).rejects.toThrow(RangeError);
  });
});
