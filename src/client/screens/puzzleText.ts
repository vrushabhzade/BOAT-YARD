import { PASSENGER_KINDS } from '../../shared/sim/constants';
import type {
  BonusType,
  Level,
  PassengerKind,
  PuzzleConfig,
  Twist,
} from '../../shared/sim/types';

// Player-facing text for the Daily_Twist, the Bonus goal and Passenger
// Traits, shared by the Start and Build screens (Req 6.7, 7.6, 7.7). Every
// description is a single sentence.

export const TWIST_NAMES: Readonly<Record<Twist, string>> = Object.freeze({
  wind: 'Wind',
  rapids: 'Rapids',
  logs: 'Logs',
  low_budget: 'Low budget',
});

/** One-line explanation of each Daily_Twist (Req 7.6). */
export const TWIST_EXPLANATIONS: Readonly<Record<Twist, string>> =
  Object.freeze({
    wind: 'Gusts push sails forward — and tip tall rafts.',
    rapids: 'Fast, choppy water in the middle stretch.',
    logs: 'Floating logs bump and slow your raft.',
    low_budget: 'Tighter budget today — build lean.',
  });

export const BONUS_NAMES: Readonly<Record<BonusType, string>> = Object.freeze({
  cake_dry: 'Keep the cake dry',
  full_house: 'Full house',
  speedy: 'Speedy',
});

/** The Level fields a Bonus goal line may depend on. */
export type BonusLevel = Pick<Level, 'speedyTicks'>;

/**
 * Whole seconds a `speedy` raft may take. Rounded down, so a raft that
 * arrives within the stated time always earns the Bonus (the Simulation
 * checks endTick <= speedyTicks).
 */
export function speedySeconds(speedyTicks: number): number {
  return Math.max(1, Math.floor(speedyTicks / 60));
}

/** One-line Bonus goal for the Build screen (Req 7.7). */
export const BONUS_GOALS: Readonly<
  Record<BonusType, (level: BonusLevel) => string>
> = Object.freeze({
  cake_dry: () => 'Bonus: deliver the cake without getting it wet.',
  full_house: () => 'Bonus: bring every passenger across.',
  speedy: (level: BonusLevel) =>
    level.speedyTicks === undefined
      ? 'Bonus: arrive as quickly as you can.'
      : `Bonus: arrive within ${speedySeconds(level.speedyTicks)} s.`,
});

/** The Bonus goal line for a Puzzle_Config on its Level. */
export function bonusGoal(
  config: Pick<PuzzleConfig, 'bonus'>,
  level: BonusLevel
): string {
  return BONUS_GOALS[config.bonus](level);
}

export type TraitText = {
  /** Emoji shown next to the Passenger; decorative (aria-hidden). */
  icon: string;
  /** Short Trait name. */
  label: string;
  /** One-line description shown on the Build screen. */
  description: string;
};

/** Trait icon, name and description per Passenger kind (Req 6.7). */
export const TRAITS: Readonly<Record<PassengerKind, Readonly<TraitText>>> =
  Object.freeze({
    bunny: Object.freeze({
      icon: '🙂',
      label: 'Steady',
      description: 'Steady passenger.',
    }),
    frog: Object.freeze({
      icon: '🙂',
      label: 'Steady',
      description: 'Steady passenger.',
    }),
    duck: Object.freeze({
      icon: '👣',
      label: 'Wanders',
      description: 'Wanders — waddles to a free plank beside it.',
    }),
    cat: Object.freeze({
      icon: '💦',
      label: 'Spray-shy',
      description: 'Spray-shy — leaps off if edge spray soaks it.',
    }),
    elephant: Object.freeze({
      icon: '🏋️',
      label: 'Heavy',
      description: 'Heavy — weighs as much as four bunnies.',
    }),
  });

/** Distinct Passenger kinds in a roster, in the shared kind order. */
export function rosterKinds(level: Pick<Level, 'roster'>): PassengerKind[] {
  const present = new Set(level.roster.map((entry) => entry.kind));
  return PASSENGER_KINDS.filter((kind) => present.has(kind));
}
