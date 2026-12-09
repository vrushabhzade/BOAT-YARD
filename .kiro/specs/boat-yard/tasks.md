# Implementation Plan: Boat Yard

## Overview

The plan follows the user's eight-step order. Each step ends with a checkpoint that runs `npm test` and leaves the app in a working state. The shared Simulation and rules come first and are fully tested before any UI or server code depends on them. Implementation is TypeScript throughout, on the `reddit/devvit-template-react` template (React, Vite, Hono), with Vitest and fast-check for tests. Tasks marked with `*` are optional and are skipped unless the user asks for them.

## Tasks

- [x] 1. Simulation and tests
  - [x] 1.1 Scaffold the project from the template and set up tooling
    - Create the project from `reddit/devvit-template-react` (`npm create devvit@latest --template=react`) in the workspace root, keeping its client/server/shared layout
    - Add `vitest`, `fast-check` and `zod`; make `npm test` run `vitest --run` over `tests/`
    - Add an ESLint override for `src/shared/sim/**` that bans `Math.random`, `Math.sin`, `Math.cos`, `Math.tan`, `Math.atan2`, `Math.pow`, `Date`, `performance`, `window`, `globalThis` and `fetch`
    - Add a smoke test asserting `package.json` has no physics-engine dependency (matter-js, planck, box2d, cannon, rapier)
    - _Requirements: 4.7, 4.9, 23.2, 23.5_

  - [x] 1.2 Implement shared types, constants and fixed-point helpers
    - Create `src/shared/sim/types.ts` (PartType, Twist, BonusType, FailureReason, Cell, RaftDesign, PuzzleConfig, Level, ResolvedWorld, RunResult, Frame) as in the design Data Models
    - Create `constants.ts` with the Part and Passenger tables, `CELL = 1_000_000`, thresholds (sink 950‰, warning 712‰ and 75% tilt)
    - Create `fixed.ts` (`mulDiv`, `clamp`, test-build overflow assertion), `sineTable.ts` (committed 4096-entry integer table plus `tools/gen-sine.ts`) and `prng.ts` (`fnv1a`, seeded integer PRNG)
    - Example tests: Plank is cheapest, Barrel has the highest buoyancy, elephant weight is at least 3× a no-trait passenger, `mulDiv` truncates toward zero, sine table symmetry `sin(-x) = -sin(x)`
    - _Requirements: 2.1, 2.2, 2.3, 4.5, 6.1_

  - [x] 1.3 Implement design rules: connectivity, placement and validation
    - Create `src/shared/rules/validate.ts` and `placement.ts` with `connectedComponents`, `validateDesign` (all RuleCodes from the design), `tryPlacePart` (returns `excess` for `over_budget`), `tryPlacePassenger`, `removeAt` (returns unsupported passengers to the dock)
    - Create `score.ts` with `partCost` and `moneySaved`
    - Create `tests/gen/arbitraries.ts` with `arbDesign(level)`, `arbInvalidDesign(level)` and `arbCells`
    - Edge-case test: an empty design fails with `no_parts`
    - _Requirements: 1.2, 1.3, 1.5, 1.6, 1.7, 1.8, 1.9, 3.2, 3.3, 3.5, 8.2, 9.1, 9.2_

  - [x] 1.4 Write property tests for design rules
    - **Property 11: Cost and money saved**
    - **Property 14: Validation agreement**
    - **Property 15: Connectivity matches flood fill**
    - **Validates: Requirements 1.2, 1.3, 1.5, 1.6, 1.7, 1.8, 3.2, 3.3, 3.5, 8.2, 9.1, 9.2**

  - [x] 1.5 Implement the Level schema and design parsing
    - Create `src/shared/levels/schema.ts` (zod Level schema, `parseLevel`) and `src/shared/api.ts` (`parseDesign`, request/response zod schemas)
    - Create a minimal in-test Level fixture with calm water for Simulation tests
    - _Requirements: 9.1, 10.2_

  - [x] 1.6 Write property tests for serialization round trips
    - **Property 16: Serialization round trips** (design JSON and Level schema parts; the storage part is added in 2.4)
    - **Validates: Requirements 9.1, 10.2**

  - [x] 1.7 Implement the core physics step
    - Create `world.ts` (`resolveWorld(level, cfg)`, seed from `fnv1a(levelId + ":" + twist)`), `physics.ts` with the per-Tick order from the design: environment (waves, base wind, base current), per-Part submersion and buoyancy, vertical force, torque from centre of mass vs buoyancy plus Sail tipping torque, forward thrust from Sails, integration
    - Recompute `comX` from current cells at the start of every Tick
    - Example tests for Sail thrust and Sail tipping torque at fixed wind values and Sail heights
    - _Requirements: 2.4, 2.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5_

  - [x] 1.8 Implement outcomes and the simulate loop
    - Create `outcome.ts` (`resolveFailure` with priority sank, tipped_over, passenger_fell, out_of_time; warning flag) and `simulate.ts` (fixed Tick loop to `tickLimit`, failure checks before arrival, `delivered`, `cost`, `moneySaved`, `partCount`, optional `frames`)
    - Passenger slides and falls from sustained tilt are included here; traits come in task 5.1
    - Example test: failure priority over all 16 flag combinations returns exactly one reason
    - _Requirements: 4.6, 4.8, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_

  - [x] 1.9 Write property tests for the Simulation
    - **Property 1: Simulation determinism**
    - **Property 2: Termination with a single outcome**
    - **Property 3: Outcome consistency** (without trait cases; cat cases are added in 5.2)
    - **Property 4: Delivered count**
    - **Property 6: Insufficient buoyancy sinks**
    - **Property 7: Mirror symmetry of tilt**
    - Also assert the `warn` half of Property 5 (warning flag matches the thresholds)
    - **Validates: Requirements 3.6, 4.1, 4.2, 4.3, 4.4, 4.6, 4.8, 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 5.8, 5.9**

  - [x] 1.10 Implement scoring and leaderboard encoding
    - In `score.ts` add `compareResults`, `nextBest`, `encodeLeaderboardScore`, `decodeLeaderboardScore`
    - _Requirements: 7.9, 8.3, 8.4, 8.5, 13.2_

  - [x] 1.11 Write property tests for scoring
    - **Property 12: Ranking order and leaderboard encoding**
    - **Property 13: Best result fold**
    - Also assert the second half of Property 10: results differing only in `bonusAchieved` compare equal and encode equally
    - **Validates: Requirements 7.9, 8.3, 8.4, 8.5, 13.2**

  - [x] 1.12 Implement dates and Streak logic
    - Create `rules/dates.ts` (`puzzleDayOf`, `addDays`, `weekdayIndex` with Monday = 0, `isoWeekKey`, `secondsIntoDay`) and `rules/streak.ts` (`applyStreakSuccess`, `readStreak`)
    - _Requirements: 11.2, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [x] 1.13 Write property tests for Streaks and dates
    - **Property 20: Streak model equivalence**
    - Date part of **Property 18**: `puzzleDayOf` matches the UTC date and `isoWeekKey` changes exactly between Sunday and Monday
    - **Validates: Requirements 11.2, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 25.3**

  - [x] 1.14 Checkpoint: Simulation and rules
    - Run `npm test` and the linter; ensure all tests pass. Ask the user if questions arise.

