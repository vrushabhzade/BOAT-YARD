// Shared Simulation types (design: Data Models and Shared Simulation).
//
// Units used throughout the Simulation:
// - Positions are micro-cells: one Grid cell is CELL = 1_000_000 micro-cells.
// - Angles are micro-radians (µrad).
// - Weight, buoyancy and force are integer units from the constants table.
// - Time is counted in Ticks of 1/60 simulated second.

export type PartType = 'plank' | 'barrel' | 'sail';
export type Twist = 'wind' | 'rapids' | 'logs' | 'low_budget';
export type BonusType = 'cake_dry' | 'full_house' | 'speedy';
export type FailureReason =
  | 'sank'
  | 'tipped_over'
  | 'passenger_fell'
  | 'out_of_time';
export type PassengerKind = 'bunny' | 'frog' | 'duck' | 'cat' | 'elephant';
export type Trait = 'heavy' | 'spray_shy' | 'wandering';
export type LevelId = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A Grid cell. col 0..7 left to right, row 0 (waterline) .. 3 (top). */
export type Cell = { col: number; row: number };

export type PlacedPart = { type: PartType; col: number; row: number };

/** `id` refers to an entry in the Level roster. */
export type PlacedPassenger = { id: string; col: number; row: number };

export type RaftDesign = {
  v: 1;
  parts: PlacedPart[];
  passengers: PlacedPassenger[];
  /** Bonus cake position; placed with the Passenger placement rule. */
  cake?: Cell;
  name?: string;
};

/** The resolved puzzle for one Puzzle_Day, stored with the Daily_Post. */
export type PuzzleConfig = {
  v: 1;
  /** UTC date, YYYY-MM-DD. */
  puzzleDay: string;
  levelId: LevelId;
  levelHash: string;
  twist: Twist;
  bonus: BonusType;
  /** Effective Budget (the Level's lowBudget when twist is low_budget). */
  budget: number;
};

/** Wind gust active for ticks in [from, to). Strength is signed (+ pushes forward). */
export type WindGust = { from: number; to: number; strength: number };

/**
 * River segment from x0 to x1 (in cells) where the Rapids twist multiplies
 * wave amplitude by ampMul and adds currentAdd to the current.
 */
export type RapidsSegment = {
  x0: number;
  x1: number;
  ampMul: number;
  currentAdd: number;
};

/** A floating log that appears at spawnTick at river position x (in cells). */
export type LogSpawn = { spawnTick: number; x: number };

export type RosterEntry = { id: string; kind: PassengerKind };

export type ReferenceSolutions = { default: RaftDesign } & Partial<
  Record<Twist, RaftDesign>
>;

export type Level = {
  id: number;
  title: string;
  difficulty: number;
  /** River length in cells; the Far_Dock is at riverLength × CELL. */
  riverLength: number;
  tickLimit: number;
  /** Maximum |theta| in µrad before the raft counts as Tipped_Over. */
  tiltLimit: number;
  budget: number;
  lowBudget: number;
  /** Signed base wind strength. */
  baseWind: number;
  /** Base current force. */
  current: number;
  /**
   * Waves: amp in micro-cells, k in sine-table steps per cell of river,
   * w in sine-table steps per Tick.
   */
  waves: { amp: number; k: number; w: number };
  roster: RosterEntry[];
  /** Ticks between Wandering moves. */
  wanderInterval: number;
  twists: {
    wind: { gusts: WindGust[] };
    rapids: { segments: RapidsSegment[] };
    logs: { logs: LogSpawn[] };
  };
  bonuses: BonusType[];
  /** Tick count to beat for the `speedy` Bonus. */
  speedyTicks?: number;
  referenceSolutions: ReferenceSolutions;
};

/**
 * Everything the Simulation needs for one Voyage, produced by
 * resolveWorld(level, config). Twist lists are empty unless that twist is
 * active, and use the same units as the Level.
 */
export type ResolvedWorld = {
  level: Level;
  config: PuzzleConfig;
  /** fnv1a(levelId + ":" + twist). */
  seed: number;
  budget: number;
  /** Far_Dock position in micro-cells. */
  farDock: number;
  gusts: WindGust[];
  rapids: RapidsSegment[];
  logs: LogSpawn[];
};

/** One recorded Tick, used by the Client Replay and reactions. */
export type Frame = {
  tick: number;
  /** Rear-edge position of the raft, micro-cells. */
  x: number;
  /** Bottom of row 0 relative to the still waterline, micro-cells, + is up. */
  y: number;
  /** Tilt in µrad, + is nose up. */
  theta: number;
  /** Centre of mass, micro-cells from the Grid's left edge. */
  comX: number;
  /** Passengers still aboard and their current cells. */
  passengers: PlacedPassenger[];
  cake?: Cell;
  warn: boolean;
  /** Σ submerged depth × 1000 / (parts × CELL). */
  submersionPermille: number;
  /** Passenger id → wetness. */
  wetness: Record<string, number>;
  cakeWetness: number;
  seasick: boolean;
  /** River positions (micro-cells) of active logs. */
  logs: number[];
};

export type RunResult = {
  outcome: 'success' | 'failure';
  reason?: FailureReason;
  fellPassengerId?: string;
  fellFrom?: Cell;
  /** Arrival or failure Tick. */
  endTick: number;
  /** Loaded Passenger count on Success, 0 on Failure. The Cake never counts. */
  delivered: number;
  cost: number;
  moneySaved: number;
  partCount: number;
  bonusAchieved: boolean;
  /** Recorded only when requested (Client). */
  frames?: Frame[];
};

/** A RunResult without frames, as stored and compared by the Server. */
export type RunSummary = Omit<RunResult, 'frames'>;
