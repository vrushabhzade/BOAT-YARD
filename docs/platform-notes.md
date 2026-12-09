# Boat Yard platform notes

Findings from the task 3.4 playtest and from the installed Devvit packages. Each item says how it was confirmed. Items marked **Unverified** have not been observed on Reddit yet. Confirm them with the Diagnostics panel (see "How to finish the checks") and update this file.

- Playtest date: 2026-12-09
- Test subreddit: r/boat_yard_dev (`dev.subreddit` in devvit.json)
- Packages: `@devvit/web`, `@devvit/start`, `@devvit/shared-types`, `@devvit/redis`, `@devvit/reddit`, `@devvit/cli` and `devvit` are all 0.15.7

## Playtest results

| Check | Result | How confirmed |
|---|---|---|
| `npm run login` | Worked | Reported by the user |
| `npm run dev` (`devvit playtest`) | Ran without blocking errors | Reported by the user; the playtest URL and log were not captured |
| Moderator menu item "Boat Yard: create Level 1 test post" | Worked on desktop | Reported by the user ("everything worked on desktop") |
| Level 1 on desktop | Loaded and played through Launch, Replay and Result | Reported by the user |
| Level 1 on mobile | Loaded and played in the Reddit app on Android | Reported by the user |
| Level 1 on iOS and on mobile web | **Unverified** | Not tested |
| No horizontal scrolling at phone width (Req 22.1) | No problem reported on desktop or Android | The user reported no issues. The exact viewport width was not measured; task 8.3 adds an automated check. |
| Splash line "Level 1 · {day}" from client `context.postData` | Covered by "everything worked on desktop", not reported on its own | Treat as likely, not confirmed |

The user's report did not say which outcome the reference raft got (Success is expected). The Level_Checker test already proves that outcome locally.

## Platform APIs

### postData on the Server and the Client

- **Server:** `context.postData` from `@devvit/web/server`. Its type is `PostData | undefined`, where `PostData = JsonObject` (`@devvit/shared-types/shared/baseContext.d.ts`). The platform sends it in the `devvit-post-data` request header (`Header.PostData`). `src/server/index.ts` now passes it to the request context for the diagnostics only.
- **Client:** `context.postData` from `@devvit/web/client`. It has the same type, and the docs comment says it is set by `submitCustomPost({ postData })`. At runtime, `context` is `globalThis.devvit?.context`, so it is `undefined` outside Reddit even though its declared type is `Context`. Code that reads it must allow for that.
- **Observed on Reddit:** **Unverified** beyond the splash line above.
- **Impact on the design:** none. The Server keeps reading the PuzzleConfig from `post:{postId}:config` in Redis (Req 9.5). Post data is only a display hint on the Client.

### Current user

- `reddit.getCurrentUsername(): Promise<string | undefined>` and `reddit.getCurrentUser(): Promise<User | undefined>` exist in `@devvit/reddit` 0.15.7.
- The request context also has `context.username` and `context.userId` (`T2 | undefined`) on both the Server and the Client. This could save a Reddit API call when the services store `username` (task 6.7).
- **Observed on Reddit:** **Unverified**. The Diagnostics panel reports `context.username`, `getCurrentUsername()` and `getCurrentUser()` side by side.

### localStorage in the web view

- **Observed on Reddit:** **Unverified**. The game ran on desktop and Android with the design save in place, and `src/client/storage.ts` falls back to memory if localStorage throws. So a working game does not prove that data persists across reloads.
- The Diagnostics panel's `localStorage` section reads the raw store, bypassing the memory fallback. `previous` holds the timestamp from the last time the panel was opened in an earlier page load, so a non-null `previous` after a reload means data persisted. `savedDesignRestored` tells whether the saved raft design came back.

### Sticky (distinguish) as the app account

