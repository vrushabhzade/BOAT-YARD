import type { BestResult, StreakView } from '../../shared/api';
import type { Level, PuzzleConfig } from '../../shared/sim/types';
import { bestLine, daysText, LOGIN_HINT } from '../saving';
import {
  BONUS_NAMES,
  bonusGoal,
  TWIST_EXPLANATIONS,
  TWIST_NAMES,
} from './puzzleText';
import { AwardsCard, type AwardsCardProps } from './AwardsCard';
import type { HintStore } from '../hints';
import { FirstVisitHint } from './HintBanner';
import { SaveBanner } from './SaveBanner';
import { BUTTON, IDLE, PRIMARY, SCREEN } from './ui';

// Start screen (Req 8.6, 12.9, 19.1, 19.2): today's Level, Daily_Twist and
// Bonus with one-line explanations (Req 7.6), the player's Best_Result and
// Streak, the Display_Name_Opt_In toggle (Req 18.6-18.8, off by default),
// and Play, then the day's Award holders (Req 14.8), plus Moderator review
// for moderators (Req 18.3).

export type StartProgress = {
  loggedIn: boolean;
  best: BestResult | null;
  streak: StreakView;
  /** Save-failure banner text, or null. */
  banner: string | null;
};

/** Display_Name_Opt_In toggle state (Req 18.6-18.8). */
export type StartPrivacy = {
  showUsername: boolean;
  /** True while a change is being saved; the toggle is disabled. */
  pending: boolean;
  /** Short message after a failed change, or null. */
  notice: string | null;
  onChange: (next: boolean) => void;
};

export type StartProps = {
  config: PuzzleConfig;
  level: Level;
  progress: StartProgress;
  /** Shown to logged-in players only; omitted in screen-only tests. */
  privacy?: StartPrivacy;
  onPlay: () => void;
  /** Opens Moderator review; passed only for moderators (Req 18.3). */
  onModReview?: () => void;
  /** The day's Award holders (Req 14.8); omitted in screen-only tests. */
  awards?: AwardsCardProps;
  /** Shows the first-visit hint until dismissed (Req 22.9, 22.10). */
  hints?: HintStore;
};

export const SHOW_USERNAME_LABEL = 'Show my Reddit username on leaderboards';

function PrivacyToggle({ privacy }: { privacy: StartPrivacy }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1">
        <input
          type="checkbox"
          className="h-6 w-6 shrink-0 accent-[#1d5f99]"
          checked={privacy.showUsername}
          disabled={privacy.pending}
          aria-describedby="show-username-help"
          onChange={(event) => privacy.onChange(event.currentTarget.checked)}
        />
        <span>{SHOW_USERNAME_LABEL}</span>
      </label>
      <p id="show-username-help" className="text-sm">
        When off, others see an anonymous name like “Rafter #4F2K”.
      </p>
      {privacy.notice === null ? null : (
        <p role="status" className="text-sm font-semibold">
          {privacy.notice}
        </p>
      )}
    </div>
  );
}

export function Start({
  config,
  level,
  progress,
  privacy,
  onPlay,
  onModReview,
  awards,
  hints,
}: StartProps) {
  return (
    <main className={`${SCREEN} px-3 pt-6`}>
      <header className="flex flex-col gap-1 text-center">
        <h1 className="text-3xl font-bold">Boat Yard</h1>
        <p className="text-sm">Daily raft puzzle · {config.puzzleDay}</p>
      </header>

      {hints === undefined ? null : <FirstVisitHint screen="start" hints={hints} />}

      <SaveBanner text={progress.banner} />

      <section
        aria-label="Today's puzzle"
        className="flex flex-col gap-1 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
      >
        <h2 className="text-xl font-bold">
          Level {level.id}: {level.title}
        </h2>
        <p>
          Twist: <strong>{TWIST_NAMES[config.twist]}</strong>
          <span className="block text-sm">
            {TWIST_EXPLANATIONS[config.twist]}
          </span>
        </p>
        <p>
          Bonus: <strong>{BONUS_NAMES[config.bonus]}</strong>
          <span className="block text-sm">{bonusGoal(config, level)}</span>
        </p>
        <p>
          Budget: <strong>{config.budget}</strong> · Passengers waiting:{' '}
          <strong>{level.roster.length}</strong>
        </p>
      </section>

      <section aria-label="Your progress" className="flex flex-col gap-1 px-1">
        {progress.loggedIn ? (
          <>
            <p>
              {progress.best === null ? (
                'No best yet'
              ) : (
                <>
                  Your best: <strong>{bestLine(progress.best)}</strong>
                </>
              )}
            </p>
            <p>
              Streak: <strong>{daysText(progress.streak.current)}</strong>
              {' · '}Longest:{' '}
              <strong>{daysText(progress.streak.longest)}</strong>
            </p>
            {privacy === undefined ? null : <PrivacyToggle privacy={privacy} />}
          </>
        ) : (
          <p>{LOGIN_HINT}</p>
        )}
      </section>

      <button
        type="button"
        className={`${BUTTON} ${PRIMARY} min-h-14 w-full`}
        onClick={onPlay}
      >
        Play
      </button>

      {awards === undefined ? null : <AwardsCard {...awards} />}

      {onModReview === undefined ? null : (
        <button
          type="button"
          className={`${BUTTON} ${IDLE} w-full`}
          onClick={onModReview}
        >
          Moderator review
        </button>
      )}
    </main>
  );
}
