# Design Document: Boat Yard

## Overview

Boat Yard is a Devvit Web app built from `reddit/devvit-template-react`. The Client is a React app with one HTML canvas that renders a 2D side view of the river. The Server is a Hono app that runs on Devvit Web with Redis, the Scheduler and the Reddit API. A shared TypeScript module holds the Simulation, the rules (validation, scoring, Streaks, Awards, Name_Filter, rotation) and the Level data. The Client runs the Simulation locally for an immediate Replay. The Server re-runs the same code on every submission and stores only its own result.

### Key decisions

| Decision | Choice | Reason |
|---|---|---|
| Arithmetic | Integer-only Simulation: positions in micro-cells, angles in micro-radians, `Math.trunc` division, a committed integer sine table | `Math.sin` and similar functions can differ between JavaScript engines (V8 on the Server, JavaScriptCore on iOS). `+ - * /` on integers below 2^53 followed by `Math.trunc` gives identical results everywhere. `Math.trunc` rounds toward zero, which keeps mirrored inputs exactly negated. |
| Seed | `fnv1a(levelId + ":" + twist)` | The seed depends only on (Level, Daily_Twist), so the Level_Checker can cover every configuration a post can ever have. A date-based seed would make the checker incomplete. |
| Post data | Small `PuzzleConfig` (day, level id, level hash, twist, bonus, budget) in `postData`. The Server also writes a copy to `post:{postId}:config` in Redis when it creates the post. | Level JSON ships in the bundle. The Redis copy is the Server's source of truth, so the Server never trusts Client config. The exact Client and Server accessor for `postData` is confirmed in Task 3. |
| Level immutability | Shipped Level files are never edited. Each post stores a `levelHash`. | Old posts must stay playable with the rules they were created with. |
| Duplicate posts | Claim `day:{YYYY-MM-DD}:post` with `watch`/`multi`/`exec` before calling `submitCustomPost`. Release the claim if the call fails. | The docs make deduplication the app's job. |
| Leaderboard ranking | One integer composite score per sorted-set member | Devvit Redis sorted sets order by a single number. |
| Award holders | One sorted set per Award, ascending by (value, time), updated in a transaction | Reassignment after a Moderator removal becomes "first non-removed member". |
| Optional features | Compile-time flags in `src/shared/features.ts` | Avoids depending on a settings API not yet verified in the docs. |
| Audio | Sounds synthesised with WebAudio (creak, splash, cheer) | No asset licensing and no network fetches. |
| Validation library | `zod` for request payloads and Level JSON | One schema each for parsing, types and the Level_Checker. |
| Tests | Vitest and fast-check, at least 100 runs per property | Matches the Vite toolchain. |
| Minimum width | 360 CSS px | Eight 44 px Grid cells need 352 px. Requirement 22.1 was raised from 320 to 360 to match. |

### Verified platform facts (developers.reddit.com/docs, December 2026)

- Cron tasks are declared in `devvit.json` under `scheduler.tasks` with an `/internal/...` endpoint and a `cron` value. Handlers return `TaskResponse`.
- `reddit.submitCustomPost({ subredditName, title, entry: 'default', postData })` creates the custom post.
- `reddit.submitComment({ id, text, runAs: 'USER' })` needs `permissions.reddit.asUser: ["SUBMIT_COMMENT"]`. During playtest it posts as the app account unless the app owner acts. Score comments must be replies to one stickied comment and must follow an explicit, separate tap.
- `Comment.distinguish(makeSticky)` stickies a comment.
- Moderator permissions are checked with `reddit.getUserById(context.userId)` and then `user.getModPermissionsForSubreddit(subredditName)`, accepting `all` or `posts`.
- Menu items accept `forUserType: "moderator"`. Triggers include `onAppInstall`.
- Redis supports strings, hashes, sorted sets, `incrBy`, `expire`, `watch`/`multi`/`exec` and `hSetNX`. Plain sets and lists are not supported, and there is no key scan. Data is stored separately per installation. Transactions are capped at 20–30 concurrent blocks with a 5 s timeout.

`reddit.getCurrentUsername()` is used by the template's init route. Task 3 confirms it against the installed `@devvit/web` types before any username code is written.

## Architecture

```mermaid
flowchart LR
  subgraph Client[Client: React web view]
    UI[Screens: Start / Build / Replay / Result]
    Canvas[Canvas renderer + reactions]
    Audio[WebAudio]
    LS[(localStorage)]
  end
  subgraph Shared[src/shared]
    Sim[Simulation]
    Rules[validate / score / streak / awards / nameFilter / rotation / select]
    Levels[7 Level JSON + zod schema]
  end
  subgraph Server[Server: Hono on Devvit Web]
    API["/api/* routes"]
    Internal["/internal/* scheduler, menu, triggers"]
    Svc[Services]
  end
  Redis[(Devvit Redis)]
  Reddit[Reddit API]
  Sched[Devvit Scheduler]

  UI --> Sim
  UI --> Rules
  UI --> Canvas
  UI -->|fetch| API
  API --> Svc
  Internal --> Svc
  Svc --> Sim
  Svc --> Rules
  Svc --> Redis
  Svc --> Reddit
  Sched -->|"cron 0 0 * * *"| Internal
  Sim --> Levels
```

