import { GRID_COLS, PASSENGER_GRIP, SLIDE_TICKS } from './constants';
import type { RaftState } from './physics';
import type { Cell, Level, PlacedPassenger } from './types';

// Passenger slides and falls from sustained tilt (design step 7, the part
// that does not depend on Traits; Traits are in traits.ts and run first).
//
// Rules, applied once per Tick after the physics step:
// - A Passenger's slide timer counts consecutive Ticks with |theta| strictly
//   above its grip, and resets to 0 on any Tick at or below its grip.
// - When the timer reaches SLIDE_TICKS the Passenger tries to move one cell
//   downhill in its row and the timer resets to 0, whether or not it moved.
//   Downhill is toward lower columns when theta > 0 (nose up) and toward
//   higher columns when theta < 0.
// - Target off the Grid: the Passenger falls.
// - Target holds a Part, another Passenger or the Cake: the slide is
//   blocked and the Passenger stays put.
// - Target is empty and has a Plank directly beneath: the Passenger moves.
// - Target is empty without a Plank beneath: the Passenger falls.
// Passengers are processed in design order and each move updates the
// occupancy seen by later Passengers in the same Tick. Mirrored designs keep
// the same order and exactly negated theta, so slides stay mirror symmetric.
// The Cake never slides.

export type Fall = { id: string; from: Cell };

export type SlideResult = {
  state: RaftState;
  /** Every Passenger that left the raft this Tick, in design order. */
  falls: Fall[];
};

/** Roster id → grip in µrad. */
export function gripsFor(level: Level): Record<string, number> {
  const grips: Record<string, number> = {};
  for (const entry of level.roster) {
    grips[entry.id] = PASSENGER_GRIP[entry.kind];
  }
  return grips;
}

function key(col: number, row: number): string {
  return `${col},${row}`;
}

export function applySlides(
  state: RaftState,
  grips: Readonly<Record<string, number>>,
): SlideResult {
  const absTheta = Math.abs(state.theta);
  const dir = state.theta > 0 ? -1 : 1;

  const partAt = new Map<string, string>();
  for (const part of state.parts) {
    partAt.set(key(part.col, part.row), part.type);
  }
  const occupied = new Set<string>();
  for (const p of state.passengers) occupied.add(key(p.col, p.row));
  if (state.cake) occupied.add(key(state.cake.col, state.cake.row));

  const slideTimers: Record<string, number> = {};
  const passengers: PlacedPassenger[] = [];
  const falls: Fall[] = [];
  let changed = false;

  for (const p of state.passengers) {
    // A roster id without a grip entry cannot occur for a validated design;
    // it is treated as never slipping.
    const grip = grips[p.id] ?? Number.MAX_SAFE_INTEGER;
    const previous = state.slideTimers[p.id] ?? 0;
    let timer = absTheta > grip ? previous + 1 : 0;
    if (timer !== previous) changed = true;

    if (timer >= SLIDE_TICKS) {
      timer = 0;
      const col = p.col + dir;
      const targetKey = key(col, p.row);
      const offGrid = col < 0 || col >= GRID_COLS;
      if (!offGrid && (partAt.has(targetKey) || occupied.has(targetKey))) {
        // Blocked: stay put.
      } else if (!offGrid && partAt.get(key(col, p.row - 1)) === 'plank') {
        occupied.delete(key(p.col, p.row));
        occupied.add(targetKey);
        passengers.push({ id: p.id, col, row: p.row });
        slideTimers[p.id] = timer;
        continue;
      } else {
        occupied.delete(key(p.col, p.row));
        falls.push({ id: p.id, from: { col: p.col, row: p.row } });
        continue;
      }
    }
    passengers.push(p);
    slideTimers[p.id] = timer;
  }

  const moved =
    falls.length > 0 ||
    passengers.some((p, i) => p !== state.passengers[i]);
  if (!changed && !moved) {
    return { state, falls };
  }
  return { state: { ...state, passengers, slideTimers }, falls };
}
