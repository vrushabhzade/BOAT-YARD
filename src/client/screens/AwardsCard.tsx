import { useId } from 'react';
import type { AwardHolder } from '../../shared/api';
import type { EntryReporter } from '../api';
import {
  AWARD_TITLES,
  AWARD_UNCLAIMED_TEXT,
  awardsHeading,
  awardSlots,
  awardValueText,
  UNNAMED_BOAT,
} from './communityText';
import { ReportButton } from './ReportButton';

// The day's three Award holders (Req 14.8): Cheapest, Fastest and Fewest
// parts, each with the holder's public label, Boat_Name and Award value, or
// "Not yet claimed". Shown on the Start and Result screens. Another player's
// holding gets a report control (Req 18.1) when the viewer is logged in; the
// Server sends an entryId only then, and never for the viewer's own holding.
// Long names are cut with an ellipsis; the full text stays in the DOM for
// screen readers and in `title` for pointer users.

export type AwardsCardProps = {
  holders: readonly AwardHolder[];
  puzzleDay: string;
  /** True while the post's Puzzle_Day is the current UTC day. */
  isToday: boolean;
  /** Sends reports; omitted for logged-out viewers, which hides the control. */
  report?: EntryReporter;
};

export function AwardsCard({ holders, puzzleDay, isToday, report }: AwardsCardProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
    >
      <h2 id={headingId} className="text-xl font-bold">
        <span aria-hidden="true">🏅 </span>
        {awardsHeading(isToday, puzzleDay)}
      </h2>
      <ul className="flex flex-col gap-2">
        {awardSlots(holders).map(({ kind, holder }) => {
          const title = AWARD_TITLES[kind];
          if (holder === undefined) {
            return (
              <li key={kind} data-award={kind} className="min-w-0">
                <p className="font-semibold">{title}</p>
                <p className="text-sm">{AWARD_UNCLAIMED_TEXT}</p>
              </li>
            );
          }
          const boatName = holder.boatName ?? UNNAMED_BOAT;
          const by = holder.isYou ? `${holder.label} (you)` : holder.label;
          const { entryId } = holder;
          return (
            <li
              key={kind}
              data-award={kind}
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {`${title} · ${awardValueText(kind, holder.value)}`}
                </p>
                <p className="truncate" title={boatName}>
                  {boatName}
                </p>
                <p className="truncate text-sm" title={by}>
                  by {by}
                </p>
              </div>
              {report !== undefined && entryId !== undefined && !holder.isYou ? (
                <ReportButton entryId={entryId} boatName={boatName} report={report} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