### Launch sequence

```mermaid
sequenceDiagram
  participant P as Player
  participant C as Client
  participant S as Server
  participant R as Redis
  P->>C: tap Launch
  C->>C: validate(design) then simulate(design, config, {frames:true})
  C->>C: show Replay (skippable)
  C->>S: POST /api/submit {design, name, clientSummary}
  S->>S: rate limit, parse, load config from Redis
  S->>S: validate then simulate(design, config)
  S->>R: compare and update Best_Result
  alt Success during Puzzle_Day
    S->>R: leaderboard zAdd, Streak tx, Award tx
  end
  S-->>C: {serverSummary, best, improved, streak, rank}
  C->>P: Result screen
```

### Project structure

```
devvit.json
src/
  shared/
    sim/        constants.ts fixed.ts sineTable.ts prng.ts world.ts physics.ts
                traits.ts twists.ts outcome.ts simulate.ts types.ts
    rules/      validate.ts placement.ts score.ts streak.ts awards.ts
                nameFilter.ts rotation.ts select.ts publicLabel.ts dates.ts
    levels/     level-1.json … level-7.json schema.ts index.ts
    api.ts      request/response types and zod schemas
    features.ts optional feature flags
  client/
    App.tsx screens/{Start,Build,Replay,Result,Ghosts,ModReview}.tsx
    canvas/{renderer,paper,river,raft,passengers,layout}.ts
    replay/{player,reactions,creak}.ts
    audio.ts storage.ts hints.ts api.ts a11y.ts
  server/
    index.ts routes/{api,internal}.ts
    services/{posts,submit,best,streaks,leaderboard,awards,ghosts,
              names,comments,moderation,players,community,rateLimit}.ts
    redis/{keys,tx}.ts
tools/check-levels.ts
tests/ (mirrors src; fakes/fakeRedis.ts, fakes/fakeReddit.ts)
```

## Components and Interfaces

### Shared Simulation (`src/shared/sim`)

```ts
export type PartType = 'plank' | 'barrel' | 'sail';
export type Twist = 'wind' | 'rapids' | 'logs' | 'low_budget';
export type BonusType = 'cake_dry' | 'full_house' | 'speedy';
export type FailureReason = 'sank' | 'tipped_over' | 'passenger_fell' | 'out_of_time';

export function simulate(
  design: RaftDesign,
  world: ResolvedWorld,          // resolveWorld(level, puzzleConfig)
  opts?: { frames?: boolean },   // the Client records frames; the Server does not
): RunResult;

export function resolveWorld(level: Level, cfg: PuzzleConfig): ResolvedWorld;
```

**Units.** One Grid cell is `CELL = 1_000_000` micro-cells. Angles are micro-radians. Weight and buoyancy are integer units from the constants table. One Tick is 1/60 simulated second. `fixed.ts` exports `mulDiv(a, b, c) = Math.trunc((a * b) / c)` and asserts that `|a*b| < 2^53` in test builds. `sineTable.ts` holds 4096 integer samples of `sin × 1e6`. A generator script creates it once and the file is committed. The Simulation never calls `Math.sin`, `Math.random`, `Date` or any platform API. An ESLint `no-restricted-globals`/`no-restricted-properties` rule scoped to `src/shared/sim/**` enforces this.

**Constants (initial values, tuned during Task 1 and Task 2):**

| Part | Cost | Weight | Buoyancy (fully submerged) |
|---|---|---|---|
| Plank | 3 | 4 | 6 |
| Barrel | 8 | 3 | 20 |
| Sail | 6 | 2 | 0 |

| Passenger kind | Weight | Trait |
|---|---|---|
| bunny, frog | 4 | none |
| duck | 2 | Wandering |
| cat | 4 | Spray_Shy |
| elephant | 16 | Heavy |
| cake (Bonus item) | 2 | wetness only |

**Raft state:** `x` (rear-edge horizontal position), `y` (bottom of row 0 relative to the still waterline, positive is up), `theta` (tilt, positive is nose up), velocities `vx, vy, omega`, passenger cells, per-passenger wetness, cake wetness, slide timers and active logs.

**Per-Tick step (`physics.ts`), executed in this fixed order:**

