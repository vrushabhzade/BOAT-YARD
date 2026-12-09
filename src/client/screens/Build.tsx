import { useEffect, useMemo, useRef, useState } from 'react';
import { removeAt } from '../../shared/rules/placement';
import {
  GRID_COLS,
  GRID_ROWS,
  PART_STATS,
  PART_TYPES,
  PASSENGER_STATS,
} from '../../shared/sim/constants';
import { resolveWorld } from '../../shared/sim/world';
import type {
  Cell,
  Level,
  PartType,
  PassengerKind,
  PuzzleConfig,
  RaftDesign,
} from '../../shared/sim/types';
import {
  cellToPx,
  computeLayout,
  currentDpr,
  observeSize,
  type Layout,
} from '../canvas/layout';
import { createRenderer, type Renderer, type Scene } from '../canvas/renderer';
import { MAX_BOAT_NAME_LENGTH } from '../../shared/api';
import { FIRST_VISIT_HINTS, type HintStore } from '../hints';
import { checkNameField, DEFAULT_NAME_NOTE, withName } from '../names';
import {
  budgetView,
  cellLabel,
  dockedPassengers,
  emptyDesign,
  KIND_ICONS,
  KIND_NAMES,
  launchStatus,
  nextSelection,
  PART_NAMES,
  passengerName,
  tapCell,
  type Selection,
} from './buildModel';
import {
  bonusGoal,
  rosterKinds,
  TRAITS,
  TWIST_EXPLANATIONS,
  TWIST_NAMES,
} from './puzzleText';
import { HintBanner } from './HintBanner';
import { ACTIVE, BUTTON, IDLE } from './ui';

// Build screen (Req 1, 2.6, 3, 6.7, 7.6, 7.7): the twist and Bonus goal
// lines, the canvas side view with a DOM Grid of 44 px+ buttons on top, the
// Part palette, the start dock with one Trait line per Passenger kind, the
// cost bar, Hints, the Boat_Name field (Req 16.1, 16.5), Clear and Launch.
// The design is controlled by the parent, which persists it per Daily_Post
// (Req 19.7); the accepted Boat_Name is kept on the design as `name`.

export type BuildProps = {
  config: PuzzleConfig;
  level: Level;
  design: RaftDesign;
  onDesignChange: (design: RaftDesign) => void;
  onLaunch: (design: RaftDesign) => void;
  hints: HintStore;
  reducedMotion: boolean;
  /**
   * Called when the name field loses focus holding an accepted, non-empty
   * name, so App can rename an already saved Best_Result (POST /api/name).
   */
  onNameCommit?: (name: string) => void;
  /** Result of the last rename, shown under the name field, or null. */
  nameNotice?: string | null;
};

const PART_ICONS: Readonly<Record<PartType, string>> = Object.freeze({
  plank: '🪵',
  barrel: '🛢️',
  sail: '⛵',
});

/** Grid cells from the top row down, left to right, matching the screen. */
const CELLS: readonly Cell[] = Object.freeze(
  Array.from({ length: GRID_ROWS * GRID_COLS }, (_, i) => ({
    col: i % GRID_COLS,
    row: GRID_ROWS - 1 - Math.floor(i / GRID_COLS),
  }))
);

function sameLayout(a: Layout | null, b: Layout): boolean {
  return (
    a !== null &&
    a.width === b.width &&
    a.height === b.height &&
    a.dpr === b.dpr
  );
}

/** Element id of a kind's Trait line, used as the dock buttons' description. */
function traitId(kind: PassengerKind): string {
  return `trait-${kind}`;
}

/** Kind icon plus the Trait icon for kinds that have a Trait (Req 6.7). */
function passengerIcons(kind: PassengerKind): string {
  const trait = PASSENGER_STATS[kind].trait;
  return trait === null
    ? KIND_ICONS[kind]
    : `${KIND_ICONS[kind]}${TRAITS[kind].icon}`;
}

function isSelected(selection: Selection | null, other: Selection): boolean {
  if (selection === null || selection.kind !== other.kind) return false;
  if (selection.kind === 'part' && other.kind === 'part') {
    return selection.type === other.type;
  }
  if (selection.kind === 'passenger' && other.kind === 'passenger') {
    return selection.id === other.id;
  }
  return true;
}