- [x] 2. One playable level and replay
  - [x] 2.1 Create Level 1 and the minimal Level_Checker
    - Write `src/shared/levels/level-1.json` (Calm Creek, 2 bunnies) with a default Reference_Solution; `levels/index.ts` exports levels and a stable `levelHash`
    - Create `tools/check-levels.ts` that validates schema and proves the Reference_Solution succeeds within budget; a Vitest test imports and runs it
    - _Requirements: 10.2, 10.3, 10.4, 10.5, 10.7_

  - [x] 2.2 Implement canvas layout and the base renderer
    - Create `client/canvas/layout.ts` (`cellSize = clamp(floor((width − 8) / 8), 44, 64)`, devicePixelRatio, ResizeObserver) and `renderer.ts`, `paper.ts`, `river.ts`, `raft.ts`, `passengers.ts` for a paper-craft side view drawn only with canvas shapes and generated textures
    - _Requirements: 1.1, 21.1, 22.2, 22.3_

  - [x] 2.3 Write property test for touch targets
    - **Property 27: Touch targets**
    - **Validates: Requirements 22.3**

  - [x] 2.4 Build the Build screen
    - Create `screens/Build.tsx` with the DOM Grid overlay of 44 px cell buttons, Part palette with selected-Part stats, roster dock, cost and remaining-budget bar, Launch (disabled with reason for no parts, no passengers, disconnected), Clear with confirm, and rule-code Hints including the over-budget amount
    - Create `client/storage.ts` (localStorage with in-memory fallback) and save the design per postId
    - Extend Property 16 with the storage save/load round trip
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.7, 1.8, 1.9, 1.10, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 19.7_

  - [x] 2.5 Build the replay player and the Start, Replay and Result screens
    - Create `replay/player.ts` (60 Ticks per second playback with requestAnimationFrame) and the screen flow in `App.tsx`: Start → Build → Replay (Skip) → Result → Retry keeps the design
    - Result screen shows outcome, Passengers delivered, Money_Saved and a basic Failure_Reason line; for now config comes from a local Level 1 PuzzleConfig
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 20.6_

  - [x] 2.6 Write component tests for the build and play flow
    - React Testing Library tests: place and remove Parts, over-budget Hint text, Launch disabled states, Clear confirm, Skip goes to Result, Retry keeps the design, design restored after remount
    - _Requirements: 1.2, 1.3, 1.5, 1.9, 1.10, 19.4, 19.6, 19.7_

  - [x] 2.7 Checkpoint: Level 1 playable locally
    - Run `npm test`; ensure all tests pass. Ask the user if questions arise.