1. `wind(t)` = Level `baseWind` plus the active gust (Wind twist). `current(x)` = Level current plus the rapids boost when `x` is inside a rapids segment (Rapids twist). `wave(x, t)` = `amp(x) × sineTable[(x × k + t × w + seedPhase) mod 4096] / 1e6`. Rapids raises `amp` inside segments.
2. For each Part at (col, row): `armX = (col + 0.5) × CELL − comX`. `bottom = y + row × CELL + mulDiv(armX, theta, 1e6)` (small-angle approximation). `sub = clamp(wave(xWorld, t) − bottom, 0, CELL)`. `B = mulDiv(buoyancy, sub, CELL)`.
3. `Fy = ΣB − W_total`. `vy += mulDiv(Fy, K_Y, mass) − mulDiv(vy, DAMP_Y, 1000)`.
4. `torque = Σ B_i × armX_i − Σ w_j × armX_j + Σ_sails mulDiv(wind, TIP × rowHeight, 1000) + logImpulseTorque`. `omega += mulDiv(torque, K_R, inertia) − mulDiv(omega, DAMP_R, 1000)`. `comX` is recomputed from the current Part and Passenger cells at the start of every Tick, so a duck move takes effect in the same Tick.
5. `vx += mulDiv(current + sails × THRUST × wind − DRAG × vx, K_X, mass)`. On first contact with an active log: `vx = vx / 2` and a nose-down angular impulse.
6. Integrate `x, y, theta` and advance the logs.
7. Traits: ducks try to move on `t % wanderInterval == 0`, following the deterministic order (left, right) seeded by duck index and Tick. A cat in an exposed cell (column 0, column 7 or row 1) gains `wetness += mulDiv(waveHeight, SPRAY_K, CELL)`. Cake wetness uses the same rule. A passenger whose `|theta|` exceeds its grip for 30 consecutive Ticks slides one cell downhill. A slide into an empty cell that is not Plank-supported, or off the Grid, is a fall.
8. Outcome checks (`outcome.ts`). `submersion‰ = Σsub × 1000 / (parts × CELL)`. The flags are `sank = submersion‰ ≥ 950`, `tipped = |theta| > tiltLimit`, `fell = any passenger left` (a cat leap or a slide-off) and `timeout = t == tickLimit − 1`. `resolveFailure(flags)` returns the first true flag in the order sank, tipped, fell, timeout. If there is no failure and `x + width × CELL ≥ farDock`, the Voyage is a Success. Failure checks run before arrival, so a Tick with both counts as a Failure.
9. Warning: `warn = submersion‰ ≥ 712` (75% of 950) or `|theta| ≥ 0.75 × tiltLimit`.

**RunResult:**

```ts
interface RunResult {
  outcome: 'success' | 'failure';
  reason?: FailureReason;
  fellPassengerId?: string; fellFrom?: Cell;
  endTick: number;                 // arrival or failure Tick
  delivered: number;               // loaded count on success, 0 on failure
  cost: number; moneySaved: number; partCount: number;
  bonusAchieved: boolean;
  frames?: Frame[];                // Client only: x, y, theta, passenger cells, warn, wetness, seasick
}
```

### Shared Rules (`src/shared/rules`)

```ts
validateDesign(design, cfg, level): { ok: true } | { ok: false; code: RuleCode; cells?: Cell[] }
// RuleCode: 'grid_bounds' | 'unknown_part' | 'duplicate_cell' | 'disconnected' | 'sail_unsupported'
//         | 'passenger_unsupported' | 'unknown_passenger' | 'duplicate_passenger'
//         | 'no_passengers' | 'no_parts' | 'over_budget' | 'cake_not_allowed'
tryPlacePart(design, cell, type, cfg): { design } | { rejected: RuleCode; excess?: number }
removeAt(design, cell): RaftDesign     // also returns unsupported passengers to the dock
connectedComponents(parts): Cell[][]
partCost(design): number; moneySaved(design, budget): number
compareResults(a, b): -1 | 0 | 1       // by delivered, then moneySaved
nextBest(stored, incoming): { best, improved }  // replaces only if strictly higher
encodeLeaderboardScore(delivered, saved, secondsIntoDay): number
decodeLeaderboardScore(n): { delivered, saved, secondsIntoDay }
applyStreakSuccess(profile, successDay, todayDay): profile
readStreak(profile, todayDay): { current, longest }
awardCandidateKey(kind, result, secondsIntoDay): number   // ascending sort key
normalizeName(raw): string; checkName(raw): { ok: true; name } | { ok: false; reason }
defaultName(seed: number): string
puzzleDayOf(instantMs): string; isoWeekKey(day): string; weekdayIndex(day): 0..6
resolvePuzzle(day): PuzzleConfig          // level by weekday, twist and bonus by rotation
checkerCombos(level): Array<{ twist; bonus }>
selectPublic(entries, { excludeUser?, removed, limit }): Entry[]
publicLabel(userId, optIn, username?): string
```

**Rotation.** `weekdayIndex` is Monday = 0. Level = `weekdayIndex + 1`. `twist = TWISTS[(isoWeekNumber + weekdayIndex) % 4]` over `[wind, rapids, logs, low_budget]`. `bonus = level.bonuses[isoWeekNumber % level.bonuses.length]`. Every Level can receive every Daily_Twist, so `checkerCombos` returns the 4 twists crossed with that Level's bonuses.

**Leaderboard score.** `delivered × 1e10 + saved × 1e5 + (99_999 − secondsIntoDay)`. The `99_999 − secondsIntoDay` term ranks earlier submissions higher. Late entries never reach the day leaderboard, so `secondsIntoDay` is at most 86_399. The maximum value is about 1e11, below 2^53.

