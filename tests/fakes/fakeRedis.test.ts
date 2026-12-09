import { describe, expect, it } from 'vitest';
import type { RedisPort } from '../../src/server/ports';
import {
  createManualClock,
  FakeRedis,
  runInterleaved,
  type ExecConflictMode,
} from './fakeRedis';

describe('FakeRedis strings and keys', () => {
  it('reads missing keys as undefined and round-trips set/get', async () => {
    const redis = new FakeRedis();
    expect(await redis.get('a')).toBeUndefined();
    expect(await redis.set('a', '1')).toBe('OK');
    expect(await redis.get('a')).toBe('1');
  });

  it('honours nx and xx like the real client', async () => {
    const redis = new FakeRedis();
    expect(await redis.set('a', '1', { xx: true })).toBe('');
    expect(await redis.get('a')).toBeUndefined();
    expect(await redis.set('a', '1', { nx: true })).toBe('OK');
    expect(await redis.set('a', '2', { nx: true })).toBe('');
    expect(await redis.get('a')).toBe('1');
    expect(await redis.set('a', '3', { xx: true })).toBe('OK');
    expect(await redis.get('a')).toBe('3');
  });

  it('deletes keys and counts existing ones', async () => {
    const redis = new FakeRedis();
    await redis.set('a', '1');
    await redis.set('b', '2');
    expect(await redis.exists('a', 'a', 'b', 'c')).toBe(3);
    await redis.del('a', 'c');
    expect(await redis.exists('a', 'b')).toBe(1);
  });

  it('increments integers and rejects non-integers', async () => {
    const redis = new FakeRedis();
    expect(await redis.incrBy('n', 5)).toBe(5);
    expect(await redis.incrBy('n', -2)).toBe(3);
    expect(await redis.get('n')).toBe('3');
    await redis.set('s', 'abc');
    await expect(redis.incrBy('s', 1)).rejects.toThrow(/not an integer/);
  });

  it('rejects commands against a key of another type', async () => {
    const redis = new FakeRedis();
    await redis.hSet('h', { f: 'v' });
    await expect(redis.get('h')).rejects.toThrow(/WRONGTYPE/);
    await expect(redis.zAdd('h', { member: 'm', score: 1 })).rejects.toThrow(
      /WRONGTYPE/
    );
  });
});

describe('FakeRedis expiry', () => {
  it('expires keys on the injected clock', async () => {
    const clock = createManualClock(1_000_000);
    const redis = new FakeRedis({ now: clock.now });
    await redis.incrBy('rl', 1);
    await redis.expire('rl', 120);
    clock.advance(119_999);
    expect(await redis.get('rl')).toBe('1');
    clock.advance(1);
    expect(await redis.get('rl')).toBeUndefined();
    expect(redis.keys()).toEqual([]);
  });

  it('supports set with an expiration Date and clears the TTL on a plain set', async () => {
    const clock = createManualClock(0);
    const redis = new FakeRedis({ now: clock.now });
    await redis.set('a', '1', { expiration: new Date(10_000) });
    clock.advance(9_999);
    expect(await redis.get('a')).toBe('1');
    await redis.set('a', '2');
    clock.advance(100_000);
    expect(await redis.get('a')).toBe('2');
  });

  it('keeps the TTL across incrBy and ignores expire on missing keys', async () => {
    const clock = createManualClock(0);
    const redis = new FakeRedis({ now: clock.now });
    await redis.expire('missing', 10);
    expect(await redis.exists('missing')).toBe(0);
    await redis.incrBy('n', 1);
    await redis.expire('n', 10);
    await redis.incrBy('n', 1);
    clock.advance(10_000);
    expect(await redis.get('n')).toBeUndefined();
  });
});

