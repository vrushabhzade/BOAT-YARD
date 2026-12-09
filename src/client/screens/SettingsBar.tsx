import { ACTIVE, BUTTON, IDLE } from './ui';

// Sound and motion settings (Req 22.6, 22.7, 22.11). The App shell renders
// this bar above every screen, so the mute control is always reachable.
// Both settings are persisted by their owners (audio.ts, useReducedMotion).

export const MUTE_LABEL = 'Mute sound';
export const REDUCE_MOTION_LABEL = 'Reduce motion';
export const OS_MOTION_LABEL = 'Motion reduced by your device';

export type SettingsBarProps = {
  muted: boolean;
  onMutedChange: (next: boolean) => void;
  /** The in-game reduced-motion setting. */
  reduceMotion: boolean;
  /** True when the OS asks for reduced motion; the setting then stays on. */
  osReducedMotion: boolean;
  onReduceMotionChange: (next: boolean) => void;
};

export function SettingsBar({
  muted,
  onMutedChange,
  reduceMotion,
  osReducedMotion,
  onReduceMotionChange,
}: SettingsBarProps) {
  const motionOn = osReducedMotion || reduceMotion;
  return (
    <div
      role="group"
      aria-label="Settings"
      className="mx-auto flex w-full max-w-[640px] justify-end gap-2 px-3 pt-2"
    >
      <button
        type="button"
        className={`${BUTTON} ${motionOn ? ACTIVE : IDLE} text-sm`}
        aria-pressed={motionOn}
        disabled={osReducedMotion}
        onClick={() => onReduceMotionChange(!reduceMotion)}
      >
        {osReducedMotion ? OS_MOTION_LABEL : REDUCE_MOTION_LABEL}
      </button>
      <button
        type="button"
        className={`${BUTTON} ${muted ? ACTIVE : IDLE} px-0`}
        aria-label={MUTE_LABEL}
        aria-pressed={muted}
        onClick={() => onMutedChange(!muted)}
      >
        <span aria-hidden="true">{muted ? '🔇' : '🔊'}</span>
      </button>
    </div>
  );
}