**Name_Filter.** Normalisation: NFKC, trim, collapse whitespace, limit 1–24 characters. Allowed characters: letters, digits, space and `' - ! ? . ,`. URLs (`http`, `www.`, `.com`-style TLD patterns), `u/` and `r/` are rejected. The blocklist is matched against a folded form (lowercase, leetspeak map `0→o 1→i 3→e 4→a 5→s 7→t @→a $→s`, repeated letters collapsed, separators removed). The blocklist is a JSON word list bundled in the shared module. Default names combine a safe adjective, an animal and a number from `prng(seed)`.

### Client (`src/client`)

- **Screens.** `Start` shows the twist, bonus, best result, Streak, Awards and Play, plus Parade and Voyage when their flags are on. `Build` shows the canvas, a DOM Grid overlay of 44 px buttons, the part palette, the roster dock, the cost/budget bar, the name field, Launch and Clear. `Replay` shows the canvas and Skip. `Result` shows the outcome, the Failure_Reason with a fix tip, Score, Best_Result, rank, Awards, Retry, Ghost Boats, Comment my result, Report and vote. `ModReview` appears only when `/api/init` returns `isModerator`.
- **Layout (`canvas/layout.ts`).** `cellSize = max(44, floor((width − 8) / 8))`, capped at 64. The canvas uses `devicePixelRatio` and a `ResizeObserver`. The river scrolls with the raft and the Grid aspect ratio stays fixed.
- **Paper-craft rendering.** Layered shapes with offset drop shadows, edges jittered by a seeded PRNG that is precomputed once, and paper-grain patterns generated on an offscreen canvas at load. No image downloads are needed.
- **Replay player.** Plays `frames` at 60 Ticks per second with `requestAnimationFrame`, interpolating by elapsed time. On Failure, `creakSchedule(frames)` inserts a slow-motion creak lead-in of at least 0.8 s (48 Ticks of display time) before the failure frame when fewer warning frames precede it. Skip jumps straight to Result.
- **Reactions (`replay/reactions.ts`).** A pure function from `Frame` to a pose: `cheer` after arrival, `worried` while `warn`, `seasick` once the peak-to-peak `theta` over a 120-Tick window exceeds `SEASICK_THETA`. The renderer only reads frames and cannot affect the Simulation.
- **Storage.** `storage.ts` wraps `localStorage` in try/catch with an in-memory fallback. Keys: `by:design:{postId}`, `by:mute`, `by:reducedMotion`, `by:hintsSeen`.
- **Accessibility.** `prefers-reduced-motion` combined with an in-game toggle disables bobbing, shake and parallax, and uses fades instead. Every icon button has an `aria-label`. Body text uses a 16 px base and no text is below 14 px. Palette tokens are checked for at least 4.5:1 contrast. A mute toggle appears on every screen.
- **Hints (`hints.ts`).** One first-visit hint per screen, plus action hints for each `RuleCode`. A dismissed hint id is stored in `by:hintsSeen`.

### Server (`src/server`)

**devvit.json (relevant parts):**

```json
{
  "post": { "dir": "dist/client", "entrypoints": { "default": { "entry": "index.html", "height": "tall" } } },
  "server": { "dir": "dist/server", "entry": "index.cjs" },
  "permissions": { "redis": true, "reddit": { "enable": true, "asUser": ["SUBMIT_COMMENT"] }, "http": { "enable": false } },
  "scheduler": { "tasks": { "daily-post": { "endpoint": "/internal/scheduler/daily-post", "cron": "0 0 * * *" } } },
  "triggers": { "onAppInstall": "/internal/triggers/app-install" },
  "menu": { "items": [
    { "label": "Create today's Boat Yard post", "forUserType": "moderator", "location": "subreddit", "endpoint": "/internal/menu/create-post" }
  ] }
}
```

Exact paths and file names follow the template that Task 1 checks out.

**API routes (all require `context.userId` and `context.postId`, except `/internal/*`):**

| Route | Purpose |
|---|---|
| `GET /api/init` | Config, isToday, Best_Result, Streak, Awards, opt-in, isModerator, hasSuccess |
| `POST /api/submit` | `{ design, name?, clientSummary }` → `{ summary, best, improved, streak, rank }` |
| `GET /api/leaderboard` | Top 10 and own rank |
| `GET /api/ghosts` | Up to 3 designs. Returns 403 `no_success` before the player has a Success. |
| `POST /api/name` | Rename the Best_Result boat |
| `POST /api/comment` | `{ confirm: true }` posts the Score_Comment |
| `POST /api/report` | `{ entryId }` |
| `POST /api/settings` | `{ showUsername: boolean }` |
| `GET /api/mod/queue`, `POST /api/mod/remove`, `POST /api/mod/dismiss` | Moderator-only |
| `GET /api/parade`, `GET /api/voyage`, `GET/POST /api/vote` | Optional features (flag-gated) |
| `POST /internal/scheduler/daily-post`, `/internal/menu/create-post`, `/internal/triggers/app-install` | All three call `ensureDailyPost(todayDay)` |

