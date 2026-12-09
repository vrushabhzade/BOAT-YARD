import { useCallback, useEffect, useState } from 'react';
import { REDUCED_MOTION_KEY, storage, type GameStorage } from '../storage';

// Reduced motion is on when the OS asks for it or the player turned on the
// in-game setting (Req 22.7). The setting is persisted under
// `by:reducedMotion`; the OS preference is followed live.

const QUERY = '(prefers-reduced-motion: reduce)';

function mediaQuery(): MediaQueryList | null {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return null;
  }
  return window.matchMedia(QUERY);
}

export type ReducedMotionState = {
  /** True when either the OS or the in-game setting asks for less motion. */
  reducedMotion: boolean;
  /** The OS `prefers-reduced-motion: reduce` preference. */
  osPrefers: boolean;
  /** The in-game setting. */
  setting: boolean;
  /** Changes and persists the in-game setting. */
  setSetting: (next: boolean) => void;
};

export function useReducedMotion(
  store: GameStorage = storage
): ReducedMotionState {
  const [osPrefers, setOsPrefers] = useState(
    () => mediaQuery()?.matches ?? false
  );
  const [setting, setSettingState] = useState(
    () => store.loadFlag(REDUCED_MOTION_KEY) === true
  );

  useEffect(() => {
    const query = mediaQuery();
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) =>
      setOsPrefers(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const setSetting = useCallback(
    (next: boolean) => {
      store.saveFlag(REDUCED_MOTION_KEY, next);
      setSettingState(next);
    },
    [store]
  );

  return { reducedMotion: osPrefers || setting, osPrefers, setting, setSetting };
}