export function Build({
  config,
  level,
  design,
  onDesignChange,
  onLaunch,
  hints,
  reducedMotion,
  onNameCommit,
  nameNotice = null,
}: BuildProps) {
  const world = useMemo(() => resolveWorld(level, config), [level, config]);
  // The field text is local; the design only ever holds an accepted name.
  const [nameText, setNameText] = useState(() => design.name ?? '');
  const nameField = checkNameField(nameText);
  const [selection, setSelection] = useState<Selection | null>({
    kind: 'part',
    type: 'plank',
  });
  const [lastPart, setLastPart] = useState<PartType>('plank');
  const [actionHint, setActionHint] = useState<string | null>(null);
  const firstVisit = FIRST_VISIT_HINTS.build;
  const [showFirstVisit, setShowFirstVisit] = useState(
    () => !hints.isSeen(firstVisit.id)
  );
  const [confirmingClear, setConfirmingClear] = useState(false);

  const launch = useMemo(
    () => launchStatus(design, config, level),
    [design, config, level]
  );
  const budget = budgetView(design, config);
  const docked = dockedPassengers(design, level);
  const highlights = useMemo(() => (launch.ok ? [] : launch.cells), [launch]);
  const isEmpty =
    design.parts.length === 0 &&
    design.passengers.length === 0 &&
    design.cake === undefined;

  // ---------------------------------------------------------------- canvas
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) rendererRef.current = createRenderer(canvas);
    return () => {
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    return observeSize(wrap, ({ width }) => {
      const next = computeLayout(width, undefined, currentDpr());
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    });
  }, []);

  useEffect(() => {
    if (layout) rendererRef.current?.resize(layout);
  }, [layout]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !layout) return;
    const scene: Scene = {
      world,
      design,
      reducedMotion,
      highlights,
      showGrid: true,
    };
    if (reducedMotion || typeof requestAnimationFrame !== 'function') {
      renderer.drawBuild(scene);
      return;
    }
    let handle = 0;
    const paint = (timeMs: number) => {
      renderer.drawBuild({ ...scene, timeMs });
      handle = requestAnimationFrame(paint);
    };
    handle = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(handle);
  }, [world, design, reducedMotion, highlights, layout]);

  // ---------------------------------------------------------------- actions
  function change(next: RaftDesign) {
    setConfirmingClear(false);
    onDesignChange(next);
  }

  function onCell(cell: Cell) {
    const result = tapCell(design, cell, selection, config, level);
    setActionHint(result.hint);
    if (result.design !== design) {
      change(result.design);
      setSelection(nextSelection(selection, result.design, level, lastPart));
    }
  }

  function selectPart(type: PartType) {
    setSelection({ kind: 'part', type });
    setLastPart(type);
    setActionHint(null);
  }

  function selectDock(next: Selection) {
    setSelection(next);
    setActionHint(null);
  }

  function returnToDock(cell: Cell) {
    change(removeAt(design, cell));
    setActionHint(null);
  }

  function dismissHint() {
    if (actionHint !== null) {
      setActionHint(null);
      return;
    }
    hints.dismiss(firstVisit.id);
    setShowFirstVisit(false);
  }

  function editName(text: string) {
    setNameText(text);
    const field = checkNameField(text);
    // A rejected name leaves the design as it is (Req 16.5).
    if (field.kind === 'rejected') return;
    const next = withName(design, field.kind === 'ok' ? field.name : undefined);
    if (next !== design) onDesignChange(next);
  }

  function commitName() {
    if (nameField.kind === 'ok') onNameCommit?.(nameField.name);
  }

  function clearAll() {
    // Clearing removes Parts and Passengers; the boat keeps its name.
    change(withName(emptyDesign(), design.name));
    setActionHint(null);
    setSelection({ kind: 'part', type: lastPart });
  }

  const hintText = actionHint ?? (showFirstVisit ? firstVisit.text : null);
  const stats = PART_STATS[lastPart];
  const budgetPercent =
    budget.budget > 0
      ? Math.min(100, Math.round((budget.cost * 100) / budget.budget))
      : 100;

  return (
    <main className="mx-auto flex w-full max-w-[640px] flex-col gap-3 pb-4 text-base text-[#2b2118]">
      <header className="px-3 pt-3">
        <h1 className="text-xl font-bold">
          Level {level.id}: {level.title}
        </h1>
        <p className="text-sm">
          <strong>Twist: {TWIST_NAMES[config.twist]}.</strong>{' '}
          {TWIST_EXPLANATIONS[config.twist]}
        </p>
        <p className="text-sm">{bonusGoal(config, level)}</p>
      </header>

      <section aria-label="Budget" className="px-3">
        <p
          className="flex flex-wrap justify-between gap-x-3"
          aria-live="polite"
        >
          <span>
            Cost <strong>{budget.cost}</strong>
          </span>
          <span>
            Budget left <strong>{budget.remaining}</strong> of {budget.budget}
          </span>
        </p>
        <div
          className="mt-1 h-3 w-full overflow-hidden rounded-full bg-[#d8f1ff]"
          role="meter"
          aria-label="Budget used"
          aria-valuemin={0}
          aria-valuemax={budget.budget}
          aria-valuenow={budget.cost}
        >
          <div
            className="h-full rounded-full bg-[#1d5f99]"
            style={{ width: `${budgetPercent}%` }}
          />
        </div>
      </section>

      <div ref={wrapRef} className="relative w-full">
        <canvas ref={canvasRef} className="block" aria-hidden="true" />
        {layout && (
          <div
            className="absolute inset-0"
            role="group"
            aria-label="Build grid, 8 columns by 4 rows. Row 1 is the waterline."
          >
            {CELLS.map((cell) => {
              const rect = cellToPx(layout, cell);
              return (
                <button
                  key={`${cell.col},${cell.row}`}
                  type="button"
                  aria-label={cellLabel(design, cell, level)}
                  className="absolute rounded-sm bg-transparent focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-[#1d5f99]"
                  style={{
                    left: rect.x,
                    top: rect.y,
                    width: rect.size,
                    height: rect.size,
                  }}
                  onClick={() => onCell(cell)}
                />
              );
            })}
          </div>
        )}
      </div>

      {hintText !== null && (
        <div className="px-3">
          <HintBanner text={hintText} onDismiss={dismissHint} live />
        </div>
      )}

      <section aria-labelledby="parts-heading" className="px-3">
        <h2 id="parts-heading" className="text-sm font-bold uppercase">
          Parts
        </h2>
        <div className="mt-1 grid grid-cols-3 gap-2">
          {PART_TYPES.map((type) => {
            const active = isSelected(selection, { kind: 'part', type });
            return (
              <button
                key={type}
                type="button"
                aria-pressed={active}
                className={`${BUTTON} ${active ? ACTIVE : IDLE} flex flex-col items-center py-1`}
                onClick={() => selectPart(type)}
              >
                <span aria-hidden="true">{PART_ICONS[type]}</span>
                <span>{PART_NAMES[type]}</span>
                <span className="text-sm font-normal">
                  Cost {PART_STATS[type].cost}
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-sm" aria-live="polite">
          {PART_NAMES[lastPart]}: cost {stats.cost} · weight {stats.weight} ·
          buoyancy {stats.buoyancy}
        </p>
      </section>

      <section aria-labelledby="dock-heading" className="px-3">
        <h2 id="dock-heading" className="text-sm font-bold uppercase">
          Start dock
        </h2>
        <div className="mt-1 flex flex-wrap gap-2">
          {level.roster.map((entry) => {
            const name = passengerName(entry.id, level);
            const placed = design.passengers.find((p) => p.id === entry.id);
            if (placed) {
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`${BUTTON} ${IDLE} opacity-80`}
                  aria-label={`${name}, aboard. Return to the dock`}
                  aria-describedby={traitId(entry.kind)}
                  onClick={() => returnToDock(placed)}
                >
                  <span aria-hidden="true">{passengerIcons(entry.kind)} </span>
                  {name} <span className="text-sm font-normal">aboard</span>
                </button>
              );
            }
            const active = isSelected(selection, {
              kind: 'passenger',
              id: entry.id,
            });
            return (
              <button
                key={entry.id}
                type="button"
                aria-pressed={active}
                aria-describedby={traitId(entry.kind)}
                className={`${BUTTON} ${active ? ACTIVE : IDLE}`}
                onClick={() => selectDock({ kind: 'passenger', id: entry.id })}
              >
                <span aria-hidden="true">{passengerIcons(entry.kind)} </span>
                {name}
              </button>
            );
          })}
          {config.bonus === 'cake_dry' &&
            (design.cake !== undefined ? (
              <button
                type="button"
                className={`${BUTTON} ${IDLE} opacity-80`}
                aria-label="Cake, aboard. Return to the dock"
                onClick={() => {
                  if (design.cake !== undefined) returnToDock(design.cake);
                }}
              >
                <span aria-hidden="true">🎂 </span>
                Cake <span className="text-sm font-normal">aboard</span>
              </button>
            ) : (
              <button
                type="button"
                aria-pressed={isSelected(selection, { kind: 'cake' })}
                className={`${BUTTON} ${isSelected(selection, { kind: 'cake' }) ? ACTIVE : IDLE}`}
                onClick={() => selectDock({ kind: 'cake' })}
              >
                <span aria-hidden="true">🎂 </span>
                Cake
              </button>
            ))}
        </div>
        {docked.length === 0 && (
          <p className="mt-1 text-sm">Everyone is aboard.</p>
        )}
        <ul aria-label="Passenger traits" className="mt-2 flex flex-col gap-1">
          {rosterKinds(level).map((kind) => (
            <li key={kind} id={traitId(kind)} className="text-sm">
              <span aria-hidden="true">
                {KIND_ICONS[kind]}
                {TRAITS[kind].icon}{' '}
              </span>
              <strong>{KIND_NAMES[kind]}:</strong> {TRAITS[kind].description}
            </li>
          ))}
        </ul>
      </section>

      <section className="px-3">
        <label htmlFor="boat-name" className="text-sm font-bold uppercase">
          Boat name
        </label>
        <input
          id="boat-name"
          type="text"
          value={nameText}
          maxLength={MAX_BOAT_NAME_LENGTH}
          autoComplete="off"
          spellCheck={false}
          placeholder="Name your raft"
          aria-invalid={nameField.kind === 'rejected'}
          aria-describedby="boat-name-note"
          className={`mt-1 block min-h-11 w-full rounded-lg border-2 bg-[#fffaf0] px-3 text-base text-[#2b2118] placeholder:text-[#6b5a4a] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#1d5f99] ${
            nameField.kind === 'rejected' ? 'border-[#ef476f]' : 'border-[#a86b32]'
          }`}
          onChange={(event) => editName(event.target.value)}
          onBlur={commitName}
        />
        <p id="boat-name-note" className="mt-1 text-sm" aria-live="polite">
          {nameField.kind === 'rejected'
            ? nameField.message
            : nameField.kind === 'empty'
              ? DEFAULT_NAME_NOTE
              : (nameNotice ?? '')}
        </p>
      </section>

      <section aria-label="Actions" className="px-3">
        {confirmingClear ? (
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Confirm clear"
          >
            <p className="flex-1">Clear the whole raft?</p>
            <button
              type="button"
              className={`${BUTTON} ${IDLE}`}
              onClick={() => setConfirmingClear(false)}
            >
              Keep it
            </button>
            <button
              type="button"
              className={`${BUTTON} border-[#b3261e] bg-[#b3261e] text-[#fffaf0]`}
              onClick={clearAll}
            >
              Yes, clear
            </button>
          </div>
        ) : (
          <div className="flex gap-2">
            <button
              type="button"
              className={`${BUTTON} ${IDLE}`}
              disabled={isEmpty}
              onClick={() => setConfirmingClear(true)}
            >
              Clear
            </button>
            <button
              type="button"
              className={`${BUTTON} flex-1 border-[#1d5f99] bg-[#1d5f99] text-lg text-[#fffaf0] disabled:border-[#a7b4c2] disabled:bg-[#a7b4c2] disabled:text-[#2b2118]`}
              disabled={!launch.ok}
              aria-describedby={launch.ok ? undefined : 'launch-reason'}
              onClick={() => {
                if (launch.ok) onLaunch(design);
              }}
            >
              Launch!
            </button>
          </div>
        )}
        {!launch.ok && (
          <p id="launch-reason" className="mt-2 text-sm">
            {launch.reason}
          </p>
        )}
      </section>
    </main>
  );
}