describe('FakeRedis hashes', () => {
  it('hSet returns the number of new fields', async () => {
    const redis = new FakeRedis();
    expect(await redis.hSet('h', { a: '1', b: '2' })).toBe(2);
    expect(await redis.hSet('h', { b: '3', c: '4' })).toBe(1);
    expect(await redis.hGetAll('h')).toEqual({ a: '1', b: '3', c: '4' });
    expect(await redis.hGet('h', 'b')).toBe('3');
    expect(await redis.hGet('h', 'z')).toBeUndefined();
  });

  it('hSetNX writes only a missing field', async () => {
    const redis = new FakeRedis();
    expect(await redis.hSetNX('h', 'u1', '1')).toBe(1);
    expect(await redis.hSetNX('h', 'u1', '2')).toBe(0);
    expect(await redis.hGet('h', 'u1')).toBe('1');
  });

  it('hGetAll of a missing key is empty and hDel removes emptied keys', async () => {
    const redis = new FakeRedis();
    expect(await redis.hGetAll('none')).toEqual({});
    await redis.hSet('h', { a: '1', b: '2' });
    expect(await redis.hDel('h', ['a', 'x'])).toBe(1);
    expect(await redis.hDel('h', ['b'])).toBe(1);
    expect(await redis.exists('h')).toBe(0);
  });
});

describe('FakeRedis sorted sets', () => {
  async function seeded(): Promise<FakeRedis> {
    const redis = new FakeRedis();
    await redis.zAdd(
      'z',
      { member: 'carol', score: 20 },
      { member: 'alice', score: 10 },
      { member: 'bob', score: 20 },
      { member: 'dave', score: 30 }
    );
    return redis;
  }

  it('zAdd counts only new members and updates scores', async () => {
    const redis = await seeded();
    expect(
      await redis.zAdd(
        'z',
        { member: 'alice', score: 40 },
        { member: 'erin', score: 5 }
      )
    ).toBe(1);
    expect(await redis.zScore('z', 'alice')).toBe(40);
    expect(await redis.zCard('z')).toBe(5);
  });

  it('orders by score then member, with rank and reverse ranges', async () => {
    const redis = await seeded();
    const members = (list: { member: string }[]) => list.map((m) => m.member);
    expect(members(await redis.zRange('z', 0, -1))).toEqual([
      'alice',
      'bob',
      'carol',
      'dave',
    ]);
    expect(
      members(await redis.zRange('z', 0, 1, { by: 'rank', reverse: true }))
    ).toEqual(['dave', 'carol']);
    expect(members(await redis.zRange('z', -2, -1, { by: 'rank' }))).toEqual([
      'carol',
      'dave',
    ]);
    expect(await redis.zRange('z', 3, 1)).toEqual([]);
    expect(await redis.zRange('missing', 0, -1)).toEqual([]);
  });

  it('supports score ranges with exclusive bounds, infinity, reverse and limit', async () => {
    const redis = await seeded();
    const members = (list: { member: string }[]) => list.map((m) => m.member);
    expect(await redis.zRange('z', 20, 20, { by: 'score' })).toEqual([
      { member: 'bob', score: 20 },
      { member: 'carol', score: 20 },
    ]);
    expect(
      members(await redis.zRange('z', '(10', '+inf', { by: 'score' }))
    ).toEqual(['bob', 'carol', 'dave']);
    expect(
      members(
        await redis.zRange('z', '-inf', '(30', { by: 'score', reverse: true })
      )
    ).toEqual(['carol', 'bob', 'alice']);
    expect(
      members(
        await redis.zRange('z', '-inf', '+inf', {
          by: 'score',
          reverse: true,
          limit: { offset: 1, count: 2 },
        })
      )
    ).toEqual(['carol', 'bob']);
  });

  it('rejects limit on rank ranges like the real client', async () => {
    const redis = await seeded();
    await expect(
      redis.zRange('z', 0, -1, { by: 'rank', limit: { offset: 0, count: 1 } })
    ).rejects.toThrow(/limit/);
  });

  it('zRank, zScore and zRem', async () => {
    const redis = await seeded();
    expect(await redis.zRank('z', 'alice')).toBe(0);
    expect(await redis.zRank('z', 'carol')).toBe(2);
    expect(await redis.zRank('z', 'nobody')).toBeUndefined();
    expect(await redis.zScore('z', 'nobody')).toBeUndefined();
    expect(await redis.zRem('z', ['alice', 'nobody'])).toBe(1);
    expect(await redis.zRank('z', 'bob')).toBe(0);
  });
});