- [x] 3. Devvit playtest
  - [x] 3.1 Configure devvit.json and add a config smoke test
    - Set post entry, server entry, `permissions.redis: true`, `permissions.reddit.asUser: ["SUBMIT_COMMENT"]`, HTTP disabled, and `dev.subreddit` placeholder
    - Smoke test reads devvit.json and asserts these permissions and that no external domains are listed
    - _Requirements: 17.8, 23.3, 23.4_

  - [x] 3.2 Create test fakes for Redis and Reddit
    - `tests/fakes/fakeRedis.ts`: get/set/del/incrBy/expire, hashes (hGet, hSet, hSetNX, hGetAll, hDel), sorted sets (zAdd, zRange, zRank, zScore, zRem), optimistic watch/multi/exec, failure injection and a controllable interleaving scheduler
    - `tests/fakes/fakeReddit.ts`: records `submitCustomPost` and `submitComment`, supports `distinguish`, moderator permission stubs and failure injection
    - Self-tests for the fake transaction semantics
    - _Requirements: 11.5, 12.8_

  - [x] 3.3 Implement the server skeleton and init route
    - `server/redis/keys.ts` with every key from the design, `server/redis/tx.ts` (retry up to 3 times on null exec), `GET /api/init` returning the PuzzleConfig read from `post:{postId}:config`, isToday and placeholders for player data
    - Temporary moderator menu item that creates a Level 1 test post with `submitCustomPost` and stores the config in Redis
    - Client `api.ts` loads config from `/api/init` instead of the local fixture
    - _Requirements: 9.5, 9.6, 11.10_

  - [x] 3.4 Playtest on Reddit and confirm platform APIs
    - Ask the user to run `npm run login` and `npm run dev` against their test subreddit; confirm the test post loads and Level 1 plays on mobile and desktop
    - Confirm and record in `docs/platform-notes.md`: how postData is read on Server and Client, `reddit.getCurrentUsername()`, whether localStorage persists in the web view, and whether the app account can `distinguish(true)` a comment
    - _Requirements: 11.10, 22.1_

  - [x] 3.5 Checkpoint: playtest works
    - Run `npm test`; ensure all tests pass and the user has confirmed the playtest. Ask the user if questions arise.