**Services:**

- `posts.ensureDailyPost(day)`: watch `day:{day}:post`. If it is set, unwatch and return it. Otherwise `multi`, `set claim`, `exec`. A null `exec` means another run won, so re-read and return. Then `submitCustomPost` with the title `Boat Yard · {day} · Level {n}: {title}` and `postData: cfg`. Then set `day:{day}:post = postId` and `post:{postId}:config = cfg`. On error, `del` the claim and rethrow. The same claim pattern runs `comments.ensureResultsThread(postId)`: `submitComment` as the app, then `distinguish(true)`. If distinguishing fails, the error is logged and the comment stays unstickied.
- `submit.handle`: rate limit (`incrBy rl:{user}:{minute}`, `expire 120`, reject above 30), zod parse, load config from Redis, `validateDesign`, `simulate`, log any mismatch with `clientSummary`, then run `best`, `leaderboard`, `streaks` and `awards`.
- `streaks.applySuccess`: transaction on `player:{userId}` (JSON). It applies `applyStreakSuccess` only when `day == todayDay` and `lastSuccessDay != day`.
- `awards.offer`: for each of the 3 kinds, a transaction on `day:{day}:award:{kind}`. It runs `zScore(user)` and writes `zAdd` only if the new key is lower.
- `moderation`: `isModerator()` uses the documented permission check. `remove(entryId)` sets `post:{postId}:removed[userId] = 1` and removes the entry from the queue.
- `players.label`: reads `player:{userId}.showUsername` and `username` at response time. Changing the setting therefore applies to all past entries.

## Data Models

```ts
interface PlacedPart { type: PartType; col: number; row: number }      // col 0..7, row 0..3
interface PlacedPassenger { id: string; col: number; row: number }
interface RaftDesign { v: 1; parts: PlacedPart[]; passengers: PlacedPassenger[]; cake?: Cell; name?: string }

interface PuzzleConfig {
  v: 1; puzzleDay: string; levelId: 1|2|3|4|5|6|7; levelHash: string;
  twist: Twist; bonus: BonusType; budget: number;
}

interface Level {
  id: number; title: string; difficulty: number;
  riverLength: number;            // cells; farDock = riverLength × CELL
  tickLimit: number; tiltLimit: number /* µrad */; budget: number; lowBudget: number;
  baseWind: number; current: number;
  waves: { amp: number; k: number; w: number };
  roster: Array<{ id: string; kind: 'bunny'|'frog'|'duck'|'cat'|'elephant' }>;
  wanderInterval: number;
  twists: {
    wind: { gusts: Array<{ from: number; to: number; strength: number }> };  // signed strength
    rapids: { segments: Array<{ x0: number; x1: number; ampMul: number; currentAdd: number }> };
    logs: { logs: Array<{ spawnTick: number; x: number }> };
  };
  bonuses: BonusType[]; speedyTicks?: number;
  referenceSolutions: { default: RaftDesign } & Partial<Record<Twist, RaftDesign>>;
}
```

**Level plan (rising difficulty):**

| # | Title | Roster | Notes |
|---|---|---|---|
| 1 | Calm Creek | 2 bunnies | Short river, gentle waves, generous budget |
| 2 | Duck Pond | 3 ducks, 1 bunny | Introduces Wandering |
| 3 | Kitty Crossing | cat, bunny, duck | Introduces Spray_Shy; edge cells matter |
| 4 | Elephant Ferry | elephant, 2 bunnies | Heavy; barrels needed under the elephant |
| 5 | Breezy Bend | elephant, cat, frog | Higher waves, stronger base wind |
| 6 | Rocky Run | elephant, cat, 2 ducks | Long river, tight tilt limit |
| 7 | Grand Delta | elephant, cat, 2 ducks, bunny | Tight budget, every mechanic |

**Redis keys (per installation):**

| Key | Type | Content |
|---|---|---|
| `day:{day}:post` | string | `claim:{ts}` or the postId |
| `post:{postId}:config` | string | PuzzleConfig JSON |
| `post:{postId}:best` | hash | userId → `{design, summary, name, submittedAt, onDay}` |
| `post:{postId}:wins` | zset | userId → leaderboard score (all Successes, including late ones; used by ghosts) |
| `day:{day}:lb` | zset | userId → leaderboard score (on-day Successes only) |
| `day:{day}:award:{cheapest\|fastest\|fewest}` | zset | userId → ascending award key |
| `player:{userId}` | string | `{streak, longest, lastSuccessDay, showUsername, username?}` |
| `post:{postId}:removed` | hash | userId → `1` |
| `report:{postId}:{userId}` | hash | reporterId → ts |
| `modqueue` | zset | `{postId}:{userId}` → first report ts |
| `post:{postId}:entries` | hash | random entryId (`e_` + 24 hex) → userId; public responses identify other players' entries only by entryId |
| `post:{postId}:entryIds` | hash | userId → entryId (reverse of the above, claimed with `hSetNX`) |
| `rlr:{userId}:{minute}` | string | report counter (20 per minute), expires after 120 s |
| `post:{postId}:thread` | string | Results_Thread comment id or a claim |
| `rl:{userId}:{minute}` | string | counter, expires after 120 s |
| `week:{isoWeek}:voyage` | string | shared total (optional) |
| `day:{day}:voyageContrib` | hash | userId → `1` via `hSetNX` (optional) |
| `day:{day}:vote`, `day:{day}:voteCounts` | hash | one vote per user, counts (optional) |