describe('FakeRedis transactions', () => {
  it('queues commands after multi and applies them on exec', async () => {
    const redis = new FakeRedis();
    await redis.set('k', '1');
    const tx = await redis.watch('k');
    const current = Number(await redis.get('k'));
    await tx.multi();
    await tx.set('k', String(current + 1));
    await tx.zAdd('z', { member: 'm', score: 1 });
    await tx.hSetNX('h', 'f', 'v');
    expect(await redis.get('k')).toBe('1');
    expect(await tx.exec()).toEqual(['OK', 1, 1]);
    expect(await redis.get('k')).toBe('2');
    expect(await redis.zScore('z', 'm')).toBe(1);
  });

  it.each<[ExecConflictMode, unknown]>([
    ['empty', []],
    ['null', null],
  ])(
    'aborts on a concurrent write to a watched key (%s mode)',
    async (mode, expected) => {
      const redis = new FakeRedis({ execConflict: mode });
      await redis.set('k', '1');
      const tx = await redis.watch('k');
      await redis.set('k', 'other');
      await tx.multi();
      await tx.set('k', 'mine');
      await tx.set('untouched', 'x');
      expect(await tx.exec()).toEqual(expected);
      expect(await redis.get('k')).toBe('other');
      expect(await redis.get('untouched')).toBeUndefined();
    }
  );

  it('rejects exec on conflict in throw mode and applies nothing', async () => {
    const redis = new FakeRedis({ execConflict: 'throw' });
    const tx = await redis.watch('k');
    await redis.hSet('k', { a: '1' });
    await tx.multi();
    await tx.del('k');
    await expect(tx.exec()).rejects.toThrow(/aborted/);
    expect(await redis.hGetAll('k')).toEqual({ a: '1' });
  });

  it('detects creation of a watched missing key and expiry of a watched key', async () => {
    const clock = createManualClock(0);
    const redis = new FakeRedis({ now: clock.now });
    const tx1 = await redis.watch('claim');
    await redis.set('claim', 'someone');
    await tx1.multi();
    await tx1.set('claim', 'me');
    expect(await tx1.exec()).toEqual([]);

    await redis.set('ttl', '1', { expiration: new Date(5_000) });
    const tx2 = await redis.watch('ttl');
    clock.advance(5_000);
    await tx2.multi();
    await tx2.set('ttl', '2');
    expect(await tx2.exec()).toEqual([]);
  });

  it('a write by the same transaction before multi also aborts it', async () => {
    const redis = new FakeRedis();
    const tx = await redis.watch('k');
    await tx.set('k', 'early');
    await tx.multi();
    await tx.set('k', 'late');
    expect(await tx.exec()).toEqual([]);
    expect(await redis.get('k')).toBe('early');
  });

  it('discard drops queued commands and closes the transaction', async () => {
    const redis = new FakeRedis();
    const tx = await redis.watch('k');
    await tx.multi();
    await tx.set('k', 'v');
    await tx.discard();
    expect(await redis.get('k')).toBeUndefined();
    await expect(tx.exec()).rejects.toThrow(/closed/);
  });

  it('unwatch lets the transaction commit despite later writes', async () => {
    const redis = new FakeRedis();
    await redis.set('gold', '50');
    const tx = await redis.watch('gold');
    await tx.multi();
    await tx.incrBy('gold', 30);
    await tx.unwatch();
    await redis.incrBy('gold', -20);
    expect(await tx.exec()).toEqual([60]);
    expect(await redis.get('gold')).toBe('60');
  });

  it('requires multi before exec', async () => {
    const redis = new FakeRedis();
    const tx = await redis.watch('k');
    await expect(tx.exec()).rejects.toThrow(/multi/);
  });
});

