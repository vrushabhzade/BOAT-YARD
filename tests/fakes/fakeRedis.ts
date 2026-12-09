// In-memory fake of the Devvit Redis subset in `RedisPort`/`RedisTxPort`.
//
// Behaviour follows the real `@devvit/redis` client (0.15.x):
// - missing values read as `undefined`; `hGetAll` of a missing key is `{}`
// - `set` returns 'OK', or '' when `nx`/`xx` prevents the write
// - `zRange` defaults to `by: 'rank'`; `limit` is rejected for rank ranges;
//   score ranges without `limit` are capped at 1000 members like the client;
//   with `reverse`, score ranges still take (min, max)
// - optimistic transactions: every write bumps a per-key version; `exec`
//   aborts when a watched key's version changed since `watch` (including
//   writes made by the same transaction before `multi`, as in Redis)
//
// Test-only extras: an injectable clock, failure injection, a call log and
// `runInterleaved`, a deterministic scheduler that yields before every
// Redis command so concurrent tasks can be explored under chosen orders.
import type {
  RedisPort,
  RedisTxPort,
  SetOptions,
  ZMember,
  ZRangeOptions,
} from '../../src/server/ports';
import { nextInt, seedPrng } from '../../src/shared/sim/prng';

export type RedisMethod =
  | Exclude<keyof RedisPort, 'watch'>
  | 'watch'
  | 'unwatch'
  | 'multi'
  | 'exec'
  | 'discard';

export type RedisCall = {
  method: RedisMethod;
  args: readonly unknown[];
  /** True when the command was issued on a transaction client. */
  tx: boolean;
};

/** Returns an error to throw for this call, or undefined to let it run. */
export type FailureRule = (call: RedisCall) => Error | undefined;

/**
 * What `exec` does when a watched key changed:
 * - 'empty': resolves to `[]` (what the real client produces from an empty
 *   server reply; the default)
 * - 'null': resolves to `null` (Redis protocol and the Devvit docs example)
 * - 'throw': rejects with an Error
 */
export type ExecConflictMode = 'empty' | 'null' | 'throw';

export type FakeRedisOptions = {
  /** Clock in epoch milliseconds, used for expiry. Defaults to Date.now. */
  now?: () => number;
  execConflict?: ExecConflictMode;
};

export type ManualClock = {
  now: () => number;
  advance: (ms: number) => void;
  set: (ms: number) => void;
};

export function createManualClock(startMs = 0): ManualClock {
  let t = startMs;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    set: (ms) => {
      t = ms;
    },
  };
}

type StoredValue =
  | { kind: 'string'; value: string }
  | { kind: 'hash'; fields: Map<string, string> }
  | { kind: 'zset'; members: Map<string, number> };

type Entry = { value: StoredValue; expiresAt: number | undefined };

/** Awaited before every command; `runInterleaved` uses it to pause tasks. */
export type Gate = (method: RedisMethod) => Promise<void>;

const WRONGTYPE =
  'WRONGTYPE Operation against a key holding the wrong kind of value';
const SCORE_RANGE_DEFAULT_COUNT = 1000;

function compareMembers(a: ZMember, b: ZMember): number {
  if (a.score !== b.score) return a.score < b.score ? -1 : 1;
  if (a.member === b.member) return 0;
  return a.member < b.member ? -1 : 1;
}

type ScoreBound = { value: number; exclusive: boolean };

function parseScoreBound(raw: number | string): ScoreBound {
  if (typeof raw === 'number') return { value: raw, exclusive: false };
  const exclusive = raw.startsWith('(');
  const text = exclusive ? raw.slice(1) : raw;
  const lowered = text.toLowerCase();
  const value =
    lowered === '-inf'
      ? -Infinity
      : lowered === '+inf' || lowered === 'inf'
        ? Infinity
        : Number(text);
  if (Number.isNaN(value) || text === '') {
    throw new Error(`ERR min or max is not a float: ${raw}`);
  }
  return { value, exclusive };
}

function aboveMin(score: number, min: ScoreBound): boolean {
  return min.exclusive ? score > min.value : score >= min.value;
}

function belowMax(score: number, max: ScoreBound): boolean {
  return max.exclusive ? score < max.value : score <= max.value;
}

function parseRankIndex(raw: number | string): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n)) {
    throw new Error(`ERR value is not an integer or out of range: ${raw}`);
  }
  return n;
}

