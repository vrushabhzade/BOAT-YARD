import './index.css';

import { context, requestExpandedMode } from '@devvit/web/client';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Inline (feed) view. Kept light on purpose: no Simulation, canvas, Level
// data or zod. The game itself lives in game.html.

/** "Level 3 · 2026-01-07" from the post data, or undefined if it is not readable. */
function todayLine(): string | undefined {
  const data = context.postData;
  if (data === undefined) return undefined;
  const levelId = data['levelId'];
  const day = data['puzzleDay'];
  if (typeof levelId !== 'number' || typeof day !== 'string') return undefined;
  return `Level ${levelId} · ${day}`;
}

export function Splash() {
  const line = todayLine();
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 bg-[#fffaf0] p-4 text-center text-[#2b2118]">
      <h1 className="text-3xl font-bold">Boat Yard</h1>
      <p className="text-base">
        Build a raft, load the animals, cross the river.
      </p>
      {line === undefined ? null : (
        <p className="text-sm font-semibold">{line}</p>
      )}
      <button
        type="button"
        className="min-h-11 min-w-32 rounded-lg border-2 border-[#1d5f99] bg-[#1d5f99] px-6 text-lg font-semibold text-[#fffaf0] hover:bg-[#174d7c] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#1d5f99]"
        onClick={(event) => requestExpandedMode(event.nativeEvent, 'game')}
      >
        Play
      </button>
    </main>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Splash />
    </StrictMode>
  );
}