- [x] 4. Saving, daily posts and streaks
  - [x] 4.1 Implement the daily rotation
    - `rules/rotation.ts`: `resolvePuzzle(day)` (level by weekday, twist by `(isoWeek + weekday) % 4`, bonus by isoWeek, Low_Budget sets `budget = lowBudget`) and `checkerCombos(level)`
    - _Requirements: 7.1, 7.5, 11.8, 11.9_

  - [x] 4.2 Write property test for rotation coverage
    - Rotation part of **Property 18: Puzzle day and rotation coverage**
    - **Validates: Requirements 7.1, 11.8, 11.9**

  - [x] 4.3 Implement idempotent daily post creation
    - `services/posts.ts` `ensureDailyPost(day)` with the watch/multi/exec claim, title `Boat Yard · {day} · Level {n}: {title}`, postData and Redis config copy, claim release on failure
    - Register the `daily-post` cron task (`0 0 * * *`), the "Create today's Boat Yard post" moderator menu item and the `onAppInstall` trigger, all calling `ensureDailyPost`; remove the temporary menu item from 3.3
    - Example tests: title format, claim released when `submitCustomPost` fails
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6, 11.7, 11.11_

  - [x] 4.4 Write property test for idempotent post creation
    - **Property 19: Idempotent daily post creation**
    - **Validates: Requirements 11.3, 11.4, 11.5**

  - [x] 4.5 Implement the submit service and Best_Result storage
    - `services/rateLimit.ts` (30 per 60 s), `services/submit.ts` and `services/best.ts`: auth check, zod parse, config from Redis only, validate, simulate, mismatch log, `nextBest` into `post:{postId}:best`, `post:{postId}:wins` for all Successes, error mapping from the design Error Handling table
    - Integration tests: unlimited launches, tampered client config ignored, missing user returns 401, invalid design stores nothing, 31st request in a minute returns 429, Redis failure returns 503
    - _Requirements: 8.1, 8.4, 8.5, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 12.1, 23.6_

  - [x] 4.6 Write property test for server verification
    - **Property 17: Server trusts only its own result**
    - **Validates: Requirements 9.3, 9.4**

  - [x] 4.7 Implement the Streak service
    - `services/streaks.ts`: transaction on `player:{userId}`, applies `applyStreakSuccess` only for on-day Successes with no earlier Success that day; `/api/init` returns `readStreak`
    - _Requirements: 12.2, 12.6, 12.7, 12.8_

  - [x] 4.8 Write property test for concurrent Streak updates
    - **Property 21: Streak update is at most once per day under concurrency**
    - **Validates: Requirements 12.8**

  - [x] 4.9 Wire saving into the Client
    - Submit after Launch, show the Server summary on Result, show Best_Result and current/longest Streak on Start, banner for `storage_unavailable`, local-only play when logged out
    - _Requirements: 8.6, 12.9, 19.3, 23.6_

  - [x] 4.10 Checkpoint: saving and daily posts
    - Run `npm test`; ensure all tests pass. Ask the user if questions arise.

- [x] 5. Reactions, failure feedback, traits, twists and 7 levels
  - [x] 5.1 Implement Passenger traits
    - `sim/traits.ts`: Heavy weight, Spray_Shy wetness in exposed cells and panic leap, Wandering moves on `wanderInterval` with deterministic direction order, staying put when no cell is free
    - Edge-case test: a boxed-in duck never moves
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

  - [x] 5.2 Write property tests for traits
    - **Property 8: Passenger occupancy invariant**
    - **Property 9: Spray exposure**
    - Extend **Property 3** with the cat leap case
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.6**

  - [x] 5.3 Implement Daily_Twists and Bonus goals
    - `sim/twists.ts`: Wind gust schedule, Rapids segments (amplitude and current), Logs spawn and contact impulse; Cake placement and wetness, `cake_dry`, `full_house` and `speedy` bonuses; validation code `cake_not_allowed`
    - Example tests at gust, segment and log-contact boundaries
    - _Requirements: 7.2, 7.3, 7.4, 7.8_

  - [x] 5.4 Write property test for Bonus consistency
    - **Property 10: Bonus consistency** (cake_dry half)
    - **Validates: Requirements 7.8**

  - [x] 5.5 Author Levels 2 to 7 and complete the Level_Checker
    - Write `level-2.json` to `level-7.json` from the design Level plan with Reference_Solutions (and per-twist overrides where needed), tuned so each passes every `checkerCombos` combination
    - Extend `tools/check-levels.ts`: exactly 7 files, all combinations, reference cost within each budget, strictly increasing difficulty, clear failure messages naming Level, twist and reason, and the golden file `tests/golden/levels.json`
    - _Requirements: 10.1, 10.3, 10.4, 10.5, 10.6, 10.7_

  - [x] 5.6 Implement Passenger reactions
    - `replay/reactions.ts` pure function (cheer after arrival, worried while warn, seasick after 120 Ticks over `SEASICK_THETA`) and poses in `canvas/passengers.ts`
    - Edge-case test at the 120-Tick seasick boundary
    - _Requirements: 21.2, 21.3, 21.4, 21.5_

  - [x] 5.7 Write property test for worried reactions
    - **Property 5: Warning marks and worried pose** (reaction half)
    - **Validates: Requirements 5.9, 21.3**

  - [x] 5.8 Implement failure feedback
    - `replay/creak.ts` `creakSchedule`, creak animation, WebAudio creak sound in `audio.ts`, one plain-language reason message per Failure_Reason, fallen-passenger name and cell highlight, one fix tip per reason, design kept for Retry
    - Example tests for message and tip mapping
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6_

  - [x] 5.9 Write property test for the creak lead-in
    - **Property 26: Creak lead-in**
    - **Validates: Requirements 20.2**

  - [x] 5.10 Show traits, twist and bonus in the UI
    - Trait icons with one-line descriptions on Build, twist name and explanation on Start and Build, Bonus goal on Build
    - _Requirements: 6.7, 7.6, 7.7_

  - [x] 5.11 Checkpoint: full game content
    - Run `npm test` including the Level_Checker; ensure all tests pass. Ask the user if questions arise.

