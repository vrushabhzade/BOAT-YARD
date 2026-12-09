# ⛵ Boat Yard

> **A daily paper-craft raft-building puzzle built for Reddit on [Devvit Web](https://developers.reddit.com/).**

Every UTC day, **Boat Yard** posts a fresh river crossing directly to your subreddit. Players engineer a raft from planks, barrels, and sails on an 8×4 grid, load animal passengers with distinct traits, hit **Launch!**, and watch their creation brave wind gusts, rapids, and floating logs in a deterministic 60 Hz paper-craft physics simulation.

Retries are unlimited. Every winning run is re-simulated and verified by the server before updating personal bests, daily streaks, leaderboards, awards, and replayable **Ghost Boats**.

- **Zero external APIs or AI services** — runs 100% inside Reddit via Devvit Redis, the Devvit Scheduler, and the Reddit API.
- **Cross-platform deterministic physics** — pure integer fixed-point simulation with a committed 4096-entry sine table so V8 (server) and JavaScriptCore (iOS) always agree.
- **Privacy & safety built in** — Reddit usernames are hidden behind anonymous `Rafter #XXXX` tags by default (opt-in toggle on Start), boat names pass a normalized profanity filter, and moderators have a built-in review queue.

---

## Table of Contents

- [How to Play](#how-to-play)
- [Daily Rotation & Community Features](#daily-rotation--community-features)
- [Architecture](#architecture)
- [Getting Started](#getting-started)
- [Commands & Testing](#commands--testing)
- [Deployment & Subreddit Setup](#deployment--subreddit-setup)
- [Engineering Highlights](#engineering-highlights)
- [Platform Notes & Release Checklist](#platform-notes--release-checklist)
- [License](#license)

---

## How to Play

1. **Open today's post** and tap **Play** on the inline splash card to launch the expanded game view.
2. **Build your raft** on the **8 × 4** grid within the day's budget:
   - All parts must connect edge-to-edge (single connected component).
   - **Sails** require a plank or another sail directly beneath them.
   - **Passengers** (and the optional bonus cake) board onto empty cells directly above a plank. At least one passenger must board.

| Part   | Cost | Weight | Buoyancy | Role                                                                |
| ------ | ---- | ------ | -------- | ------------------------------------------------------------------- |
| **Plank**  | 3    | 4      | 6        | Decking — passengers and sails stand on planks                      |
| **Barrel** | 8    | 3      | 20       | High buoyancy — keeps heavy loads afloat                            |
| **Sail**   | 6    | 2      | 0        | Adds forward thrust from wind + tipping torque                      |

3. **Know your passengers:**

| Passenger    | Weight | Trait        | Behavior                                                                 |
| ------------ | ------ | ------------ | ------------------------------------------------------------------------ |
| **Bunny**    | 4      | Steady       | Reliable traveler; holds steady up to moderate tilt                      |
| **Frog**     | 4      | Steady       | Extra-grippy feet for bumpy waves                                        |
| **Duck**     | 2      | Wandering    | Light, but hops to an adjacent free plank every few seconds              |
| **Cat**      | 4      | Spray-shy    | Soaks up spray on outer columns or near the waterline and leaps if soaked |
| **Elephant** | 16     | Heavy        | 4× the weight of a bunny — pack extra barrels underneath                 |

4. **Launch & Replay:**
   - Watch the 60 fps paper-craft voyage unfold (or tap **Skip** anytime).
   - A failed crossing reports **one** clear reason — *sank*, *tipped over*, *passenger fell*, or *out of time* — along with a targeted fix tip. **Retry** returns directly to your raft so you can iterate fast.
5. **Scoring:**
   - Ranked by **passengers delivered** first, then **money saved** (`budget - partCost`).
   - Optional bonus goals (*Keep the cake dry*, *Full house*, *Speedy*) add extra challenge without altering leaderboard score.

---

## Daily Rotation & Community Features

- **7 Weekday Levels:** Monday starts at **Level 1 (Calm Creek)** and difficulty climbs through Sunday's **Level 7 (Grand Delta)**.
- **4 Daily Twists & 3 Bonus Goals:** Twists (*Wind*, *Rapids*, *Logs*, *Low budget*) and bonus goals rotate by ISO week so the same weekday level plays differently each week.
- **Daily Streaks:** Consecutive UTC days with at least one verified win on that day's post.
- **Daily Awards:** Live titles for **Cheapest**, **Fastest**, and **Fewest parts** winning rafts.
- **Ghost Boats:** Unlock after your first win on a post to replay up to 3 other players' winning rafts locally.
- **Opt-In Score Comments:** Share your verified best run as a reply to the post's results thread (explicit preview + confirmation required).
- **Archive Playability:** Past daily posts remain playable anytime for personal bests without affecting today's leaderboard, awards, or streak.

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["Client (React 19 + Tailwind CSS 4 + Canvas)"]
    Splash["splash.html\nInline Feed Card"] -->|requestExpandedMode| Game["game.html\nStart · Build · Replay · Result"]
    Game -->|Local 60Hz Replay| SimC["src/shared/sim & rules"]
  end

  subgraph Server["Server (Hono on Devvit Web)"]
    API["/api/* Routes\ninit · submit · leaderboard · ghosts\nname · settings · comment · report · mod"]
    Internal["/internal/* Routes\ndaily-post cron · mod menu · onAppInstall"]
    SimS["src/shared/sim & rules\nAuthoritative Re-Simulation"]
    API --> SimS
  end

  subgraph Platform["Devvit Platform"]
    Redis[("Devvit Redis\nTransactional Keys")]
    Reddit["Reddit API\nsubmitCustomPost · submitComment"]
    Sched["Scheduler (0 0 * * *)"]
  end

  Game -->|HTTPS JSON| API
  API --> Redis
  API --> Reddit
  Internal --> Redis
  Internal --> Reddit
  Sched --> Internal
```

```text
src/
  shared/               Deterministic engine & schemas shared by client and server
    sim/                Integer fixed-point physics, traits, twists, outcomes, simulate
    rules/              Validation, placement, scoring, streaks, rotation, awards, name filter
    levels/             level-1.json … level-7.json, zod schema, canonical levelHash
    api.ts              Shared zod request/response schemas
  client/               React 19 web view
    splash.tsx          Lightweight inline feed entry (no heavy sim/zod deps)
    game.tsx, App.tsx   Screen state machine: Start → Build → Replay → Result (+ Ghosts, ModReview)
    canvas/             Paper-craft renderer (river, waves, raft, passengers, layout)
    replay/             60 fps frame player, passenger reactions, creak lead-in, sound cues
    audio.ts            Offline WebAudio synthesizer (creak, splash, cheer)
  server/               Hono serverless app on Devvit Web
    index.ts, app.ts    Server entry & router wiring
    routes/             Player API, leaderboard, moderation, menu, scheduler, triggers
    services/           Idempotent daily posts, verification, streaks, awards, ghosts, comments
    redis/              Typed key builders & optimistic watch/multi/exec retry helper
tools/check-levels.ts   Validates all 7 levels across every rotation twist & bonus
tests/                  91 Vitest unit, property (fast-check), integration, and smoke test files
e2e/                    Playwright mobile viewport smoke tests (360×640 & 430×932)
```

---

## Getting Started

### Prerequisites

- **Node.js `>= 24.0.0`** (`.nvmrc` pins `24.18.0`)
- A Reddit account enrolled in [Reddit for Developers](https://developers.reddit.com/)

### Install & Authenticate

```sh
npm install
npm run login        # Authenticates via devvit login
```

Set your playtest subreddit in [`devvit.json`](devvit.json) under `dev.subreddit` (a subreddit you moderate).

---

## Commands & Testing

| Command                   | Purpose                                                                           |
| ------------------------- | --------------------------------------------------------------------------------- |
| `npm test`                | Runs the full Vitest suite (91 files, 988 unit/property/integration/smoke tests)  |
| `npm test -- <file>`      | Runs matching Vitest test files only                                              |
| `npm run check:levels`    | Runs `Level_Checker` across all 7 levels and rotation combinations                |
| `npm run test:e2e`        | Builds the client and runs Playwright overflow checks at `360×640` and `430×932`  |
| `npm run test:types`      | Type-checks all TypeScript project references (`tsc --build`)                     |
| `npm run lint`            | Runs ESLint over `src/**/*.{ts,tsx}` (including simulation determinism rules)     |
| `npm run build`           | Bundles client (`dist/client`) and server (`dist/server`) via Vite                |
| `npm run dev`             | Starts a live `devvit playtest` session on your dev subreddit                     |
| `npm run deploy`          | Runs `test:types` + `lint`, then uploads to Devvit (`devvit upload`)              |
| `npm run launch`          | Runs `deploy`, then submits for App Directory review (`devvit publish`)           |
| `npm run gen:sine`        | Regenerates the committed integer sine lookup table                               |
| `npm run prettier`        | Formats the repository with Prettier                                              |

> First-time Playwright users: run `npx playwright install chromium` once before `npm run test:e2e`.

---

## Deployment & Subreddit Setup

1. **Upload:** Run `npm run deploy` to type-check, lint, build, and upload a new version to Devvit.
2. **Install on a subreddit you moderate:**
   ```sh
   npx devvit install <subreddit>
   ```
   On install, the `onAppInstall` trigger immediately creates today's puzzle post. You can also trigger it manually from the subreddit moderator menu (**Create today's Boat Yard post**), and the `daily-post` cron (`0 0 * * *`) automatically posts each new puzzle at midnight UTC.
3. **Stream live logs:**
   ```sh
   npx devvit logs <subreddit>
   ```
4. **Publish publicly:** Run `npm run launch` when ready to submit to the Reddit App Directory.

---

## Engineering Highlights

- **Deterministic Fixed-Point Simulation:** All coordinates use micro-cells (`1_000_000` per cell) and integer math (`Math.trunc` + a committed 4096-entry sine table). An ESLint rule on `src/shared/sim/**` bans `Math.random`, `Math.sin`, `Date`, `performance`, `window`, and `fetch`, and a smoke test guarantees no external physics engine is bundled.
- **Authoritative Server Verification:** `POST /api/submit` ignores client-supplied puzzle configs and scores, loads the post's config from Redis, rate-limits at 30 requests per 60 seconds, validates the raft, and re-runs the exact simulation on the server.
- **Idempotent Daily Posts & Safe Concurrency:** `ensureDailyPost` claims `day:{YYYY-MM-DD}:post` in a Redis `watch`/`multi`/`exec` transaction with TTL fallback before calling `reddit.submitCustomPost`, guaranteeing at most one post per day across triggers, cron runs, and manual moderator menu clicks.
- **Accessibility & Mobile-First Craft:** 44 px+ touch targets, 16 px body text (`>= 14 px` minimum), `aria-label` coverage on controls, persisted mute and reduced-motion toggles on every screen, and zero horizontal overflow verified via Playwright.

---

## Platform Notes & Release Checklist

See [`docs/platform-notes.md`](docs/platform-notes.md) for Devvit 0.15.7 behavior notes and moderator diagnostics details.

<details>
<summary><strong>Manual pre-release QA checklist (desktop &amp; Reddit mobile app)</strong></summary>

- **Daily post:** Menu item creates one post titled `Boat Yard · YYYY-MM-DD · Level N: Title`; running it again reports it already exists; splash view shows `Level N · YYYY-MM-DD` and **Play** opens `game.html`; `daily-post` scheduler creates the next UTC day's post after `00:00 UTC`.
- **Archive posts:** Opening an older post loads that day's level, twist, and budget; wins update personal best for that post without altering streak, today's leaderboard, or awards.
- **Score comments:** **Comment my result** appears only after a saved best; **Cancel** posts nothing; **Post comment** creates or replies to the post's results thread.
- **Moderation & privacy:** Reporting is idempotent per user; **Moderator review** returns `403` for non-mods; **Remove** hides entries from leaderboard, awards, and ghosts; **Show my Reddit username on leaderboards** defaults to off and updates existing labels live.
- **Offline / logged-out resilience:** Logged-out users play locally with a clear login hint; drafts persist per post across reloads.

</details>

---

## License

Licensed under the **BSD-3-Clause** License. See [LICENSE](LICENSE).