/** Shared state behind every client view of one fake Redis. */
export class FakeRedisStore {
  readonly data = new Map<string, Entry>();
  readonly versions = new Map<string, number>();
  readonly calls: RedisCall[] = [];
  readonly rules: FailureRule[] = [];
  readonly oneShot: Array<{ method: RedisMethod | '*'; error: Error }> = [];
  now: () => number;
  execConflict: ExecConflictMode;

  constructor(options: FakeRedisOptions) {
    this.now = options.now ?? (() => Date.now());
    this.execConflict = options.execConflict ?? 'empty';
  }

  /** Logs the call and throws an injected failure if one matches. */
  check(call: RedisCall): void {
    this.calls.push(call);
    const index = this.oneShot.findIndex(
      (f) => f.method === '*' || f.method === call.method
    );
    if (index >= 0) {
      const [failure] = this.oneShot.splice(index, 1);
      if (failure) throw failure.error;
    }
    for (const rule of this.rules) {
      const error = rule(call);
      if (error) throw error;
    }
  }

  touch(key: string): void {
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
  }

  version(key: string): number {
    this.entry(key);
    return this.versions.get(key) ?? 0;
  }

  /** Live entry for the key, purging it first if it has expired. */
  entry(key: string): Entry | undefined {
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && this.now() >= entry.expiresAt) {
      this.data.delete(key);
      this.touch(key);
      return undefined;
    }
    return entry;
  }

  private stringValue(key: string): string | undefined {
    const entry = this.entry(key);
    if (!entry) return undefined;
    if (entry.value.kind !== 'string') throw new Error(WRONGTYPE);
    return entry.value.value;
  }

  private hash(key: string): Map<string, string> | undefined {
    const entry = this.entry(key);
    if (!entry) return undefined;
    if (entry.value.kind !== 'hash') throw new Error(WRONGTYPE);
    return entry.value.fields;
  }

  private zset(key: string): Map<string, number> | undefined {
    const entry = this.entry(key);
    if (!entry) return undefined;
    if (entry.value.kind !== 'zset') throw new Error(WRONGTYPE);
    return entry.value.members;
  }

  private hashForWrite(key: string): Map<string, string> {
    const existing = this.hash(key);
    if (existing) return existing;
    const fields = new Map<string, string>();
    this.data.set(key, {
      value: { kind: 'hash', fields },
      expiresAt: undefined,
    });
    return fields;
  }

  private zsetForWrite(key: string): Map<string, number> {
    const existing = this.zset(key);
    if (existing) return existing;
    const members = new Map<string, number>();
    this.data.set(key, {
      value: { kind: 'zset', members },
      expiresAt: undefined,
    });
    return members;
  }

  private dropIfEmpty(key: string, size: number): void {
    if (size === 0) this.data.delete(key);
  }

  // --- strings and keys ---------------------------------------------------

  get(key: string): string | undefined {
    return this.stringValue(key);
  }

  set(key: string, value: string, options: SetOptions | undefined): string {
    // The real client drops both flags when both are given.
    const nx = options?.nx === true && options.xx !== true;
    const xx = options?.xx === true && options.nx !== true;
    const exists = this.entry(key) !== undefined;
    if ((nx && exists) || (xx && !exists)) return '';
    let expiresAt: number | undefined;
    if (options?.expiration) {
      const now = this.now();
      const seconds = Math.max(
        1,
        Math.floor((options.expiration.getTime() - now) / 1000)
      );
      expiresAt = now + seconds * 1000;
    }
    this.data.set(key, { value: { kind: 'string', value }, expiresAt });
    this.touch(key);
    return 'OK';
  }

  del(keys: readonly string[]): number {
    let removed = 0;
    for (const key of keys) {
      if (this.entry(key)) {
        this.data.delete(key);
        this.touch(key);
        removed++;
      }
    }
    return removed;
  }

  exists(keys: readonly string[]): number {
    return keys.filter((key) => this.entry(key) !== undefined).length;
  }

  incrBy(key: string, value: number): number {
    const current = this.stringValue(key);
    const base = current === undefined ? 0 : Number(current);
    if (
      current !== undefined &&
      (!/^-?\d+$/.test(current) || !Number.isSafeInteger(base))
    ) {
      throw new Error('ERR value is not an integer or out of range');
    }
    const next = base + value;
    const expiresAt = this.entry(key)?.expiresAt;
    this.data.set(key, {
      value: { kind: 'string', value: String(next) },
      expiresAt,
    });
    this.touch(key);
    return next;
  }

  expire(key: string, seconds: number): void {
    const entry = this.entry(key);
    if (!entry) return;
    if (seconds <= 0) {
      this.data.delete(key);
    } else {
      entry.expiresAt = this.now() + seconds * 1000;
    }
    this.touch(key);
  }

  // --- hashes -------------------------------------------------------------

  hGet(key: string, field: string): string | undefined {
    return this.hash(key)?.get(field);
  }

  hSet(key: string, fieldValues: { [field: string]: string }): number {
    const fields = this.hashForWrite(key);
    let added = 0;
    for (const [field, value] of Object.entries(fieldValues)) {
      if (!fields.has(field)) added++;
      fields.set(field, value);
    }
    this.dropIfEmpty(key, fields.size);
    this.touch(key);
    return added;
  }

  hSetNX(key: string, field: string, value: string): number {
    if (this.hash(key)?.has(field)) return 0;
    this.hashForWrite(key).set(field, value);
    this.touch(key);
    return 1;
  }

  hGetAll(key: string): Record<string, string> {
    return Object.fromEntries(this.hash(key) ?? []);
  }

  hDel(key: string, fields: readonly string[]): number {
    const hash = this.hash(key);
    if (!hash) return 0;
    let removed = 0;
    for (const field of fields) {
      if (hash.delete(field)) removed++;
    }
    if (removed > 0) {
      this.dropIfEmpty(key, hash.size);
      this.touch(key);
    }
    return removed;
  }

  // --- sorted sets --------------------------------------------------------

  zAdd(key: string, members: readonly ZMember[]): number {
    const zset = this.zsetForWrite(key);
    let added = 0;
    for (const { member, score } of members) {
      if (!zset.has(member)) added++;
      zset.set(member, score);
    }
    this.dropIfEmpty(key, zset.size);
    this.touch(key);
    return added;
  }

  private sorted(key: string): ZMember[] {
    const zset = this.zset(key);
    if (!zset) return [];
    return [...zset]
      .map(([member, score]) => ({ member, score }))
      .sort(compareMembers);
  }

  zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options: ZRangeOptions | undefined
  ): ZMember[] {
    const by = options?.by ?? 'rank';
    if (by === 'lex') {
      throw new Error("FakeRedis: zRange with by: 'lex' is not implemented");
    }
    if (by === 'rank') {
      if (options?.limit) {
        throw new Error(
          "zRange parsing error: 'limit' only allowed when 'options.by' is 'lex' or 'score'"
        );
      }
      const list = this.sorted(key);
      if (options?.reverse) list.reverse();
      const n = list.length;
      let from = parseRankIndex(start);
      let to = parseRankIndex(stop);
      if (from < 0) from += n;
      if (to < 0) to += n;
      from = Math.max(0, from);
      to = Math.min(n - 1, to);
      return from > to ? [] : list.slice(from, to + 1);
    }
    const min = parseScoreBound(start);
    const max = parseScoreBound(stop);
    const list = this.sorted(key).filter(
      (m) => aboveMin(m.score, min) && belowMax(m.score, max)
    );
    if (options?.reverse) list.reverse();
    const offset = options?.limit?.offset ?? 0;
    const count = options?.limit?.count ?? SCORE_RANGE_DEFAULT_COUNT;
    if (offset < 0) return [];
    return count < 0 ? list.slice(offset) : list.slice(offset, offset + count);
  }

  zRank(key: string, member: string): number | undefined {
    const index = this.sorted(key).findIndex((m) => m.member === member);
    return index < 0 ? undefined : index;
  }

  zScore(key: string, member: string): number | undefined {
    return this.zset(key)?.get(member);
  }

  zRem(key: string, members: readonly string[]): number {
    const zset = this.zset(key);
    if (!zset) return 0;
    let removed = 0;
    for (const member of members) {
      if (zset.delete(member)) removed++;
    }
    if (removed > 0) {
      this.dropIfEmpty(key, zset.size);
      this.touch(key);
    }
    return removed;
  }

  zCard(key: string): number {
    return this.zset(key)?.size ?? 0;
  }
}