The Parade reads `day:{yesterday}:lb` and joins it with `post:{yesterdayPost}:best`.

## Error Handling

| Situation | Server | Client |
|---|---|---|
| Invalid design | 400 `{ code: RuleCode, cells }`, nothing stored | Highlights the cells and shows the matching Hint |
| No logged-in user | 401 | Local play continues and saving is hidden |
| Rate limit exceeded | 429 `{ retryAfter }` | "Slow down a moment"; the local result is still shown |
| Redis read or write error | 503 `{ code: 'storage_unavailable' }`, logged | Banner "Saving is temporarily unavailable"; play continues |
| Post config missing | 404 `config_missing`, logged | Shows "This puzzle can't load" |
| Client/Server result mismatch | Stores the Server result and logs `{postId, userId, client, server}` | Shows the Server result |
| `submitCustomPost` fails | Releases the claim, logs, returns `status: 'error'` to the scheduler | n/a |
| Results_Thread sticky fails | Logs and keeps the thread unstickied | n/a |
| Score_Comment fails | 502 `comment_failed` | Toast error and stays on Result |
| Non-moderator calls a mod route | 403 | n/a |
| Rejected name | 400 `name_rejected` | Asks for another name and keeps the design |
| Transaction contention (`exec` null) | Retries up to 3 times, then 503 | Same as a storage error |

## Testing Strategy

**Tools.** Vitest runs all tests with `npm test`, using `vitest --run`. fast-check runs every property test with `numRuns: 100` or more. Each property test is tagged `// Feature: boat-yard, Property N: …`. `tests/fakes/fakeRedis.ts` implements the Redis subset in use, including optimistic `watch`/`multi`/`exec` and a controllable interleaving scheduler for concurrency properties. `tests/fakes/fakeReddit.ts` records `submitCustomPost` and `submitComment` calls and can be made to fail.

**Generators.** `arbDesign(level)` produces valid designs by growing a connected Part set from a seed cell, adding Sails only on supported cells, placing roster passengers on Plank-supported cells and trimming to budget. `arbInvalidDesign` applies one rule-breaking mutation and returns the expected `RuleCode`. `arbCalmWorld` produces a ResolvedWorld with zero waves, wind, current and logs. `arbDay` produces dates from 2025 to 2035.

**Test types for non-property criteria:**

- *Example tests:* constants (2.2, 2.3, 6.1), force functions (2.4, 2.5), twist functions at boundaries (7.2–7.5), failure priority over all 16 flag combinations (5.6), title format, claim release (11.6), message and tip mapping (20.3–20.5), contrast tokens (22.5) and React Testing Library component tests for screens, hints, mute, reduced motion, labels and the separate comment button.
- *Edge cases:* empty design (1.9), a duck with no free cell (6.5), 31 submissions in a minute and the window boundary (9.7), fewer than 3 ghosts (15.6), the seasick 120-Tick boundary (21.4).
- *Integration tests* (Hono app with the fakes): unlimited launches, tampered config ignored, missing user rejected, best and leaderboard writes, late runs excluded from the leaderboard, the moderator menu path, reporting idempotence, the moderator permission check, Score_Comment as a reply to the Results_Thread with `runAs: 'USER'`, retroactive opt-in and the Redis failure fallback.
- *Level_Checker* (`tools/check-levels.ts`, also imported by a Vitest test): schema validation, Reference_Solution Success for each of `checkerCombos`, reference cost within each combination's budget, strictly increasing difficulty and exactly 7 files. It also writes a golden file `tests/golden/levels.json` with `{level, twist, endTick, outcome}`, and that file is compared on every run to catch accidental Simulation drift.
- *Smoke checks:* ESLint bans non-deterministic APIs in `src/shared/sim`, a test asserts the devvit.json permissions and cron, `package.json` contains no physics dependency, a Playwright run checks for horizontal overflow at 360×640 and 430×932, and the paper-craft style and font sizes get a manual review.
- *Devvit playtest* (`npm run dev`, run manually): post creation, an old post still playable, comment flow and moderator flow, using the checklist in the README.

## Correctness Properties

*A property is a characteristic or behaviour that should hold across all valid executions of a system. Properties bridge human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Simulation determinism

*For any* valid Raft_Design and any ResolvedWorld, running `simulate` twice, with or without frame recording, produces deeply equal summaries, and the recorded frames are deeply equal.

**Validates: Requirements 4.1, 4.4, 4.6**

### Property 2: Termination with a single outcome

