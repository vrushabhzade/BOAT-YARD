import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Frame,
  Level,
  RaftDesign,
  ResolvedWorld,
  RunResult,
} from '../../shared/sim/types';
import { audio as defaultAudio, type AudioEngine } from '../audio';
import {
  computeLayout,
  currentDpr,
  observeSize,
  type Layout,
} from '../canvas/layout';
import { createRenderer, type Renderer, type Scene } from '../canvas/renderer';
import {
  createCreakSoundGate,
  creakSchedule,
  scheduleTiming,
} from '../replay/creak';
import { createReplayPlayer } from '../replay/player';
import { createSoundCuePlayer, soundCues } from '../replay/sounds';
import {
  computeReactions,
  poseMapFor,
  type Reaction,
} from '../replay/reactions';
import type { HintStore } from '../hints';
import { FirstVisitHint } from './HintBanner';
import { BUTTON, IDLE, SCREEN } from './ui';

// Replay screen (Req 19.3-19.5, 20.1, 20.2): plays the locally simulated
// frames on the canvas and calls onDone when the Voyage has been shown or the
// player taps Skip. Timing comes from creakSchedule: 60 Ticks per second,
// with a slow-motion creak lead-in before a failure when the raft did not
// already creak for 0.8 s. While the creak cue is active the raft wobbles and
// shows strain lines (still lines only under reduced motion) and a creak
// sound plays at most once per CREAK_SOUND_GAP_MS. Passenger reactions
// (Req 21.2-21.5) and the splash and cheer cues (replay/sounds.ts) are
// computed once per run from the frames and the outcome.

export type ReplayProps = {
  world: ResolvedWorld;
  level: Level;
  design: RaftDesign;
  frames: readonly Frame[];
  /** Voyage outcome; decides the cheer and the creak lead-in. */
  outcome: RunResult['outcome'];
  /** Failure_Reason; a Sank or Tipped_Over ending splashes. */
  reason?: RunResult['reason'] | undefined;
  reducedMotion: boolean;
  onDone: () => void;
  /** Sound output; defaults to the app-wide WebAudio engine. */
  audio?: AudioEngine;
  /**
   * Whose raft is shown, e.g. a Ghost_Boat's Boat_Name. Omitted for the
   * player's own Launch.
   */
  subject?: string;
  /** Shows the first-visit hint until dismissed (Req 22.9, 22.10). */
  hints?: HintStore;
};

type Position = {
  index: number;
  alpha: number;
  next?: Frame | undefined;
  creak: boolean;
  elapsedMs: number;
};

function sceneFor(
  scene: Scene,
  reactions: readonly Reaction[],
  position: Position,
  frame: Frame
): Scene {
  return {
    ...scene,
    poses: poseMapFor(frame, reactions[position.index] ?? 'idle'),
    creak: position.creak,
    creakPhaseMs: position.elapsedMs,
  };
}

function sameLayout(a: Layout | null, b: Layout): boolean {
  return (
    a !== null &&
    a.width === b.width &&
    a.height === b.height &&
    a.dpr === b.dpr
  );
}

const START: Position = { index: 0, alpha: 0, creak: false, elapsedMs: 0 };

export function Replay({
  world,
  level,
  design,
  frames,
  outcome,
  reason,
  reducedMotion,
  onDone,
  audio = defaultAudio,
  subject,
  hints,
}: ReplayProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const positionRef = useRef<Position>(START);
  const skipRef = useRef<() => void>(() => {});
  const onDoneRef = useRef(onDone);
  const audioRef = useRef(audio);
  const [layout, setLayout] = useState<Layout | null>(null);

  useEffect(() => {
    onDoneRef.current = onDone;
    audioRef.current = audio;
  }, [onDone, audio]);

  const scene = useMemo<Scene>(
    () => ({ world, design, reducedMotion, showGrid: false }),
    [world, design, reducedMotion]
  );
  const sceneRef = useRef(scene);
  const reactions = useMemo(
    () => computeReactions(frames, { outcome }),
    [frames, outcome]
  );
  const reactionsRef = useRef(reactions);
  const schedule = useMemo(
    () => creakSchedule(frames, { outcome }),
    [frames, outcome]
  );
  const cues = useMemo(
    () => soundCues(frames, { outcome, reason }),
    [frames, outcome, reason]
  );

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

  // Redraws the current position after a resize or a scene change.
  useEffect(() => {
    sceneRef.current = scene;
    reactionsRef.current = reactions;
    const renderer = rendererRef.current;
    if (!renderer || !layout) return;
    renderer.resize(layout);
    const position = positionRef.current;
    const frame = frames[position.index];
    if (frame) {
      renderer.drawFrame(
        sceneFor(scene, reactions, position, frame),
        frame,
        position.alpha,
        position.next
      );
    }
  }, [layout, scene, frames, reactions]);

  useEffect(() => {
    positionRef.current = START;
    const sound = createCreakSoundGate();
    const cuePlayer = createSoundCuePlayer(cues);
    const player = createReplayPlayer({
      frames,
      timing: scheduleTiming(schedule),
      onFrame(index, alpha, next, info) {
        const position: Position = { index, alpha, next, ...info };
        positionRef.current = position;
        if (sound.update(info.creak, info.elapsedMs)) {
          audioRef.current.play('creak');
        }
        for (const cue of cuePlayer.update(index)) audioRef.current.play(cue);
        const frame = frames[index];
        const renderer = rendererRef.current;
        if (frame && renderer?.layout) {
          renderer.drawFrame(
            sceneFor(sceneRef.current, reactionsRef.current, position, frame),
            frame,
            alpha,
            next
          );
        }
      },
      onDone: () => onDoneRef.current(),
    });
    skipRef.current = () => player.skip();
    player.play();
    return () => {
      player.stop();
      skipRef.current = () => {};
    };
  }, [frames, schedule, cues]);

  return (
    <main className={`${SCREEN} pt-3`}>
      <header className="flex items-center gap-2 px-3">
        <h1 className="flex-1 text-xl font-bold">
          Level {level.id}: {level.title}
        </h1>
        <button
          type="button"
          className={`${BUTTON} ${IDLE}`}
          aria-label="Skip replay and show the result"
          onClick={() => skipRef.current()}
        >
          Skip
        </button>
      </header>
      {hints === undefined ? null : (
        <div className="px-3">
          <FirstVisitHint screen="replay" hints={hints} />
        </div>
      )}
      <p className="px-3 text-sm" role="status">
        {subject === undefined ? 'Voyage under way…' : `Watching “${subject}”…`}
      </p>
      <div ref={wrapRef} className="w-full">
        <canvas
          ref={canvasRef}
          className="block"
          role="img"
          aria-label={
            subject === undefined
              ? 'Replay of your raft crossing the river'
              : `Replay of “${subject}” crossing the river`
          }
        />
      </div>
    </main>
  );
}
