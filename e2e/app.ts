import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { BrowserContext, Route } from '@playwright/test';
import type {
  AwardHolder,
  BestResult,
  CommentPreviewResponse,
  ErrorResponse,
  GhostsResponse,
  InitResponse,
  LeaderboardResponse,
  ModQueueResponse,
  SubmitResponse,
} from '../src/shared/api';
import type { RaftDesign, RunSummary } from '../src/shared/sim/types';

// Serves the built client (dist/client) on a fake origin and answers /api/*
// with fixed Level 1 data, so every screen can be reached in a plain browser.
// The mock data uses long names and full lists, the widest content the
// screens can show.

export const ORIGIN = 'https://boat-yard.test';

const CLIENT_DIR = resolve(import.meta.dirname, '..', 'dist', 'client');

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const POST_ID = 't3_e2epost';
const BUDGET = 60;

/** Boat_Names at the 24-character limit. */
const LONG_NAMES: readonly string[] = [
  'Wobbly Barrel Boat No 99',
  'The Unsinkable Bunny Tub',
  'Soggy Plank Express 2026',
];

/** A Reddit username at the 20-character limit. */
const LONG_USERNAME = 'very_long_username20';

function entryId(n: number): string {
  return `e_${n.toString(16).padStart(24, '0')}`;
}

function nameAt(i: number): string {
  return LONG_NAMES[i % LONG_NAMES.length] ?? 'Raft';
}

/** Level 1 Reference_Solution (barrels under planks, bunnies on the ends). */
const REFERENCE_DESIGN: RaftDesign = {
  v: 1,
  parts: [
    { type: 'barrel', col: 2, row: 0 },
    { type: 'barrel', col: 3, row: 0 },
    { type: 'barrel', col: 4, row: 0 },
    { type: 'plank', col: 2, row: 1 },
    { type: 'plank', col: 3, row: 1 },
    { type: 'plank', col: 4, row: 1 },
  ],
  passengers: [
    { id: 'bunny-1', col: 2, row: 2 },
    { id: 'bunny-2', col: 4, row: 2 },
  ],
};

const SUCCESS_SUMMARY: RunSummary = {
  outcome: 'success',
  endTick: 1234,
  delivered: 2,
  cost: 33,
  moneySaved: BUDGET - 33,
  partCount: 6,
  bonusAchieved: true,
};

const BEST: BestResult = {
  design: REFERENCE_DESIGN,
  summary: SUCCESS_SUMMARY,
  name: nameAt(0),
  submittedAt: 1_767_571_200_000,
  onDay: true,
};

const AWARDS: AwardHolder[] = [
  { kind: 'cheapest', label: LONG_USERNAME, boatName: nameAt(0), value: 33, isYou: false, entryId: entryId(1) },
  { kind: 'fastest', label: 'Rafter #4F2K', boatName: nameAt(1), value: 1234, isYou: false, entryId: entryId(2) },
  { kind: 'fewest', label: 'Rafter #9ZQX', boatName: nameAt(2), value: 6, isYou: true },
];

const INIT: InitResponse = {
  postId: POST_ID,
  config: {
    v: 1,
    puzzleDay: '2026-01-05',
    levelId: 1,
    levelHash: 'e2e',
    twist: 'rapids',
    bonus: 'full_house',
    budget: BUDGET,
  },
  isToday: true,
  best: BEST,
  streak: { current: 128, longest: 365 },
  awards: AWARDS,
  showUsername: false,
  // Moderator with a Success, so Moderator review and Ghost boats show.
  isModerator: true,
  hasSuccess: true,
  loggedIn: true,
};

const LEADERBOARD: LeaderboardResponse = {
  puzzleDay: INIT.config.puzzleDay,
  entries: Array.from({ length: 10 }, (_, i) => ({
    rank: i + 1,
    label: i % 2 === 0 ? LONG_USERNAME : `Rafter #${(1000 + i).toString(36).toUpperCase()}`,
    boatName: nameAt(i),
    delivered: 2,
    moneySaved: 27 - i,
    isYou: i === 2,
    ...(i === 2 ? {} : { entryId: entryId(10 + i) }),
  })),
  you: { rank: 3, delivered: 2, moneySaved: 25 },
};