- [x] 6. Leaderboard, comments, safety, ghosts and awards
  - [x] 6.1 Implement public selection and the Daily_Leaderboard
    - `rules/select.ts` `selectPublic`; `services/leaderboard.ts` writes on-day Successes to `day:{day}:lb`; `GET /api/leaderboard` returns top 10 and own rank
    - Example test: a late Best_Result is not added
    - _Requirements: 13.1, 13.3, 13.4, 13.5, 13.6_

  - [x] 6.2 Write property test for public listings
    - **Property 23: Public listing selection**
    - **Validates: Requirements 13.3, 13.4, 13.6, 15.2, 15.3, 18.4, 24.2**

  - [x] 6.3 Implement Awards
    - `rules/awards.ts` `awardCandidateKey`; `services/awards.ts` transactional offer for Cheapest, Fastest and Fewest_Parts, holder lookup skipping removed entries
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7_

  - [x] 6.4 Write property test for Awards
    - **Property 22: Award reducer**
    - **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.7**

  - [x] 6.5 Implement the Name_Filter and boat naming
    - `rules/nameFilter.ts` (`normalizeName`, `checkName`, `defaultName`, bundled blocklist JSON); `POST /api/name`; name field on Build with rejection message
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6_

  - [x] 6.6 Write property test for the Name_Filter
    - **Property 25: Name filter**
    - **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6**

  - [x] 6.7 Implement username privacy
    - `rules/publicLabel.ts`, `services/players.ts` (opt-in default off, labels resolved at read time), `POST /api/settings`, toggle on Start
    - Integration test: changing the setting updates existing leaderboard labels
    - _Requirements: 18.6, 18.7, 18.8_

  - [x] 6.8 Write property test for username privacy
    - **Property 24: Username privacy**
    - **Validates: Requirements 15.5, 18.7**

  - [x] 6.9 Implement reporting and moderation
    - `POST /api/report` (once per reporter per entry), `services/moderation.ts` (`isModerator` via `getModPermissionsForSubreddit`, remove, dismiss), mod routes, `ModReview` screen, report buttons on others' entries
    - Integration tests: report idempotence, non-moderator gets 403, removed entry disappears from leaderboard, Awards and ghosts
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5_

  - [x] 6.10 Implement Ghost_Boats
    - `GET /api/ghosts` (403 before Success, up to 3 others, excluding own and removed) and `screens/Ghosts.tsx` with local replay, Boat_Name, Score, opt-in username and the "more appear as others finish" message
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6_

  - [x] 6.11 Implement Score_Comments
    - `services/comments.ts`: `ensureResultsThread` (claim, app comment, `distinguish(true)`), `POST /api/comment` requiring `confirm: true`, text from verified Best_Result, filtered name and day, `runAs: 'USER'` reply to the thread
    - Result screen: separate "Comment my result" button, preview and confirm, error toast
    - Integration tests with fakeReddit: reply goes to the thread as USER, thread created once, no post without confirm
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7_

  - [x] 6.12 Show the leaderboard and Awards in the Client
    - Leaderboard and rank on Result, three Award holders with Boat_Names and values on Start and Result
    - _Requirements: 13.3, 14.8_

  - [x] 6.13 Checkpoint: community and safety
    - Run `npm test`; ensure all tests pass. Ask the user if questions arise.

- [ ] 7. Optional community features
  - [ ]* 7.1 Add feature flags and the Parade
    - `src/shared/features.ts`; `GET /api/parade` (up to 10 from yesterday by rank, non-removed); Parade view on Start replaying designs in sequence with Boat_Names
    - _Requirements: 24.1, 24.2, 24.3_

  - [ ]* 7.2 Implement the weekly shared voyage
    - `services/community.ts` contribution with `hSetNX` per player per day and `incrBy` on `week:{isoWeek}:voyage`; `GET /api/voyage`; river-map progress on Start
    - _Requirements: 25.1, 25.2, 25.3_

  - [ ]* 7.3 Implement the passenger vote
    - `GET/POST /api/vote` with one transactional vote per player per day, counts shown after voting, winner added to the next day's config only when the Level_Checker has verified it
    - _Requirements: 26.1, 26.2, 26.3, 26.4_

  - [ ]* 7.4 Write property test for once-per-day contributions
    - **Property 28: Once-per-day community contributions**
    - **Validates: Requirements 25.1, 26.2**

