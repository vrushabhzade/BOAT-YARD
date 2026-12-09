import { useState } from 'react';
import { FIRST_VISIT_HINTS, type HintStore, type ScreenId } from '../hints';
import { BUTTON, IDLE } from './ui';

// Hint box with a labelled dismiss button (Req 22.9-22.11). The Build screen
// uses it for its first-visit and blocked-action hints with `live`, so each
// new action hint is announced. The other screens use FirstVisitHint.

export type HintBannerProps = {
  text: string;
  onDismiss: () => void;
  /** Announce changes as a live status (action hints). */
  live?: boolean;
};

export function HintBanner({ text, onDismiss, live = false }: HintBannerProps) {
  return (
    <div
      role={live ? 'status' : 'note'}
      aria-label={live ? undefined : 'Hint'}
      className="flex items-start gap-2 rounded-lg border-2 border-[#ef476f] bg-[#fff4e0] p-2 text-base text-[#2b2118]"
    >
      <p className="flex-1 self-center">{text}</p>
      <button
        type="button"
        className={`${BUTTON} ${IDLE} px-0`}
        aria-label="Dismiss hint"
        onClick={onDismiss}
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}

export type FirstVisitHintProps = {
  screen: ScreenId;
  hints: HintStore;
};

/** The screen's first-visit hint until the player dismisses it (Req 22.10). */
export function FirstVisitHint({ screen, hints }: FirstVisitHintProps) {
  const hint = FIRST_VISIT_HINTS[screen];
  const [visible, setVisible] = useState(() => !hints.isSeen(hint.id));
  if (!visible) return null;
  return (
    <HintBanner
      text={hint.text}
      onDismiss={() => {
        hints.dismiss(hint.id);
        setVisible(false);
      }}
    />
  );
}