const passThrough: Gate = async () => {};

/**
 * Fake Redis client. Every view created with `withGate` shares the same
 * data, failure rules and call log.
 */
export class FakeRedis implements RedisPort {
  private readonly store: FakeRedisStore;
  private readonly gate: Gate;

  /** `shared` is internal: `withGate` uses it to build views on one store. */
  constructor(
    options: FakeRedisOptions = {},
    shared?: { store: FakeRedisStore; gate: Gate }
  ) {
    this.store = shared?.store ?? new FakeRedisStore(options);
    this.gate = shared?.gate ?? passThrough;
  }

  /** A client on the same data whose every command first awaits `gate`. */
  withGate(gate: Gate): FakeRedis {
    return new FakeRedis({}, { store: this.store, gate });
  }

  /** Waits for the gate, then logs the call and applies failure injection. */
  private async enter(
    method: RedisMethod,
    args: readonly unknown[]
  ): Promise<void> {
    await this.gate(method);
    this.store.check({ method, args, tx: false });
  }

  // --- test controls ------------------------------------------------------

  /** Makes the next call to `method` (or any method for '*') throw. */
  failNext(
    method: RedisMethod | '*',
    error: Error = new Error(`injected ${method} failure`)
  ): void {
    this.store.oneShot.push({ method, error });
  }