- [x] 8. Polish and README
  - [x] 8.1 Complete accessibility and settings
    - Mute on every screen (persisted), reduced-motion from OS or toggle with fades, outcome still shown under reduced motion, first-visit and blocked-action Hints with dismissal memory, `aria-label` on icon buttons, 16 px body and 14 px minimum text
    - Example tests: contrast ratio of palette token pairs at least 4.5:1, labelled controls, dismissed Hints not repeated, mute persisted
    - _Requirements: 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10, 22.11_

  - [x] 8.2 Finish the paper-craft look and sound
    - Paper grain, jittered edges, layered shadows, splash and cheer sounds in WebAudio, steady 60 fps replay on a mid-range phone
    - _Requirements: 21.1, 21.2_

  - [x] 8.3 Add a viewport smoke test
    - Playwright check for no horizontal overflow at 360×640 and 430×932 on every screen
    - _Requirements: 22.1_

  - [x] 8.4 Write the README
    - How to play, setup, `npm test`, playtest steps and manual checklist (daily post, old post playable, comment flow, moderator flow), architecture overview, platform notes from 3.4, hackathon submission notes
    - _Requirements: 23.5_

  - [x] 8.5 Final checkpoint
    - Run `npm test`, type-check and lint; ensure all tests pass. Ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional. Group 7 is entirely optional, matching the "if time remains" request.
- Each task references requirements for traceability; property test tasks name the design's Correctness Properties.
- Task 3.4 needs the user to log in to Reddit and run the playtest, because it uses their account and test subreddit.
- Level tuning in 5.5 may change constants from 1.2; the golden file makes any such change visible in review.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "1.5"] },
    { "id": 3, "tasks": ["1.4", "1.6", "1.7"] },
    { "id": 4, "tasks": ["1.8", "1.10", "1.12"] },
    { "id": 5, "tasks": ["1.9", "1.11", "1.13"] },
    { "id": 6, "tasks": ["1.14"] },
    { "id": 7, "tasks": ["2.1", "2.2"] },
    { "id": 8, "tasks": ["2.3", "2.4"] },
    { "id": 9, "tasks": ["2.5"] },
    { "id": 10, "tasks": ["2.6"] },
    { "id": 11, "tasks": ["2.7"] },
    { "id": 12, "tasks": ["3.1", "3.2"] },
    { "id": 13, "tasks": ["3.3"] },
    { "id": 14, "tasks": ["3.4"] },
    { "id": 15, "tasks": ["3.5"] },
    { "id": 16, "tasks": ["4.1"] },
    { "id": 17, "tasks": ["4.2", "4.3"] },
    { "id": 18, "tasks": ["4.4", "4.5"] },
    { "id": 19, "tasks": ["4.6", "4.7"] },
    { "id": 20, "tasks": ["4.8", "4.9"] },
    { "id": 21, "tasks": ["4.10"] },
    { "id": 22, "tasks": ["5.1", "5.6"] },
    { "id": 23, "tasks": ["5.2", "5.3", "5.7"] },
    { "id": 24, "tasks": ["5.4", "5.5", "5.8"] },
    { "id": 25, "tasks": ["5.9", "5.10"] },
    { "id": 26, "tasks": ["5.11"] },
    { "id": 27, "tasks": ["6.1", "6.3"] },
    { "id": 28, "tasks": ["6.2", "6.4", "6.5"] },
    { "id": 29, "tasks": ["6.6", "6.7"] },
    { "id": 30, "tasks": ["6.8", "6.9"] },
    { "id": 31, "tasks": ["6.10"] },
    { "id": 32, "tasks": ["6.11"] },
    { "id": 33, "tasks": ["6.12"] },
    { "id": 34, "tasks": ["6.13"] },
    { "id": 35, "tasks": ["7.1"] },
    { "id": 36, "tasks": ["7.2"] },
    { "id": 37, "tasks": ["7.3"] },
    { "id": 38, "tasks": ["7.4"] },
    { "id": 39, "tasks": ["8.1"] },
    { "id": 40, "tasks": ["8.2", "8.4"] },
    { "id": 41, "tasks": ["8.3"] },
    { "id": 42, "tasks": ["8.5"] }
  ]
}
```