const GHOSTS: GhostsResponse = {
  ghosts: LONG_NAMES.map((boatName, i) => ({
    entryId: entryId(20 + i),
    boatName,
    delivered: 2,
    moneySaved: 27,
    label: i === 0 ? LONG_USERNAME : `Rafter #G${i}`,
    design: REFERENCE_DESIGN,
  })),
  more: true,
};

const MOD_QUEUE: ModQueueResponse = {
  items: LONG_NAMES.map((boatName, i) => ({
    postId: POST_ID,
    entryId: entryId(30 + i),
    label: `Rafter #M${i}`,
    boatName,
    reports: 12 + i,
    firstReportedAt: 1_767_571_200_000 + i,
    summary: i === 0 ? null : SUCCESS_SUMMARY,
  })),
};

const COMMENT_PREVIEW: CommentPreviewResponse = {
  text:
    `Boat Yard ${INIT.config.puzzleDay}: "${nameAt(0)}" delivered 2 passengers ` +
    'and saved 27 of the 60 budget on Level 1: Calm Creek.',
};

/** Per-page switches for responses that change during one test. */
export type MockState = {
  /** POST /api/submit answers 503 storage_unavailable when true. */
  failSubmit: boolean;
};

type Json =
  | InitResponse
  | SubmitResponse
  | LeaderboardResponse
  | GhostsResponse
  | ModQueueResponse
  | CommentPreviewResponse
  | ErrorResponse;

function json(route: Route, status: number, body: Json): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(body),
  });
}

function submitResponse(): SubmitResponse {
  return {
    summary: SUCCESS_SUMMARY,
    best: BEST,
    improved: true,
    streak: INIT.streak,
    rank: 3,
  };
}

function fulfillApi(route: Route, path: string, state: MockState): Promise<void> {
  const method = route.request().method();
  if (path === '/api/init') return json(route, 200, INIT);
  if (path === '/api/leaderboard') return json(route, 200, LEADERBOARD);
  if (path === '/api/ghosts') return json(route, 200, GHOSTS);
  if (path === '/api/mod/queue') return json(route, 200, MOD_QUEUE);
  if (path === '/api/comment/preview') return json(route, 200, COMMENT_PREVIEW);
  if (path === '/api/submit' && method === 'POST') {
    return state.failSubmit
      ? json(route, 503, { code: 'storage_unavailable' })
      : json(route, 200, submitResponse());
  }
  // The temporary /api/diag routes answer 403 to keep Diagnostics hidden.
  if (path.startsWith('/api/diag')) return json(route, 403, { code: 'not_moderator' });
  return json(route, 404, { code: 'not_found' });
}

async function fulfillFile(route: Route, path: string): Promise<void> {
  const file = resolve(CLIENT_DIR, `.${decodeURIComponent(path)}`);
  if (file !== CLIENT_DIR && !file.startsWith(CLIENT_DIR + sep)) {
    return route.fulfill({ status: 403, body: 'forbidden' });
  }
  try {
    const body = await readFile(file);
    return route.fulfill({
      status: 200,
      contentType: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
      body,
    });
  } catch {
    return route.fulfill({ status: 404, body: 'not found' });
  }
}

/**
 * Routes every request of the context: the fake origin is served from
 * dist/client and the mocks, anything else is aborted (the app makes no
 * external requests).
 */
export async function serveApp(context: BrowserContext, state: MockState): Promise<void> {
  // Inside Reddit the web view host sets `globalThis.devvit.context`, which
  // `context` from @devvit/web/client reads; the splash view needs postData.
  await context.addInitScript(
    ({ postId, levelId, puzzleDay }) => {
      Object.assign(globalThis, {
        devvit: { context: { postId, postData: { levelId, puzzleDay } } },
      });
    },
    { postId: POST_ID, levelId: INIT.config.levelId, puzzleDay: INIT.config.puzzleDay }
  );
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname.startsWith('/api/')) return fulfillApi(route, url.pathname, state);
    return fulfillFile(route, url.pathname);
  });
}