  /** Adds a persistent failure rule; returns a function that removes it. */
  failWhen(rule: FailureRule): () => void {
    this.store.rules.push(rule);
    return () => {
      const index = this.store.rules.indexOf(rule);
      if (index >= 0) this.store.rules.splice(index, 1);
    };
  }

  clearFailures(): void {
    this.store.rules.length = 0;
    this.store.oneShot.length = 0;
  }

  setExecConflictMode(mode: ExecConflictMode): void {
    this.store.execConflict = mode;
  }

  /** Every command issued so far, in execution order. */
  get calls(): readonly RedisCall[] {
    return this.store.calls;
  }

  /** Live (non-expired) keys. The real API has no key scan; tests only. */
  keys(): string[] {
    return [...this.store.data.keys()].filter((key) => this.store.entry(key));
  }

  // --- RedisPort ----------------------------------------------------------

  async get(key: string): Promise<string | undefined> {
    await this.enter('get', [key]);
    return this.store.get(key);
  }

  async set(key: string, value: string, options?: SetOptions): Promise<string> {
    await this.enter('set', [key, value, options]);
    return this.store.set(key, value, options);
  }

  async del(...keys: string[]): Promise<void> {
    await this.enter('del', keys);
    this.store.del(keys);
  }

  async exists(...keys: string[]): Promise<number> {
    await this.enter('exists', keys);
    return this.store.exists(keys);
  }

  async incrBy(key: string, value: number): Promise<number> {
    await this.enter('incrBy', [key, value]);
    return this.store.incrBy(key, value);
  }

  async expire(key: string, seconds: number): Promise<void> {
    await this.enter('expire', [key, seconds]);
    this.store.expire(key, seconds);
  }

  async hGet(key: string, field: string): Promise<string | undefined> {
    await this.enter('hGet', [key, field]);
    return this.store.hGet(key, field);
  }

  async hSet(
    key: string,
    fieldValues: { [field: string]: string }
  ): Promise<number> {
    await this.enter('hSet', [key, fieldValues]);
    return this.store.hSet(key, fieldValues);
  }

  async hSetNX(key: string, field: string, value: string): Promise<number> {
    await this.enter('hSetNX', [key, field, value]);
    return this.store.hSetNX(key, field, value);
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    await this.enter('hGetAll', [key]);
    return this.store.hGetAll(key);
  }

  async hDel(key: string, fields: string[]): Promise<number> {
    await this.enter('hDel', [key, fields]);
    return this.store.hDel(key, fields);
  }

  async zAdd(key: string, ...members: ZMember[]): Promise<number> {
    await this.enter('zAdd', [key, ...members]);
    return this.store.zAdd(key, members);
  }

  async zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: ZRangeOptions
  ): Promise<{ member: string; score: number }[]> {
    await this.enter('zRange', [key, start, stop, options]);
    return this.store.zRange(key, start, stop, options);
  }

  async zRank(key: string, member: string): Promise<number | undefined> {
    await this.enter('zRank', [key, member]);
    return this.store.zRank(key, member);
  }

  async zScore(key: string, member: string): Promise<number | undefined> {
    await this.enter('zScore', [key, member]);
    return this.store.zScore(key, member);
  }

  async zRem(key: string, members: string[]): Promise<number> {
    await this.enter('zRem', [key, members]);
    return this.store.zRem(key, members);
  }

  async zCard(key: string): Promise<number> {
    await this.enter('zCard', [key]);
    return this.store.zCard(key);
  }

  async watch(...keys: string[]): Promise<RedisTxPort> {
    await this.enter('watch', keys);
    const tx = new FakeTx(this.store, this.gate);
    tx.addWatches(keys);
    return tx;
  }
}

