import type {
  Cell,
  FailureReason,
  Level,
  RunResult,
} from '../../shared/sim/types';
import { passengerName } from './buildModel';
import { TICKS_PER_SECOND } from '../replay/player';

// Pure Result-screen content (Req 19.5, 20.3-20.5): one plain-language
// Failure_Reason line, one fix tip matched to the reason, and for
// Passenger_Fell the Passenger's name and the cell it fell from.

export type ResultView = {
  success: boolean;
  heading: string;
  /** One plain-language Failure_Reason line; null on Success. */
  reasonLine: string | null;
  /** One fix suggestion for the Failure_Reason; null on Success. */
  tip: string | null;
  deliveredLine: string;
  savedLine: string;
  costLine: string;
  timeLine: string;
  /** Cell the fallen Passenger stood in, for Passenger_Fell. */
  fellFrom: Cell | null;
  /** Text alternative for the highlighted cell, e.g. "Bunny 2 fell from row 3, column 4." */
  fellFromLine: string | null;
};

/** One fix tip per Failure_Reason (Req 20.5). */
export const FIX_TIPS: Readonly<Record<FailureReason, string>> = Object.freeze({
  sank: 'Add barrels — they float best.',
  tipped_over:
    'Balance the weight: move heavy passengers toward the middle or lower sails.',
  passenger_fell:
    'Keep passengers away from the edges, and give ducks room or box them in.',
  out_of_time: 'Add a sail or lighten the raft to go faster.',
});

/** Tip used instead of the Passenger_Fell tip when the faller is a Spray_Shy cat. */
export const CAT_FELL_TIP = 'Keep the cat away from the edges where spray hits.';

/** The single fix tip for a failed run; null on Success or without a reason. */
export function fixTip(
  result: Pick<RunResult, 'outcome' | 'reason' | 'fellPassengerId'>,
  level: Pick<Level, 'roster'>
): string | null {
  if (result.outcome !== 'failure' || result.reason === undefined) return null;
  if (result.reason === 'passenger_fell') {
    const kind = level.roster.find(
      (entry) => entry.id === result.fellPassengerId
    )?.kind;
    if (kind === 'cat') return CAT_FELL_TIP;
  }
  return FIX_TIPS[result.reason];
}

/** The single plain-language message for a Failure_Reason. */
export function failureMessage(
  reason: FailureReason,
  fellName?: string
): string {
  switch (reason) {
    case 'sank':
      return 'The raft sank.';
    case 'tipped_over':
      return 'The raft tipped over.';
    case 'passenger_fell':
      return `${fellName ?? 'A passenger'} fell off.`;
    case 'out_of_time':
      return 'The raft ran out of time.';
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Voyage time in simulated seconds with one decimal, e.g. "15.5 s". */
export function voyageSeconds(endTick: number): string {
  const tenths = Math.round(((endTick + 1) * 10) / TICKS_PER_SECOND);
  return `${(tenths / 10).toFixed(1)} s`;
}

export function resultModel(result: RunResult, level: Level): ResultView {
  const success = result.outcome === 'success';
  const fellName =
    result.fellPassengerId !== undefined
      ? passengerName(result.fellPassengerId, level)
      : undefined;
  let reasonLine: string | null = null;
  if (!success) {
    reasonLine =
      result.reason !== undefined
        ? failureMessage(result.reason, fellName)
        : 'The voyage did not finish.';
  }
  const fellFrom =
    !success &&
    result.reason === 'passenger_fell' &&
    result.fellFrom !== undefined
      ? result.fellFrom
      : null;
  return {
    success,
    heading: success ? 'Made it across!' : 'Voyage failed',
    reasonLine,
    tip: success ? null : fixTip(result, level),
    deliveredLine: `Passengers delivered: ${result.delivered}`,
    savedLine: `Money saved: ${result.moneySaved}`,
    costLine: `Cost ${result.cost} · ${plural(result.partCount, 'part', 'parts')}`,
    timeLine: `Voyage time ${voyageSeconds(result.endTick)}`,
    fellFrom,
    fellFromLine:
      fellFrom === null
        ? null
        : `${fellName ?? 'A passenger'} fell from row ${fellFrom.row + 1}, column ${fellFrom.col + 1}.`,
  };
}
