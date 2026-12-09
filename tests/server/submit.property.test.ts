import { isDeepStrictEqual } from 'node:util';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger, ServerDeps } from '../../src/server/deps';
import { loadBest } from '../../src/server/services/best';
import { savePostConfig } from '../../src/server/services/config';
import { handleSubmit } from '../../src/server/services/submit';
import { requireLevel } from '../../src/shared/levels';
import { configFor, TWISTS } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { RaftDesign, RunSummary } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';
import { arbDesign } from '../gen/arbitraries';
import { arbRunSummary } from '../gen/arbRunSummary';

// Feature: boat-yard, Property 17: Server trusts only its own result
//
// For any valid Raft_Design and any clientSummary, the Best_Result stored by
// handleSubmit equals simulate(design, serverWorld), and a mismatch warning is
// logged exactly when the clientSummary differs from that result.
// Hooks are disabled (hooks = []) so the property covers verification only.
//
// **Validates: Requirements 9.3, 9.4**

const DAY = '2026-01-05';
const DAY_MS = Date.UTC(2026, 0, 5, 12, 0, 0);
const POST = 't3_prop17';
const USER = 't2_prop17';
const LEVEL = requireLevel(1);

type LogEntry = { level: 'info' | 'warn' | 'error'; message: string; detail: unknown };

/** One-field changes to a summary that keep it schema-valid. */
const MUTATIONS: ReadonlyArray<(s: RunSummary) => RunSummary> = [
  (s) => ({ ...s, endTick: s.endTick + 1 }),
  (s) => ({ ...s, delivered: s.delivered + 1 }),
  (s) => ({ ...s, cost: s.cost + 1 }),
  (s) => ({ ...s, moneySaved: s.moneySaved + 1 }),
  (s) => ({ ...s, partCount: s.partCount + 1 }),
  (s) => ({ ...s, bonusAchieved: !s.bonusAchieved }),
  (s) => ({ ...s, outcome: s.outcome === 'success' ? 'failure' : 'success' }),
];

/** How the test derives the clientSummary from the true Server summary. */
type ClientChoice =
  | { kind: 'exact' }
  | { kind: 'arbitrary'; summary: RunSummary }
  | { kind: 'mutated'; index: number };

const arbClientChoice: fc.Arbitrary<ClientChoice> = fc.oneof(
  fc.constant<ClientChoice>({ kind: 'exact' }),
  arbRunSummary.map((summary): ClientChoice => ({ kind: 'arbitrary', summary })),
  fc
    .integer({ min: 0, max: MUTATIONS.length - 1 })
    .map((index): ClientChoice => ({ kind: 'mutated', index }))
);

function clientSummaryFor(choice: ClientChoice, truth: RunSummary): RunSummary {
  if (choice.kind === 'exact') return { ...truth };
  if (choice.kind === 'arbitrary') return choice.summary;
  const mutate = MUTATIONS[choice.index];
  if (mutate === undefined) throw new RangeError(`No mutation ${choice.index}`);
  return mutate(truth);
}

/** Compares summaries as they travel over the wire (key order ignored). */
function sameOnWire(a: RunSummary, b: RunSummary): boolean {
  const wire = (s: RunSummary): unknown => JSON.parse(JSON.stringify(s));
  return isDeepStrictEqual(wire(a), wire(b));
}

const arbCase = fc
  .tuple(
    fc.constantFrom(...TWISTS),
    fc.constantFrom(...LEVEL.bonuses)
  )
  .chain(([twist, bonus]) => {
    const config = configFor(LEVEL, DAY, twist, bonus);
    return fc.record({
      config: fc.constant(config),
      design: arbDesign(LEVEL, config),
      first: arbClientChoice,
      second: arbClientChoice,
    });
  });

function setup() {
  const clock = createManualClock(DAY_MS);
  const redis = new FakeRedis({ now: clock.now });
  const logs: LogEntry[] = [];
  const log: Logger = {
    info: (message, detail) => logs.push({ level: 'info', message, detail }),
    warn: (message, detail) => logs.push({ level: 'warn', message, detail }),
    error: (message, detail) => logs.push({ level: 'error', message, detail }),
  };
  const deps: ServerDeps = {
    redis,
    reddit: new FakeReddit(),
    context: () => ({ postId: POST, userId: USER, subredditName: 'boat_yard_dev' }),
    now: clock.now,
    log,
    sleep: async () => {},
  };
  return { deps, redis, clock, logs };
}

function submit(deps: ServerDeps, design: RaftDesign, clientSummary: RunSummary) {
  return handleSubmit(deps, JSON.stringify({ design, clientSummary }), []);
}

function mismatches(logs: LogEntry[]): LogEntry[] {
  return logs.filter((entry) => entry.message === 'mismatch');
}

describe('Property 17: Server trusts only its own result', () => {
  it('stores only the Server simulation and logs a mismatch exactly when the client differs', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async ({ config, design, first, second }) => {
        const { deps, redis, clock, logs } = setup();
        await savePostConfig(redis, POST, config);
        const truth = summarize(simulate(design, resolveWorld(LEVEL, config)));

        // First submission: a fresh player always stores the Server result.
        const client1 = clientSummaryFor(first, truth);
        const out1 = await submit(deps, design, client1);
        expect(out1.status).toBe(200);
        if (out1.status !== 200) return;
        expect(out1.body.summary).toEqual(truth);
        expect(out1.body.improved).toBe(true);
        expect((await loadBest(redis, POST, USER))?.summary).toEqual(truth);

        const logged1 = mismatches(logs);
        if (sameOnWire(client1, truth)) {
          expect(logged1).toEqual([]);
        } else {
          expect(logged1).toEqual([
            {
              level: 'warn',
              message: 'mismatch',
              detail: { postId: POST, userId: USER, client: client1, server: truth },
            },
          ]);
        }

        // Second submission of the same design: whatever the client claims,
        // the stored summary stays the true simulation.
        clock.advance(1000);
        const client2 = clientSummaryFor(second, truth);
        const out2 = await submit(deps, design, client2);
        expect(out2.status).toBe(200);
        if (out2.status !== 200) return;
        expect(out2.body.summary).toEqual(truth);
        expect(out2.body.improved).toBe(false);
        expect(out2.body.best.summary).toEqual(truth);
        expect((await loadBest(redis, POST, USER))?.summary).toEqual(truth);

        const logged2 = mismatches(logs).slice(logged1.length);
        if (sameOnWire(client2, truth)) {
          expect(logged2).toEqual([]);
        } else {
          expect(logged2).toHaveLength(1);
          expect(logged2[0]?.detail).toEqual({
            postId: POST,
            userId: USER,
            client: client2,
            server: truth,
          });
        }
      }),
      { numRuns: 100 }
    );
  }, 120_000);
});