type TxState = 'watching' | 'queued' | 'closed';

/** Transaction client returned by `FakeRedis.watch`. */
export class FakeTx implements RedisTxPort {
  private readonly watched = new Map<string, number>();
  private readonly queue: Array<() => unknown> = [];
  private state: TxState = 'watching';

  constructor(
    private readonly store: FakeRedisStore,
    private readonly gate: Gate
  ) {}

  addWatches(keys: readonly string[]): void {
    for (const key of keys) {
      if (!this.watched.has(key))
        this.watched.set(key, this.store.version(key));
    }
  }

  private async enter(
    method: RedisMethod,
    args: readonly unknown[]
  ): Promise<void> {
    await this.gate(method);
    if (this.state === 'closed') {
      throw new Error(`FakeRedis: ${method} on a closed transaction`);
    }
    this.store.check({ method, args, tx: true });
  }

  /** Queues the command after `multi`, otherwise runs it immediately. */
  private async command(
    method: RedisMethod,
    args: readonly unknown[],
    run: () => unknown
  ): Promise<this> {
    await this.enter(method, args);
    if (this.state === 'queued') this.queue.push(run);
    else run();
    return this;
  }

  private close(): void {
    this.state = 'closed';
    this.queue.length = 0;
    this.watched.clear();
  }

  async watch(...keys: string[]): Promise<this> {
    await this.enter('watch', keys);
    if (this.state === 'queued') {
      throw new Error('ERR WATCH inside MULTI is not allowed');
    }
    this.addWatches(keys);
    return this;
  }

  async unwatch(): Promise<this> {
    await this.enter('unwatch', []);
    this.watched.clear();
    return this;
  }

  async multi(): Promise<void> {
    await this.enter('multi', []);
    if (this.state === 'queued')
      throw new Error('FakeRedis: transaction already started');
    this.state = 'queued';
  }

  async exec(): Promise<unknown[] | null> {
    try {
      await this.enter('exec', []);
    } catch (error) {
      this.close();
      throw error;
    }
    if (this.state !== 'queued') {
      this.close();
      throw new Error('FakeRedis: multi() must be called before exec()');
    }
    const conflicted = [...this.watched].some(
      ([key, version]) => this.store.version(key) !== version
    );
    if (conflicted) {
      this.close();
      switch (this.store.execConflict) {
        case 'null':
          return null;
        case 'throw':
          throw new Error(
            'FakeRedis: transaction aborted, a watched key changed'
          );
        case 'empty':
          return [];
      }
    }
    const results = this.queue.map((run) => {
      try {
        return run();
      } catch (error) {
        return error;
      }
    });
    this.close();
    return results;
  }

  async discard(): Promise<void> {
    await this.enter('discard', []);
    this.close();
  }

  set(key: string, value: string, options?: SetOptions): Promise<this> {
    return this.command('set', [key, value, options], () =>
      this.store.set(key, value, options)
    );
  }

  del(...keys: string[]): Promise<this> {
    return this.command('del', keys, () => this.store.del(keys));
  }

  incrBy(key: string, value: number): Promise<this> {
    return this.command('incrBy', [key, value], () =>
      this.store.incrBy(key, value)
    );
  }

  expire(key: string, seconds: number): Promise<this> {
    return this.command('expire', [key, seconds], () => {
      this.store.expire(key, seconds);
      return 'OK';
    });
  }

  hSet(key: string, fieldValues: { [field: string]: string }): Promise<this> {
    return this.command('hSet', [key, fieldValues], () =>
      this.store.hSet(key, fieldValues)
    );
  }

  hSetNX(key: string, field: string, value: string): Promise<this> {
    return this.command('hSetNX', [key, field, value], () =>
      this.store.hSetNX(key, field, value)
    );
  }

  hDel(key: string, fields: string[]): Promise<this> {
    return this.command('hDel', [key, fields], () =>
      this.store.hDel(key, fields)
    );
  }

  zAdd(key: string, ...members: ZMember[]): Promise<this> {
    return this.command('zAdd', [key, ...members], () =>
      this.store.zAdd(key, members)
    );
  }

  zRem(key: string, members: string[]): Promise<this> {
    return this.command('zRem', [key, members], () =>
      this.store.zRem(key, members)
    );
  }
}