*For any* valid Raft_Design and ResolvedWorld, `simulate` returns within `tickLimit` Ticks with `endTick < tickLimit`. The outcome is either Success with no reason, or Failure with exactly one Failure_Reason, and the reason is `out_of_time` only when `endTick == tickLimit − 1`.

**Validates: Requirements 4.8, 5.5**

### Property 3: Outcome consistency

*For any* valid Raft_Design and ResolvedWorld with frames recorded, the final frame matches the outcome. Success means the front edge is at or past the Far_Dock and every loaded Passenger is aboard. Sank means submersion ≥ 950‰. Tipped_Over means `|theta| > tiltLimit`. Passenger_Fell means `fellPassengerId` is set, that Passenger is absent from the final frame, and for a cat either a slide-off or wetness at or above the panic threshold.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 6.3**

### Property 4: Delivered count

*For any* valid Raft_Design and ResolvedWorld, `delivered` equals the number of loaded Passengers when the outcome is Success and 0 when it is Failure. The Cake never counts.

**Validates: Requirements 5.7, 5.8**

### Property 5: Warning marks and worried pose

*For any* valid Raft_Design and ResolvedWorld with frames, each frame has `warn` set exactly when submersion ≥ 712‰ or `|theta| ≥ 0.75 × tiltLimit`, and `reactions(frame)` returns `worried` exactly for those frames before arrival.

**Validates: Requirements 5.9, 21.3**

### Property 6: Insufficient buoyancy sinks

*For any* valid Raft_Design in a calm ResolvedWorld whose total maximum buoyancy is less than the total weight of Parts, Passengers and Cake, and a Tick limit long enough to sink, the outcome is Failure with reason Sank, Tipped_Over or Passenger_Fell, never Success or Out_Of_Time. *For any* such design that is also mirror-symmetric (column c and 7 − c hold the same Part type and Passengers of equal weight), the tilt stays 0 and the reason is Sank. A lopsided under-buoyant raft may tip over before it finishes sinking.

**Validates: Requirements 3.6, 4.2**

### Property 7: Mirror symmetry of tilt

*For any* valid Raft_Design without Wandering Passengers in a calm ResolvedWorld, simulating its left-right mirror (column c → 7 − c) gives, at every Tick, `theta_mirror = −theta` and the same `y`.

**Validates: Requirements 3.6, 4.3**

### Property 8: Passenger occupancy invariant

*For any* valid Raft_Design and ResolvedWorld with frames, in every frame each Passenger still aboard occupies a cell directly above a Plank, no two Passengers or the Cake share a cell, a Wandering Passenger's cell changes only on Ticks that are multiples of `wanderInterval` or on slide Ticks, and the frame's `comX` equals the centre of mass computed from that frame's Part and Passenger cells.

**Validates: Requirements 6.4, 6.6**

### Property 9: Spray exposure

*For any* valid Raft_Design and ResolvedWorld with frames, every Spray_Shy Passenger's wetness never decreases, and it stays 0 for every Tick up to the first Tick that Passenger occupies an exposed cell.

**Validates: Requirements 6.2**

### Property 10: Bonus consistency

*For any* valid Raft_Design and ResolvedWorld with bonus `cake_dry`, `bonusAchieved` is true only when the outcome is Success and the Cake's wetness stays below its threshold in every frame. *For any* two Run_Results that differ only in `bonusAchieved`, `compareResults` returns 0 and the leaderboard scores are equal.

**Validates: Requirements 7.8, 7.9**

### Property 11: Cost and money saved

*For any* Raft_Design and Budget, `partCost` equals the sum of the constants-table costs of its Parts, and `moneySaved` equals `budget − partCost`.

**Validates: Requirements 8.2**

### Property 12: Ranking order and leaderboard encoding

*For any* Run_Results a, b and c, `compareResults` is reflexive, antisymmetric and transitive, and orders by delivered and then moneySaved. *For any* valid (delivered, saved, secondsIntoDay) triple, `decodeLeaderboardScore(encodeLeaderboardScore(…))` returns the same triple. Encoded scores order first by `compareResults` and then by earlier `secondsIntoDay`.

**Validates: Requirements 8.3, 13.2**

### Property 13: Best result fold

*For any* sequence of verified Run_Results, folding `nextBest` over it yields the first result that achieves the maximum under `compareResults`, and `improved` is true exactly on the steps where the result is strictly higher than the previous best.

**Validates: Requirements 8.4, 8.5**

### Property 14: Validation agreement

*For any* valid design from `arbDesign`, `validateDesign` returns ok. *For any* single-rule mutation from `arbInvalidDesign`, `validateDesign` returns the mutation's expected `RuleCode`. *For any* design, cell and Part type, `tryPlacePart` accepts exactly when `validateDesign` accepts the resulting design or reports only `disconnected`, `no_passengers` or `no_parts`, which are Launch-time rules. When the result is `over_budget`, `excess` equals the new cost minus the budget. `removeAt` never leaves a Passenger without Plank support.

