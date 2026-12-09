import { describe, expect, it } from 'vitest';
import {
  CAT_FELL_TIP,
  FIX_TIPS,
  failureMessage,
  fixTip,
  resultModel,
  voyageSeconds,
} from '../../../src/client/screens/resultModel';
import type {
  FailureReason,
  Level,
  RunResult,
} from '../../../src/shared/sim/types';
import { calmLevel } from '../../fixtures/calmLevel';

const success: RunResult = {
  outcome: 'success',
  endTick: 899,
  delivered: 2,
  cost: 66,
  moneySaved: 134,
  partCount: 12,
  bonusAchieved: false,
};

function failure(extra: Partial<RunResult>): RunResult {
  return {
    ...success,
    outcome: 'failure',
    delivered: 0,
    endTick: 120,
    ...extra,
  };
}

describe('failureMessage', () => {
  it('gives one plain-language line per Failure_Reason', () => {
    expect(failureMessage('sank')).toBe('The raft sank.');
    expect(failureMessage('tipped_over')).toBe('The raft tipped over.');
    expect(failureMessage('passenger_fell', 'Bunny 2')).toBe('Bunny 2 fell off.');
    expect(failureMessage('passenger_fell')).toBe('A passenger fell off.');
    expect(failureMessage('out_of_time')).toBe('The raft ran out of time.');
  });
});

describe('resultModel', () => {
  it('shows Success with delivered, money saved, cost and no reason', () => {
    const view = resultModel(success, calmLevel);
    expect(view.success).toBe(true);
    expect(view.heading).toBe('Made it across!');
    expect(view.reasonLine).toBeNull();
    expect(view.deliveredLine).toBe('Passengers delivered: 2');
    expect(view.savedLine).toBe('Money saved: 134');
    expect(view.costLine).toBe('Cost 66 · 12 parts');
    expect(view.timeLine).toBe('Voyage time 15.0 s');
    expect(view.fellFrom).toBeNull();
  });

  it('shows exactly one reason line for each Failure_Reason', () => {
    const cases: Array<[FailureReason, string]> = [
      ['sank', 'The raft sank.'],
      ['tipped_over', 'The raft tipped over.'],
      ['out_of_time', 'The raft ran out of time.'],
    ];
    for (const [reason, line] of cases) {
      const view = resultModel(failure({ reason }), calmLevel);
      expect(view.success).toBe(false);
      expect(view.heading).toBe('Voyage failed');
      expect(view.reasonLine).toBe(line);
      expect(view.deliveredLine).toBe('Passengers delivered: 0');
    }
  });

  it('names the Passenger that fell and keeps the cell it fell from', () => {
    const view = resultModel(
      failure({
        reason: 'passenger_fell',
        fellPassengerId: 'b2',
        fellFrom: { col: 4, row: 2 },
      }),
      calmLevel
    );
    expect(view.reasonLine).toBe('Bunny 2 fell off.');
    expect(view.fellFrom).toStrictEqual({ col: 4, row: 2 });
  });

  it('describes the fallen-from cell with 1-based row and column', () => {
    const view = resultModel(
      failure({
        reason: 'passenger_fell',
        fellPassengerId: 'b2',
        fellFrom: { col: 4, row: 2 },
      }),
      calmLevel
    );
    expect(view.fellFromLine).toBe('Bunny 2 fell from row 3, column 5.');
    expect(resultModel(failure({ reason: 'sank' }), calmLevel).fellFromLine).toBeNull();
  });

  it('gives no tip on Success and exactly one tip on each Failure', () => {
    expect(resultModel(success, calmLevel).tip).toBeNull();
    for (const reason of Object.keys(FIX_TIPS)) {
      if (!isFailureReason(reason)) throw new Error(reason);
      const view = resultModel(failure({ reason }), calmLevel);
      expect(view.tip).toBe(FIX_TIPS[reason]);
    }
  });

  it('uses the singular for one part', () => {
    expect(resultModel({ ...success, partCount: 1 }, calmLevel).costLine).toBe(
      'Cost 66 · 1 part'
    );
  });
});

function isFailureReason(value: string): value is FailureReason {
  return (
    value === 'sank' ||
    value === 'tipped_over' ||
    value === 'passenger_fell' ||
    value === 'out_of_time'
  );
}

describe('fixTip', () => {
  const catLevel: Level = {
    ...calmLevel,
    roster: [
      { id: 'c1', kind: 'cat' },
      { id: 'b1', kind: 'bunny' },
      { id: 'd1', kind: 'duck' },
    ],
  };

  it('maps each Failure_Reason to its one fix tip', () => {
    expect(fixTip(failure({ reason: 'sank' }), calmLevel)).toBe(
      'Add barrels — they float best.'
    );
    expect(fixTip(failure({ reason: 'tipped_over' }), calmLevel)).toBe(
      'Balance the weight: move heavy passengers toward the middle or lower sails.'
    );
    expect(
      fixTip(
        failure({ reason: 'passenger_fell', fellPassengerId: 'b1' }),
        catLevel
      )
    ).toBe(
      'Keep passengers away from the edges, and give ducks room or box them in.'
    );
    expect(fixTip(failure({ reason: 'out_of_time' }), calmLevel)).toBe(
      'Add a sail or lighten the raft to go faster.'
    );
  });

  it('gives the spray tip when the cat is the one that fell', () => {
    expect(
      fixTip(
        failure({ reason: 'passenger_fell', fellPassengerId: 'c1' }),
        catLevel
      )
    ).toBe(CAT_FELL_TIP);
    // A cat aboard does not change the tip for other reasons.
    expect(fixTip(failure({ reason: 'sank' }), catLevel)).toBe(FIX_TIPS.sank);
  });

  it('gives no tip on Success or without a reason', () => {
    expect(fixTip(success, calmLevel)).toBeNull();
    expect(fixTip(failure({}), calmLevel)).toBeNull();
  });
});

describe('voyageSeconds', () => {
  it('counts Ticks 0..endTick at 60 per second', () => {
    expect(voyageSeconds(59)).toBe('1.0 s');
    expect(voyageSeconds(0)).toBe('0.0 s');
    expect(voyageSeconds(929)).toBe('15.5 s');
  });
});