- `Comment.distinguish(makeSticky?: boolean)` and `Comment.delete()` exist in `@devvit/reddit` 0.15.7.
- `reddit.submitComment({ id, text })` without `runAs` posts as the app account. The Results_Thread (task 6.11) relies on that account being allowed to sticky its own comment on the app's own post.
- **Observed on Reddit:** **Unverified**. The panel's "Run sticky comment test" posts one app comment on the test post, calls `distinguish(true)`, reports success or the error, then deletes the comment.
- **Impact if it fails:** the design already handles it. The thread stays unstickied and the error is logged ("Results_Thread sticky fails" in the design Error Handling table).
- **Task 6.11:** `src/server/services/comments.ts` creates the thread on the first confirmed Score_Comment, logs "Stickying the Results_Thread failed; it stays unstickied" as a warning when `distinguish(true)` throws, and still replies to the unstickied thread. Score_Comments use `runAs: 'USER'`; during playtest they post from the app account unless the app owner taps the button (Devvit user-actions docs).

### Redis transaction conflicts (`exec`)

- Source of `@devvit/redis` 0.15.7 (`RedisClient.js`, `TxClient.exec`): `exec` builds an array with one entry per reply in the server response. It never returns `null` itself. If a watched key changed, the reply list is empty, so `exec` returns `[]`. It can also throw if the plugin call fails.
- `src/server/redis/tx.ts` already treats `null`, an array shorter than the number of queued commands, and a thrown error as "not committed". The fake Redis defaults to the `[]` behaviour.
- **Observed on Reddit:** **Unverified**. The panel's "Run Redis exec probe" runs one transaction with no conflict and one where the watched key is changed through the plain client first. For each one it reports what `exec` returned, the final value of the key (`'outside'` means the conflicting transaction did not commit), and whether `tx.ts` would count it as committed. If `txTreatsConflictAsCommitted` is ever `true`, `tx.ts` needs a fix before task 4.3.

### Daily post creation (task 4.3)

The task 3.3 menu item "Boat Yard: create Level 1 test post" was replaced by "Create today's Boat Yard post" (`/internal/menu/create-post`). It, the `daily-post` cron task (`/internal/scheduler/daily-post`, `0 0 * * *`) and the `onAppInstall` trigger all call `ensureDailyPost` in `src/server/services/posts.ts`.

- `TaskResponse` in `@devvit/scheduler` 0.15.7 is `{}`. The route answers `{ status: 'ok', result, postId }` with 200, like the docs example, and `{ status: 'error' }` with 500 on failure.
- **Unverified:** that `context.subredditName` is set on scheduler and trigger requests. Without it the routes log "no subreddit in the request context" and create nothing.
- **Unverified:** whether Reddit shows the menu toast when the endpoint answers 500. The success and "already exists" responses use 200.
- **Unverified:** that the install trigger creates the post on a fresh install. It always answers 200 and logs failures.

## Temporary diagnostics (moderators only)

The user chose to keep these in place so the checks above can be finished. Remove them in task 3.5, or in task 4.x once this file is updated:

- `src/server/routes/diag.ts`, mounted at `/api/diag` in `src/server/routes/api.ts`
  - `GET /api/diag`: Server context (including `postData`), `getCurrentUsername()`, `getCurrentUser()`, moderator permissions, and whether the Redis config exists
  - `POST /api/diag/exec-probe`: the exec conflict probe. It uses the key `diag:exec-probe:{userId}` and deletes it afterwards.
  - `POST /api/diag/distinguish`: the sticky test. It posts one app comment and deletes it.
  - Every route checks `getUserById(userId)` and then `getModPermissionsForSubreddit` for the `all` or `posts` permission. Otherwise it returns 401 or 403.
- `src/shared/diag.ts` (zod response schemas), `src/client/diag.ts`, `src/client/screens/Diagnostics.tsx`, the `diagnostics` prop in `src/client/App.tsx`
- The `postData`, `username` and `appVersion` fields in `RequestContext` (`src/server/deps.ts`, `src/server/index.ts`)
- Tests: `tests/server/diag.test.ts`, `tests/client/diag.test.tsx`
- Kept after removal: `CommentRef.delete` in `src/server/ports.ts` and the fake. Moderator removal flows can use it.

## How to finish the checks

1. Run `npm run dev` and open the test post on desktop as a moderator.
2. Tap **Diagnostics** (bottom right), then **Run Redis exec probe** and **Run sticky comment test**.
3. Tap **Copy JSON** and paste the result into the chat, or into this file.
4. Reload the post, open **Diagnostics** again and check `localStorage.previous`. Optionally, repeat on the Android app.
