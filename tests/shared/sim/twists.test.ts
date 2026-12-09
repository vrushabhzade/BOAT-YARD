import { describe, expect, it } from 'vitest';
import { CELL, LOGS, PHYSICS } from '../../../src/shared/sim/constants';
import { initialState, stepPhysics, waveAt, type RaftState } from '../../../src/shared/sim/physics';
import { simulate } from '../../../src/shared/sim/simulate';
import {
  contactLogs,
  currentAt,
  frontOffsetOf,
  logDrift,
  logImpulse,
  spawnLogs,
  touchesLog,
  waveAmpAt,
  windAt,
} from '../../../src/shared/sim/twists';
import type {
  Level,
  PlacedPart,
  RaftDesign,
  ResolvedWorld,
  Twist,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

// Daily_Twist example tests at the gust, segment and log-contact boundaries
// (Req 7.2, 7.3, 7.4).

function world(level: Partial<Level>, twist: Twist): ResolvedWorld {
  return resolveWorld({ ...calmLevel, ...level }, { ...calmConfig, twist });
}

const HALF_LOG = LOGS.WIDTH / 2;

describe('Wind gusts (Req 7.2)', () => {
  const gusts = [
    { from: 100, to: 200, strength: 300 },
    { from: 150, to: 160, strength: -500 },
  ];
  const windy = world({ baseWind: 20, twists: { ...calmLevel.twists, wind: { gusts } } }, 'wind');

  it('a gust is active from its from Tick (inclusive) to its to Tick (exclusive)', () => {
    expect(windAt(windy, 99)).toBe(20);
    expect(windAt(windy, 100)).toBe(320);
    expect(windAt(windy, 199)).toBe(320);
    expect(windAt(windy, 200)).toBe(20);
  });

  it('overlapping gusts add their signed strengths', () => {
    expect(windAt(windy, 149)).toBe(320);
    expect(windAt(windy, 150)).toBe(-180);
    expect(windAt(windy, 159)).toBe(-180);
    expect(windAt(windy, 160)).toBe(320);
  });

  it('gusts do nothing under another twist', () => {
    const calm = world({ baseWind: 20, twists: { ...calmLevel.twists, wind: { gusts } } }, 'logs');
    expect(windAt(calm, 150)).toBe(20);
  });

  it('wind acts only through Sails', () => {
    const level: Partial<Level> = {
      tickLimit: 400,
      twists: { ...calmLevel.twists, wind: { gusts: [{ from: 0, to: 400, strength: 2000 }] } },
    };
    const still = world(level, 'logs');
    const blown = world(level, 'wind');
    // No Sails: identical Voyages with and without the gust.
    expect(simulate(calmDesign, blown, { frames: true })).toEqual(
      simulate(calmDesign, still, { frames: true }),
    );
    // One Sail on the deck: the gust pushes the raft forward.
    const sailed: RaftDesign = {
      ...calmDesign,
      parts: [...calmDesign.parts, { type: 'sail', col: 3, row: 2 }],
    };
    const lastX = (w: ResolvedWorld): number =>
      simulate(sailed, w, { frames: true }).frames?.at(-1)?.x ?? 0;
    expect(lastX(still)).toBe(0);
    expect(lastX(blown)).toBeGreaterThan(CELL);
  });
});

describe('Rapids segments (Req 7.3)', () => {
  const segments = [{ x0: 5, x1: 9, ampMul: 3, currentAdd: 400 }];
  const level: Partial<Level> = {
    current: 800,
    waves: { amp: 60_000, k: 200, w: 40 },
    twists: { ...calmLevel.twists, rapids: { segments } },
  };
  const rapids = world(level, 'rapids');

  it('a segment covers [x0, x1) cells: x0 inclusive, x1 exclusive', () => {
    const cases: Array<[number, number, number]> = [
      [5 * CELL - 1, 800, 60_000],
      [5 * CELL, 1200, 180_000],
      [9 * CELL - 1, 1200, 180_000],
      [9 * CELL, 800, 60_000],
    ];
    for (const [x, current, amp] of cases) {
      expect(currentAt(rapids, x)).toBe(current);
      expect(waveAmpAt(rapids, x)).toBe(amp);
    }
  });

  it('inside the segment the waves are those of a ampMul-times larger swell', () => {
    // Same twist (same seed), no segments, amplitude already tripled.
    const tripled = world(
      { ...level, waves: { amp: 180_000, k: 200, w: 40 }, twists: calmLevel.twists },
      'rapids',
    );
    const plain = world({ ...level, twists: calmLevel.twists }, 'rapids');
    for (const tick of [0, 37, 500]) {
      const inside = 6 * CELL + 123_456;
      expect(waveAt(rapids, inside, tick)).toBe(waveAt(tripled, inside, tick));
      expect(waveAt(rapids, 9 * CELL, tick)).toBe(waveAt(plain, 9 * CELL, tick));
    }
  });

  it('segments do nothing under another twist', () => {
    const plain = world(level, 'logs');
    expect(currentAt(plain, 6 * CELL)).toBe(800);
    expect(waveAmpAt(plain, 6 * CELL)).toBe(60_000);
  });
});

describe('Logs (Req 7.4)', () => {
  const logLevel: Partial<Level> = {
    twists: { ...calmLevel.twists, logs: { logs: [{ spawnTick: 0, x: 10 }, { spawnTick: 5, x: 11 }] } },
  };

  it('spawns each log once, on its spawn Tick, centred at x cells', () => {
    const w = world(logLevel, 'logs');
    expect(spawnLogs([], w, 0)).toEqual([{ index: 0, x: 10 * CELL, hit: false }]);
    const first = spawnLogs([], w, 0);
    expect(spawnLogs(first, w, 4)).toBe(first);
    expect(spawnLogs(first, w, 5)).toEqual([
      { index: 0, x: 10 * CELL, hit: false },
      { index: 1, x: 11 * CELL, hit: false },
    ]);
  });

  it('logs never appear under another twist', () => {
    const w = world({ ...logLevel, tickLimit: 30 }, 'wind');
    const frames = simulate(calmDesign, w, { frames: true }).frames ?? [];
    expect(frames).toHaveLength(30);
    expect(frames.every((f) => f.logs.length === 0)).toBe(true);
  });

  it('logs drift downstream at half a bare raft\'s settling speed', () => {
    const w = world({ current: 800 }, 'logs');
    expect(logDrift(w, 0)).toBe(Math.trunc((800 * LOGS.DRIFT) / PHYSICS.DRAG));
    expect(logDrift(w, 0)).toBe(4000);
    expect(logDrift(world({}, 'logs'), 0)).toBe(0);
  });

  it('the front edge touches a log within its width, edges included', () => {
    const log = 10 * CELL;
    expect(touchesLog(log - HALF_LOG - 1, log)).toBe(false);
    expect(touchesLog(log - HALF_LOG, log)).toBe(true);
    expect(touchesLog(log + HALF_LOG, log)).toBe(true);
    expect(touchesLog(log + HALF_LOG + 1, log)).toBe(false);
  });

  it('a log is hit at most once', () => {
    const logs = [{ index: 0, x: 10 * CELL, hit: false }];
    const first = contactLogs(logs, 10 * CELL);
    expect(first.hits).toBe(1);
    expect(first.logs).toEqual([{ index: 0, x: 10 * CELL, hit: true }]);
    const again = contactLogs(first.logs, 10 * CELL);
    expect(again.hits).toBe(0);
    expect(again.logs).toBe(first.logs);
  });

  it('a contact halves vx toward zero and tips the nose down', () => {
    expect(logImpulse(7001, 100, 1)).toEqual({ vx: 3500, omega: 100 - LOGS.TIP });
    expect(logImpulse(-7001, 0, 1)).toEqual({ vx: -3500, omega: -LOGS.TIP });
    expect(logImpulse(8000, 0, 0)).toEqual({ vx: 8000, omega: 0 });
  });

  it('applies the impulse on the contact Tick only, never before or twice', () => {
    // Calm water: no current, so the log stays at 10 cells. calmDesign spans
    // columns 0-5, so its front edge is 6 cells past x.
    const front = frontOffsetOf(calmDesign.parts);
    expect(front).toBe(6 * CELL);
    const withLog = world({ twists: { ...calmLevel.twists, logs: { logs: [{ spawnTick: 0, x: 10 }] } } }, 'logs');
    const noLog = world({}, 'logs');
    const start: RaftState = {
      ...initialState(calmDesign, withLog),
      // One micro-cell short of the log's rear edge, moving forward.
      x: 10 * CELL - HALF_LOG - front - 1,
      vx: 1000,
    };

    // Tick 0: the front edge is just short of the log, so no impulse.
    const s1 = stepPhysics(start, withLog);
    const free1 = stepPhysics(start, noLog);
    expect(s1.vx).toBe(free1.vx);
    expect(s1.omega).toBe(free1.omega);
    expect(s1.logs).toEqual([{ index: 0, x: 10 * CELL, hit: false }]);

    // Tick 1: the front edge is now inside the log: one impulse.
    const s2 = stepPhysics(s1, withLog);
    const free2 = stepPhysics({ ...s1, logs: [] }, noLog);
    expect(s2.vx).toBe(Math.trunc(free2.vx / 2));
    expect(s2.omega).toBe(free2.omega - LOGS.TIP);
    expect(s2.logs).toEqual([{ index: 0, x: 10 * CELL, hit: true }]);

    // Tick 2: still touching, but the log was already hit.
    const s3 = stepPhysics(s2, withLog);
    const free3 = stepPhysics({ ...s2, logs: [] }, noLog);
    expect(s3.vx).toBe(free3.vx);
    expect(s3.omega).toBe(free3.omega);
    expect(s3.logs).toEqual(s2.logs);
  });

  it('a log ahead slows the Voyage; frames match until the contact Tick', () => {
    const parts: PlacedPart[] = calmDesign.parts;
    const level: Partial<Level> = { current: 2000, riverLength: 14 };
    const logged = world(
      // The log floats at half the raft's settling speed, so start it close.
      { ...level, twists: { ...calmLevel.twists, logs: { logs: [{ spawnTick: 0, x: 8 }] } } },
      'logs',
    );
    const open = world(level, 'logs');
    const a = simulate(calmDesign, logged, { frames: true });
    const b = simulate(calmDesign, open, { frames: true });
    expect(a.outcome).toBe('success');
    expect(b.outcome).toBe('success');
    expect(a.endTick).toBeGreaterThan(b.endTick);

    const fa = a.frames ?? [];
    const fb = b.frames ?? [];
    // Contact on Tick i is judged with the positions at the start of the
    // Tick, which are those of frame i − 1.
    const contact = fa.findIndex((_, i) => {
      const prev = fa[i - 1];
      return prev !== undefined && touchesLog(prev.x + frontOffsetOf(parts), prev.logs[0] ?? 0);
    });
    expect(contact).toBeGreaterThan(0);
    for (let i = 0; i < contact; i++) {
      expect(fa[i]?.x).toBe(fb[i]?.x);
      expect(fa[i]?.theta).toBe(fb[i]?.theta);
    }
    // Nose-down impulse on the contact Tick.
    expect(fa[contact]?.theta ?? 0).toBeLessThan(fb[contact]?.theta ?? 0);
    // The hit log stays in the frames and keeps drifting.
    const lastLogs = fa.at(-1)?.logs ?? [];
    expect(lastLogs).toHaveLength(1);
    expect(lastLogs[0]).toBeGreaterThan(8 * CELL);
  });
});