**Validates: Requirements 1.2, 1.3, 1.5, 1.7, 1.8, 3.2, 3.3, 3.5, 9.1, 9.2**

### Property 15: Connectivity matches flood fill

*For any* set of occupied cells on the 8x4 Grid, `connectedComponents` returns the same partition as a reference breadth-first flood fill over edge-adjacent cells.

**Validates: Requirements 1.6**

### Property 16: Serialization round trips

*For any* valid Raft_Design, `parseDesign(JSON.parse(JSON.stringify(design)))` deep-equals the design, and `storage` save followed by load returns it unchanged. *For any* valid Level, the zod Level schema parse of its JSON round trip deep-equals it. *For any* Level object with one field mutated to an invalid type, parsing fails and reports that field's path.

**Validates: Requirements 9.1, 10.2, 19.7**

### Property 17: Server trusts only its own result

*For any* valid Raft_Design and any arbitrary `clientSummary`, the Best_Result stored by `submit.handle` equals `simulate(design, serverWorld)`, and a mismatch log entry is written exactly when `clientSummary` differs from that result.

**Validates: Requirements 9.3, 9.4**

### Property 18: Puzzle day and rotation coverage

*For any* instant from 2025 to 2035, `puzzleDayOf` equals the instant's UTC `YYYY-MM-DD`. *For any* such day, `resolvePuzzle(day)` has `levelId = weekdayIndex + 1` with Monday = 1, exactly one twist, and a (twist, bonus) pair contained in `checkerCombos(level)`. `isoWeekKey` changes exactly between a Sunday and the following Monday.

**Validates: Requirements 7.1, 11.2, 11.8, 11.9, 25.3**

### Property 19: Idempotent daily post creation

*For any* number of `ensureDailyPost(day)` calls from 1 to 6, run under any interleaving on the fake Redis with a succeeding Reddit fake, exactly one `submitCustomPost` call happens for that day, every call returns the same postId, and `post:{postId}:config` holds the resolved PuzzleConfig.

**Validates: Requirements 11.3, 11.4, 11.5**

### Property 20: Streak model equivalence

*For any* chronologically ordered sequence of success events `(successDay, submittedOnDay)`, applying `applyStreakSuccess` only for on-day events gives a `current` and `longest` equal to a reference model. In the model, `current` is the length of the run of consecutive days ending at the last on-day success day, and `longest` is the longest such run. Late events change nothing. `readStreak` returns `current = 0` whenever `today` is more than one day after `lastSuccessDay`.

**Validates: Requirements 12.2, 12.3, 12.4, 12.5, 12.6, 12.7**

### Property 21: Streak update is at most once per day under concurrency

*For any* number of concurrent on-day Success submissions from 1 to 5 by one player on one Puzzle_Day, run under any interleaving on the fake Redis, the stored Streak increases by at most 1 compared with its value before that day.

**Validates: Requirements 12.8**

### Property 22: Award reducer

*For any* sequence of on-day verified Successes and any removed set, the holder of each Award equals the argmin over non-removed Successes of (value, submission time), where value is cost for Cheapest, endTick for Fastest and partCount for Fewest_Parts. Removing the holder yields the argmin of the rest.

**Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.7**

### Property 23: Public listing selection

*For any* set of entries with outcomes, a removed set, a requesting user and a limit in {3, 10}, `selectPublic` returns at most `limit` entries. The result contains only Success entries, never a removed entry and never the excluded user, is ordered by leaderboard score descending, and is a prefix of the full filtered ranking.

**Validates: Requirements 13.3, 13.4, 13.6, 15.2, 15.3, 18.4, 24.2**

### Property 24: Username privacy

*For any* userId and username, `publicLabel(userId, false, username)` never contains the username and is a stable anonymous label for that userId. `publicLabel(userId, true, username)` returns the username.

**Validates: Requirements 15.5, 18.7**

### Property 25: Name filter

*For any* string, `normalizeName` is idempotent. Every name accepted by `checkName` is 1–24 characters long, contains only allowed characters and contains no URL or `u/`/`r/` pattern. *For any* blocklisted word with random case, leetspeak substitutions and inserted separators, embedded in any string, `checkName` rejects the string. *For any* seed, `defaultName(seed)` is accepted.

**Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6**

### Property 26: Creak lead-in

*For any* Failure frame sequence, `creakSchedule(frames)` produces a display schedule in which the creak cue is active for at least 0.8 s of display time immediately before the failure frame is shown.

**Validates: Requirements 20.2**

### Property 27: Touch targets

*For any* viewport width from 360 to 1200 CSS px, `layout(width).cellSize ≥ 44`, and `8 × cellSize` plus the horizontal padding is at most the width.

**Validates: Requirements 22.3**

### Property 28: Once-per-day community contributions

*For any* sequence of contribution or vote calls by any set of players on one Puzzle_Day, run under any interleaving on the fake Redis, the weekly shared total grows by the sum of each player's first on-day Success delivered count, and each player has at most one recorded vote counted once.

**Validates: Requirements 25.1, 26.2**