describe('FakeRedis failure injection', () => {
  it('failNext fails one matching call, then recovers', async () => {
    const redis = new FakeRedis();
    redis.failNext('get', new Error('boom'));
    await redis.set('a', '1');
    await expect(redis.get('a')).rejects.toThrow('boom');
    expect(await redis.get('a')).toBe('1');
  });

  it('failWhen applies until removed and sees transaction calls', async () => {
    const redis = new FakeRedis();
    const remove = redis.failWhen((call) =>
      call.method === 'exec' ? new Error('storage down') : undefined
    );
    const tx = await redis.watch('k');
    await tx.multi();
    await tx.set('k', 'v');
    await expect(tx.exec()).rejects.toThrow('storage down');
    expect(await redis.get('k')).toBeUndefined();
    remove();
    const tx2 = await redis.watch('k');
    await tx2.multi();
    await tx2.set('k', 'v');
    expect(await tx2.exec()).toEqual(['OK']);
  });

  it('logs every call with its arguments', async () => {
    const redis = new FakeRedis();
    await redis.hSet('h', { a: '1' });
    const tx = await redis.watch('h');
    await tx.multi();
    await tx.hDel('h', ['a']);
    await tx.exec();
    expect(redis.calls.map((c) => [c.method, c.tx])).toEqual([
      ['hSet', false],
      ['watch', false],
      ['multi', true],
      ['hDel', true],
      ['exec', true],
    ]);
    expect(redis.calls[0]?.args).toEqual(['h', { a: '1' }]);
  });
});

describe('runInterleaved', () => {
  async function naiveIncrement(client: RedisPort): Promise<void> {
    const current = Number((await client.get('n')) ?? '0');
    await client.set('n', String(current + 1));
  }

  async function txIncrement(client: RedisPort): Promise<number> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const tx = await client.watch('n');
      const current = Number((await client.get('n')) ?? '0');
      await tx.multi();
      await tx.set('n', String(current + 1));
      const result = await tx.exec();
      if (result !== null && result.length === 1) return attempt;
    }
    throw new Error('too many retries');
  }

  it('an explicit order reproduces a lost update', async () => {
    const redis = new FakeRedis();
    const { trace } = await runInterleaved(
      redis,
      [naiveIncrement, naiveIncrement],
      {
        order: [0, 1, 0, 1],
      }
    );
    expect(trace).toEqual([
      { task: 0, method: 'get' },
      { task: 1, method: 'get' },
      { task: 0, method: 'set' },
      { task: 1, method: 'set' },
    ]);
    expect(await redis.get('n')).toBe('1');
  });

  it('is deterministic per seed and explores different orders across seeds', async () => {
    const finals = new Set<string | undefined>();
    const traces = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const redis = new FakeRedis();
      const tasks = [naiveIncrement, naiveIncrement, naiveIncrement];
      const first = await runInterleaved(redis, tasks, { seed });
      const again = await runInterleaved(new FakeRedis(), tasks, { seed });
      expect(again.trace).toEqual(first.trace);
      finals.add(await redis.get('n'));
      traces.add(JSON.stringify(first.trace));
    }
    expect(traces.size).toBeGreaterThan(1);
    // Some schedules lose updates and some do not.
    expect(finals.has('3')).toBe(true);
    expect([...finals].some((v) => v !== '3')).toBe(true);
  });

  it('watch/multi/exec with retry never loses an update under any seed', async () => {
    for (let seed = 0; seed < 60; seed++) {
      const taskCount = 1 + (seed % 5);
      const redis = new FakeRedis();
      const tasks = Array.from({ length: taskCount }, () => txIncrement);
      const { results } = await runInterleaved(redis, tasks, { seed });
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(await redis.get('n')).toBe(String(taskCount));
    }
  });

  it('reports task failures without stopping other tasks', async () => {
    const redis = new FakeRedis();
    redis.failNext('set', new Error('injected'));
    const { results } = await runInterleaved(
      redis,
      [naiveIncrement, naiveIncrement],
      {
        order: [0, 0, 1, 1],
      }
    );
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
    expect(await redis.get('n')).toBe('1');
  });

  it('fails fast when a task has two Redis commands pending at once', async () => {
    const redis = new FakeRedis();
    const parallelReads = async (client: RedisPort): Promise<void> => {
      await Promise.all([client.get('a'), client.get('b')]);
    };
    await expect(runInterleaved(redis, [parallelReads], { seed: 1 })).rejects.toThrow(
      /task 0 started get while its get was still pending/
    );
  });

  it('fails after the idle timeout when a task awaits a non-Redis promise', async () => {
    const redis = new FakeRedis();
    const blocked = async (client: RedisPort): Promise<void> => {
      await client.get('a');
      await new Promise<void>(() => {});
    };
    await expect(
      runInterleaved(redis, [blocked], { seed: 1 }, { idleTimeoutMs: 20 })
    ).rejects.toThrow(/no task paused or finished for 20 ms/);
  });
});