// ---------------------------------------------------------------------------
// Interleaving scheduler
// ---------------------------------------------------------------------------

/**
 * How `runInterleaved` picks the next task when several are waiting:
 * - `{ seed }`: seeded pseudo-random choice (deterministic per seed)
 * - `{ order }`: `order[step]` is the task index to release at that step;
 *   when that task is not waiting, or the order is exhausted, the lowest
 *   waiting index runs
 */
export type Schedule = { seed: number } | { order: readonly number[] };

export type InterleaveStep = { task: number; method: RedisMethod };

export type InterleaveResult<T> = {
  results: PromiseSettledResult<T>[];
  /** The command each released task ran, in execution order. */
  trace: InterleaveStep[];
};

export type InterleaveOptions = {
  /** Aborts with an error after this many commands (guards retry loops). */
  maxSteps?: number;
  /**
   * Aborts with an error when no task pauses or finishes for this many
   * real milliseconds, which means a task awaits something other than a
   * Redis command (default 30 000).
   */
  idleTimeoutMs?: number;
};

const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

/**
 * Runs `tasks` concurrently against `redis`. Each task receives its own
 * client view that pauses before every command, including transaction
 * commands. Once every task is paused or finished, the schedule releases
 * exactly one paused task, which runs its command and continues to its
 * next command. Each command therefore runs atomically, and the interleaving
 * between commands is fully determined by the schedule.
 *
 * Tasks must only await Redis commands or promises that settle on their own
 * (for example a fake Reddit call). Each task may have one Redis command
 * pending at a time: a task that starts a second command while one waits
 * (for example through `Promise.all`) fails the run with an error, and a task
 * blocked on anything else fails it after `idleTimeoutMs`.
 */
export async function runInterleaved<T>(
  redis: FakeRedis,
  tasks: ReadonlyArray<(client: FakeRedis) => Promise<T>>,
  schedule: Schedule,
  options: InterleaveOptions = {}
): Promise<InterleaveResult<T>> {
  const maxSteps = options.maxSteps ?? 10_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const waiting = new Map<
    number,
    { method: RedisMethod; release: () => void }
  >();
  const trace: InterleaveStep[] = [];
  let running = tasks.length;
  let wake: (() => void) | undefined;
  let misuse: Error | undefined;

  const notify = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };

  const settledOrPaused = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (running === 0 || misuse) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        wake = undefined;
        reject(
          new Error(
            `runInterleaved: no task paused or finished for ${idleTimeoutMs} ms; ` +
              'a task is awaiting something other than a Redis command'
          )
        );
      }, idleTimeoutMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const gateFor =
    (task: number): Gate =>
    (method) =>
      new Promise<void>((release) => {
        const pending = waiting.get(task);
        if (pending) {
          // A second concurrent command from one task would overwrite the
          // first one's release and leave the task waiting forever.
          misuse ??= new Error(
            `runInterleaved: task ${task} started ${method} while its ` +
              `${pending.method} was still pending; run Redis commands sequentially`
          );
          notify();
          return;
        }
        waiting.set(task, { method, release });
        running--;
        notify();
      });

  const promises = tasks.map((task, index) =>
    Promise.resolve()
      .then(() => task(redis.withGate(gateFor(index))))
      .finally(() => {
        running--;
        notify();
      })
  );
  const settled = Promise.allSettled(promises);

  let prng = 'seed' in schedule ? seedPrng(schedule.seed) : 0;
  for (let step = 0; ; step++) {
    while (running > 0 && !misuse) await settledOrPaused();
    if (misuse) throw misuse;
    if (waiting.size === 0) break;
    if (step >= maxSteps) {
      throw new Error(`runInterleaved: exceeded ${maxSteps} steps`);
    }
    const ids = [...waiting.keys()].sort((a, b) => a - b);
    let pick = ids[0] ?? 0;
    if ('seed' in schedule) {
      const next = nextInt(prng, ids.length);
      prng = next.state;
      pick = ids[next.value] ?? pick;
    } else {
      const wanted = schedule.order[step];
      if (wanted !== undefined && waiting.has(wanted)) pick = wanted;
    }
    const chosen = waiting.get(pick);
    if (!chosen)
      throw new Error('runInterleaved: scheduler state is inconsistent');
    waiting.delete(pick);
    running++;
    trace.push({ task: pick, method: chosen.method });
    chosen.release();
  }

  return { results: await settled, trace };
}
