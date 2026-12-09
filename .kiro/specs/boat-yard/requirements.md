# Requirements Document

## Introduction

Boat Yard is a daily raft-building puzzle that runs as a Reddit interactive post on Devvit Web. Each day a new post presents one Level: a river crossing with a Budget, a set of animal Passengers, one Daily_Twist and an optional Bonus goal. The player builds a raft on an 8x4 side-view Grid from planks, barrels and sails, loads Passengers, presses "Launch!" and watches a deterministic Simulation try to carry the raft to the Far_Dock. Launches are unlimited. The Server re-runs every submitted design to verify scores before saving Best_Results, Streaks, the Daily_Leaderboard and Awards.

The project starts from the `reddit/devvit-template-react` template (React, Vite, Hono, TypeScript) and uses Devvit Redis, the Devvit Scheduler and an HTML canvas. It uses no external APIs and no AI features.

Assumptions taken for open questions (change them during review if needed):

- Day-to-level mapping uses a weekly cycle: Monday maps to Level 1 (easiest) through Sunday to Level 7 (hardest), and the Daily_Twist and Bonus rotate by ISO week so repeated Levels play differently.
- Passengers are optional cargo: each Level offers a fixed roster at the start dock, the player loads at least one, and a successful Voyage delivers every loaded Passenger. Any failure delivers zero.
- A Streak counts consecutive UTC days on which the player completed at least one successful Voyage on that day's Daily_Post.
- Runs submitted to a Daily_Post after its Puzzle_Day has ended update the player's personal Best_Result for that post but do not enter that day's Daily_Leaderboard, Awards or Streak.
- Redis data in Devvit is stored separately per subreddit installation, so leaderboards, Streaks and Awards are scoped to the subreddit where the app is installed.

## Glossary

- **Boat_Yard**: The complete Devvit Web app, consisting of the Client and the Server.
- **Client**: The React and canvas web view that runs inside the Reddit interactive post.
- **Server**: The Hono backend that runs on Devvit Web and accesses Devvit Redis, the Devvit Scheduler and the Reddit API.
- **Simulation**: The shared, deterministic, fixed-step TypeScript module that advances a Voyage tick by tick without a third-party physics engine. The Client and the Server run the same code.
- **Tick**: One fixed Simulation step of 1/60 of a simulated second.
- **Level**: A handmade JSON definition containing the river layout, Budget, Passenger roster, Daily_Twist parameters, Bonus goal, tilt limit and Tick limit.
- **Level_Checker**: A build-time and test-time tool that validates every Level file and proves each Level is winnable.
- **Reference_Solution**: A Raft_Design stored with a Level that the Level_Checker runs through the Simulation to prove the Level is winnable. Each Level stores one default Reference_Solution and may store one override per Daily_Twist.
- **Cake**: An optional Bonus cargo item that the player places using the Passenger placement rule. The Cake adds weight and tracks wetness, but it is not a Passenger and never counts toward Passengers delivered.
- **Puzzle_Day**: A UTC calendar date, from 00:00:00 UTC to 23:59:59 UTC, identified in the form YYYY-MM-DD.
- **Daily_Post**: The Reddit custom post created for one Puzzle_Day, carrying that day's Puzzle_Config in its post data.
- **Puzzle_Config**: The resolved puzzle for one Puzzle_Day: the Level identifier, the Daily_Twist, the Bonus goal and the effective Budget.
- **Grid**: The 8-column by 4-row side-view build area. Row 0 is the waterline row and row 3 is the top row.
- **Part**: A buildable piece placed in one Grid cell. The Part types are Plank, Barrel and Sail.
- **Plank**: A low-cost Part that supports a Passenger standing in the cell directly above it.
- **Barrel**: A Part with high buoyancy.
- **Sail**: A Part that increases forward speed and increases tipping torque from wind.
- **Raft_Design**: The set of Parts with their Grid cells, the set of loaded Passengers with their Grid cells, and the Boat_Name.
- **Passenger**: An animal placed on the raft. Each Passenger has a weight and may have a Trait.
- **Trait**: A Passenger behaviour rule. The Traits are Heavy (elephant), Spray_Shy (cat) and Wandering (duck).
- **Daily_Twist**: The single river modifier for a Puzzle_Day. The Daily_Twists are Wind, Rapids, Logs and Low_Budget.
- **Bonus**: An optional per-day goal, such as keeping the cake dry, that does not affect Score.
- **Budget**: The maximum total Part cost allowed for a Raft_Design on a Puzzle_Day.
- **Launch**: The player action that submits the current Raft_Design to the Simulation.
- **Voyage**: One complete Simulation run of a Raft_Design from the start dock until Success or Failure.
- **Far_Dock**: The horizontal finish position in a Level.
- **Success**: The Voyage outcome in which the raft reaches the Far_Dock with every loaded Passenger aboard.
- **Failure**: The Voyage outcome caused by exactly one Failure_Reason.
- **Failure_Reason**: One of Sank, Tipped_Over, Passenger_Fell or Out_Of_Time.
- **Warning_State**: The Simulation state in which submersion or tilt is at or above 75% of its failure threshold.
- **Run_Result**: The output of a Voyage: outcome, Failure_Reason if any, Tick of failure or arrival, Passengers delivered, Part cost, Money_Saved, Part count, Bonus achieved flag and the event timeline used by the Replay.
- **Money_Saved**: The Budget minus the total Part cost of the Raft_Design.
- **Score**: The ordered pair (Passengers delivered, Money_Saved). A higher Passengers delivered count ranks higher; when equal, a higher Money_Saved ranks higher.
- **Best_Result**: A player's highest-ranked verified Run_Result and its Raft_Design for one Daily_Post.
- **Streak**: The count of consecutive Puzzle_Days, ending on the current or previous Puzzle_Day, on which the player achieved at least one verified Success on that day's Daily_Post during that Puzzle_Day.
- **Daily_Leaderboard**: The ranking of players' Best_Results for one Puzzle_Day, ordered by Score.
- **Award**: A daily title given to one verified Success: Cheapest (lowest Part cost), Fastest (fewest Ticks to the Far_Dock) or Fewest_Parts (lowest Part count).
- **Ghost_Boat**: Another player's successful Raft_Design shown to a player for viewing and replay.
- **Boat_Name**: A player-chosen name for a Raft_Design.
- **Name_Filter**: The Server component that rejects Boat_Names containing blocked words, links or disallowed characters.
- **Replay**: The Client's animated playback of a Run_Result on the canvas.
- **Score_Comment**: A Reddit comment describing a player's result, posted on the player's behalf.
- **Results_Thread**: The single stickied comment on a Daily_Post, created by the app account, under which Score_Comments are posted as replies.
- **Moderator**: A Reddit user with moderator permissions in the subreddit where Boat_Yard is installed.
- **Display_Name_Opt_In**: A per-player setting that allows the player's Reddit username to appear publicly. When it is off, the player appears under an anonymous label.
- **Hint**: A short contextual message that explains the next useful action or the cause of a blocked action.

## Requirements

### Requirement 1: Raft Building Grid

**User Story:** As a player, I want to place and remove Parts on a grid, so that I can design a raft for today's river.

#### Acceptance Criteria

1. THE Client SHALL display the Grid as 8 columns by 4 rows in a 2D side view.
2. WHEN the player selects a Part type and taps an empty Grid cell, THE Client SHALL place one Part of that type in that cell.
3. WHEN the player taps a Grid cell that contains a Part, THE Client SHALL remove that Part and any Passenger standing on it, and return the Passenger to the start dock.
4. THE Client SHALL display the running total Part cost and the remaining Budget at all times on the Build screen.
5. IF a placement would raise the total Part cost above the Budget, THEN THE Client SHALL reject the placement and show a Hint stating the amount by which the Budget would be exceeded.
6. THE Simulation SHALL treat two Parts as connected when their cells share an edge.
7. IF the Raft_Design contains Parts that do not all form one connected group, THEN THE Client SHALL disable Launch and highlight the disconnected Parts.
8. IF a Sail is placed in a cell whose directly lower cell contains neither a Plank nor a Sail, THEN THE Client SHALL reject the placement and show a Hint that a Sail needs a Plank or Sail beneath it.
9. IF the Raft_Design contains no Parts, THEN THE Client SHALL disable Launch.
10. WHEN the player taps the clear control and confirms, THE Client SHALL remove all Parts and return all Passengers to the start dock.

### Requirement 2: Part Properties

**User Story:** As a player, I want each Part to behave differently, so that choosing Parts is a meaningful trade-off.

#### Acceptance Criteria

1. THE Simulation SHALL assign each Part type a fixed cost, weight and buoyancy defined in one shared constants table.
2. THE Simulation SHALL define the Plank cost as the lowest cost of all Part types.
3. THE Simulation SHALL define the Barrel buoyancy as the highest buoyancy of all Part types.
4. THE Simulation SHALL add forward thrust for each Sail in proportion to the current wind strength.
5. THE Simulation SHALL add tipping torque for each Sail in proportion to the current wind strength and the Sail's height above the waterline row.
6. THE Client SHALL display the cost, weight and buoyancy of the selected Part type on the Build screen.

### Requirement 3: Passenger Loading

**User Story:** As a player, I want to choose which Passengers to carry and where they stand, so that I can balance risk against Score.

#### Acceptance Criteria

1. THE Client SHALL display the Level's Passenger roster at the start dock on the Build screen.
2. WHEN the player drags or taps a Passenger onto an empty cell whose directly lower cell contains a Plank, THE Client SHALL place that Passenger in that cell.
3. IF the player places a Passenger in a cell whose directly lower cell does not contain a Plank, THEN THE Client SHALL reject the placement and show a Hint that Passengers stand on Planks.
4. WHEN the player taps a placed Passenger, THE Client SHALL return that Passenger to the start dock.
5. IF the Raft_Design contains zero Passengers, THEN THE Client SHALL disable Launch and show a Hint that at least one Passenger must board.
6. THE Simulation SHALL include every loaded Passenger's weight in the raft's total weight and centre of mass.

### Requirement 4: Deterministic Simulation

**User Story:** As a player, I want the raft to behave consistently, so that I can learn from each Launch and trust my Score.

#### Acceptance Criteria

1. THE Simulation SHALL advance in fixed Ticks of 1/60 of a simulated second, independent of the display frame rate.
2. THE Simulation SHALL compute buoyant force from the submerged portion of each Part and compare it with the total weight of Parts and Passengers to determine vertical motion.
3. THE Simulation SHALL compute the raft's centre of mass from all Parts and Passengers and derive tilt torque from the horizontal offset between the centre of mass and the centre of buoyancy.
4. THE Simulation SHALL apply wave motion and wind force as deterministic functions of the Tick number and the Puzzle_Config.
5. THE Simulation SHALL use only integer or fixed-point arithmetic, or floating-point operations whose results are identical across JavaScript engines, so that equal inputs produce equal outputs on the Client and the Server.
6. WHEN the Simulation is run twice with the same Raft_Design and Puzzle_Config, THE Simulation SHALL produce identical Run_Results.
7. THE Simulation SHALL run without access to wall-clock time, random number sources other than a seed derived from the Puzzle_Config, or browser and server APIs.
8. THE Simulation SHALL complete a full Voyage for any valid Raft_Design within the Level's Tick limit.
9. THE Boat_Yard SHALL implement the Simulation without any third-party physics engine.

### Requirement 5: Voyage Outcomes

**User Story:** As a player, I want clear rules for winning and losing, so that I know what to fix.

#### Acceptance Criteria

1. WHEN the raft's leading edge reaches the Far_Dock with every loaded Passenger aboard, THE Simulation SHALL end the Voyage with Success.
2. IF the raft's submersion exceeds the sinking threshold, THEN THE Simulation SHALL end the Voyage with Failure_Reason Sank.
3. IF the raft's tilt angle exceeds the Level's tilt limit, THEN THE Simulation SHALL end the Voyage with Failure_Reason Tipped_Over.
4. IF a Passenger leaves the raft, THEN THE Simulation SHALL end the Voyage with Failure_Reason Passenger_Fell and record which Passenger fell.
5. IF the Voyage reaches the Level's Tick limit without Success, THEN THE Simulation SHALL end the Voyage with Failure_Reason Out_Of_Time.
6. IF more than one failure condition becomes true in the same Tick, THEN THE Simulation SHALL report exactly one Failure_Reason using the priority order Sank, Tipped_Over, Passenger_Fell, Out_Of_Time.
7. WHEN a Voyage ends with Success, THE Simulation SHALL record Passengers delivered as the number of loaded Passengers.
8. WHEN a Voyage ends with Failure, THE Simulation SHALL record Passengers delivered as zero.
9. WHILE the raft is in Warning_State, THE Simulation SHALL mark each such Tick in the Run_Result timeline.

### Requirement 6: Passenger Traits

**User Story:** As a player, I want Passengers with distinct personalities, so that each Level poses a different balancing puzzle.

#### Acceptance Criteria

1. THE Simulation SHALL give a Passenger with the Heavy Trait a weight at least three times the weight of a Passenger without a Trait.
2. WHILE a Passenger with the Spray_Shy Trait occupies a cell in an outermost Grid column or in the row directly above the waterline row, THE Simulation SHALL increase that Passenger's wetness each Tick by an amount proportional to the current wave height.
3. IF a Spray_Shy Passenger's wetness reaches its panic threshold, THEN THE Simulation SHALL make that Passenger leap off the raft.
4. THE Simulation SHALL move each Passenger with the Wandering Trait to an adjacent Plank-supported empty cell on a fixed, deterministic Tick interval defined in the Level.
5. IF a Wandering Passenger has no adjacent Plank-supported empty cell, THEN THE Simulation SHALL keep that Passenger in its current cell.
6. WHEN a Wandering Passenger moves, THE Simulation SHALL recompute the raft's centre of mass in the same Tick.
7. THE Client SHALL show each Passenger's Trait with an icon and a one-line description on the Build screen.

### Requirement 7: Daily Twist and Bonus

**User Story:** As a player, I want each day to feel different, so that I come back daily.

#### Acceptance Criteria

1. THE Server SHALL assign exactly one Daily_Twist to each Puzzle_Config.
2. WHERE the Daily_Twist is Wind, THE Simulation SHALL apply a wind force whose strength and direction follow the gust schedule in the Puzzle_Config.
3. WHERE the Daily_Twist is Rapids, THE Simulation SHALL apply larger wave amplitude and a stronger current within the river segments marked as rapids in the Level.
4. WHERE the Daily_Twist is Logs, THE Simulation SHALL spawn floating logs at the Tick and position values in the Puzzle_Config and apply an impulse to the raft on contact.
5. WHERE the Daily_Twist is Low_Budget, THE Server SHALL set the Puzzle_Config Budget to the Level's low-budget value.
6. THE Client SHALL display the Daily_Twist name and a one-line explanation on the Start screen and the Build screen.
7. WHERE the Puzzle_Config includes a Bonus goal, THE Client SHALL display the Bonus goal on the Build screen.
8. WHERE the Bonus goal is keeping the cake dry, THE Simulation SHALL mark the Bonus achieved only if the cake's wetness stays below its threshold for the whole Voyage and the Voyage ends with Success.
9. THE Simulation SHALL exclude the Bonus from the Score.

### Requirement 8: Scoring and Unlimited Launches

**User Story:** As a player, I want to retry as often as I like and keep my best result, so that experimenting is never punished.

#### Acceptance Criteria

1. THE Boat_Yard SHALL allow an unlimited number of Launches per player per Daily_Post.
2. THE Simulation SHALL compute Money_Saved as the Budget minus the total Part cost.
3. THE Boat_Yard SHALL rank Run_Results first by Passengers delivered, descending, then by Money_Saved, descending.
4. WHEN a verified Run_Result ranks strictly higher than the player's stored Best_Result for that Daily_Post, THE Server SHALL replace the Best_Result with the new Run_Result and its Raft_Design.
5. WHEN a verified Run_Result does not rank strictly higher than the stored Best_Result, THE Server SHALL keep the stored Best_Result unchanged.
6. THE Client SHALL display the player's Best_Result for the current Daily_Post on the Start screen and the Result screen.

### Requirement 9: Server Verification

**User Story:** As a player, I want scores to be fair, so that the leaderboard reflects real designs.

#### Acceptance Criteria

1. WHEN the Client submits a Raft_Design for a Daily_Post, THE Server SHALL validate the Raft_Design against the Grid size, Part types, connection rules, Sail support rule, Passenger roster, Passenger placement rule and Budget of that Daily_Post's Puzzle_Config.
2. IF the submitted Raft_Design fails validation, THEN THE Server SHALL reject the submission with an error code naming the failed rule and SHALL store nothing.
3. WHEN a submitted Raft_Design passes validation, THE Server SHALL run the Simulation on it with the Daily_Post's Puzzle_Config and use only the Server-computed Run_Result for storage.
4. IF the Client-reported Run_Result differs from the Server-computed Run_Result, THEN THE Server SHALL store the Server-computed Run_Result and log the mismatch.
5. THE Server SHALL read the Puzzle_Config from the Daily_Post's stored data and SHALL ignore any Puzzle_Config values sent by the Client.
6. IF a request to a player-data endpoint has no logged-in Reddit user, THEN THE Server SHALL reject the request without storing data.
7. IF a player submits more than 30 Raft_Designs within 60 seconds, THEN THE Server SHALL reject further submissions from that player for the rest of that 60-second window.

### Requirement 10: Levels and Level Checker

**User Story:** As the developer, I want handmade Levels that are proven winnable, so that every daily puzzle is fair.

#### Acceptance Criteria

1. THE Boat_Yard SHALL include exactly 7 handmade Level JSON files numbered 1 to 7.
2. THE Level_Checker SHALL validate each Level file against the Level JSON schema and report every schema violation with the file name and field path.
3. THE Level_Checker SHALL run the applicable Reference_Solution of each Level through the Simulation under every Daily_Twist and Bonus combination that the rotation can assign to that Level, using the Daily_Twist override when one exists and the default Reference_Solution otherwise.
4. IF any Reference_Solution does not end with Success under any assigned combination, THEN THE Level_Checker SHALL fail with the Level number, Daily_Twist and Failure_Reason.
5. THE Level_Checker SHALL verify that each Reference_Solution's Part cost does not exceed the Budget of each combination it is checked against.
6. THE Level_Checker SHALL verify that the Level difficulty rating, as recorded in each file, increases strictly from Level 1 to Level 7.
7. THE Level_Checker SHALL run as part of the unit test command.

### Requirement 11: Daily Post Scheduling

**User Story:** As a subreddit member, I want one new puzzle post every day, so that there is always a fresh challenge.

#### Acceptance Criteria

1. THE Server SHALL register a Devvit Scheduler task in devvit.json with the cron expression `0 0 * * *` that calls an `/internal/` endpoint.
2. WHEN the daily scheduler task runs, THE Server SHALL compute the Puzzle_Day from the current UTC date.
3. WHEN the daily scheduler task runs and no Daily_Post exists for the Puzzle_Day, THE Server SHALL create exactly one Daily_Post with `reddit.submitCustomPost` that stores the Puzzle_Day and the Puzzle_Config in its post data.
4. IF the daily scheduler task runs and a Daily_Post already exists for the Puzzle_Day, THEN THE Server SHALL create no post.
5. THE Server SHALL claim the Puzzle_Day inside a Redis transaction before creating the post, so that concurrent or repeated task runs create at most one Daily_Post per Puzzle_Day.
6. IF post creation fails after the Puzzle_Day was claimed, THEN THE Server SHALL release the claim and log the error, so that a later run can retry.
7. WHEN a Moderator selects the moderator-only "Create today's Boat Yard post" menu item, THE Server SHALL run the same idempotent creation logic as the scheduler task.
8. THE Server SHALL map each Puzzle_Day to a Level by its UTC weekday, with Monday mapped to Level 1 and Sunday mapped to Level 7.
9. THE Server SHALL select the Daily_Twist and Bonus for each Puzzle_Day from a fixed rotation table indexed by the ISO week number and the weekday.
10. WHEN the Client loads any Daily_Post, including posts from past Puzzle_Days, THE Client SHALL load the Puzzle_Config stored with that post and allow full play.
11. THE Daily_Post title SHALL contain the Puzzle_Day date and the Level number.

### Requirement 12: Saving Progress and Streaks

**User Story:** As a returning player, I want my best result and streak saved, so that daily play feels rewarding.

#### Acceptance Criteria

1. WHEN a verified Run_Result replaces a Best_Result, THE Server SHALL store the Best_Result in Redis keyed by Daily_Post and player.
2. WHEN a player achieves a verified Success on a Daily_Post during that post's Puzzle_Day and has no earlier Success recorded for that Puzzle_Day, THE Server SHALL update the player's Streak.
3. WHEN the Streak is updated and the player's last successful Puzzle_Day is the previous Puzzle_Day, THE Server SHALL increase the Streak by 1.
4. WHEN the Streak is updated and the player's last successful Puzzle_Day is earlier than the previous Puzzle_Day or absent, THE Server SHALL set the Streak to 1.
5. WHEN the Streak is updated, THE Server SHALL set the player's longest Streak to the larger of the stored longest Streak and the new Streak.
6. WHEN the Server returns a player's Streak and the player's last successful Puzzle_Day is earlier than the previous Puzzle_Day, THE Server SHALL return a current Streak of 0.
7. IF a verified Success is submitted to a Daily_Post after that post's Puzzle_Day has ended, THEN THE Server SHALL update the player's Best_Result for that post and SHALL leave the Streak unchanged.
8. THE Server SHALL perform each Streak update inside a Redis transaction, so that concurrent submissions from one player increase the Streak at most once per Puzzle_Day.
9. THE Client SHALL display the current Streak and longest Streak on the Start screen.

### Requirement 13: Daily Leaderboard

**User Story:** As a competitive player, I want to see how my raft compares, so that I have a reason to improve it.

#### Acceptance Criteria

1. WHEN a Best_Result is stored during its Puzzle_Day, THE Server SHALL write the player's Score to that Puzzle_Day's Daily_Leaderboard sorted set.
2. THE Server SHALL order Daily_Leaderboard entries by Passengers delivered, descending, then Money_Saved, descending, then earliest submission time.
3. WHEN the Client requests the Daily_Leaderboard, THE Server SHALL return the top 10 entries and the requesting player's own rank and Score.
4. THE Server SHALL exclude Failure Run_Results from the Daily_Leaderboard.
5. IF a Best_Result is stored after its Puzzle_Day has ended, THEN THE Server SHALL not add it to the Daily_Leaderboard.
6. THE Server SHALL exclude entries removed by a Moderator from every Daily_Leaderboard response.

### Requirement 14: Awards

**User Story:** As a player, I want special titles for clever designs, so that cheap, quick and minimal rafts are celebrated.

#### Acceptance Criteria

1. WHEN a verified Success is stored during its Puzzle_Day, THE Server SHALL compare it with the current holders of the Cheapest, Fastest and Fewest_Parts Awards for that Puzzle_Day.
2. THE Server SHALL give the Cheapest Award to the verified Success with the lowest Part cost.
3. THE Server SHALL give the Fastest Award to the verified Success with the fewest Ticks to reach the Far_Dock.
4. THE Server SHALL give the Fewest_Parts Award to the verified Success with the lowest Part count.
5. IF two verified Successes tie for an Award, THEN THE Server SHALL keep the earlier submission as the holder.
6. THE Server SHALL update each Award holder inside a Redis transaction.
7. IF a Moderator removes an Award holder's entry, THEN THE Server SHALL reassign that Award to the next qualifying verified Success.
8. THE Client SHALL display the three Award holders with their Boat_Names and Award values on the Result screen and the Start screen.

### Requirement 15: Ghost Boats

**User Story:** As a player who succeeded, I want to watch other players' rafts, so that I can learn new ideas.

#### Acceptance Criteria

1. WHILE the player has no verified Success on the current Daily_Post, THE Client SHALL hide Ghost_Boats.
2. WHEN a player with a verified Success on the current Daily_Post opens the Ghost_Boats view, THE Server SHALL return up to 3 successful Raft_Designs from other players on that Daily_Post.
3. THE Server SHALL exclude the requesting player's own designs and Moderator-removed designs from Ghost_Boat results.
4. WHEN the player selects a Ghost_Boat, THE Client SHALL run the Simulation locally on that Raft_Design and show its Replay.
5. THE Client SHALL show each Ghost_Boat's Boat_Name and Score, and SHALL show the owner's username only if that owner has Display_Name_Opt_In enabled.
6. IF fewer than 3 other successful designs exist, THEN THE Client SHALL show the available designs and a message that more Ghost_Boats appear as others finish.

### Requirement 16: Boat Names and Name Filter

**User Story:** As a player, I want to name my raft, so that my design feels like mine.

#### Acceptance Criteria

1. THE Client SHALL let the player enter a Boat_Name of 1 to 24 characters before or after a Launch.
2. WHEN the Server receives a Boat_Name, THE Name_Filter SHALL trim surrounding whitespace and collapse repeated internal spaces.
3. IF a Boat_Name contains a word on the blocklist after case folding and common character substitutions, THEN THE Name_Filter SHALL reject it.
4. IF a Boat_Name contains a URL, a Reddit user or subreddit reference, or characters outside letters, digits, spaces and basic punctuation, THEN THE Name_Filter SHALL reject it.
5. IF the Name_Filter rejects a Boat_Name, THEN THE Client SHALL show a message asking for a different name and keep the Raft_Design unchanged.
6. WHERE the player has not entered a Boat_Name, THE Server SHALL assign a generated default Boat_Name built from a fixed list of safe words.

### Requirement 17: Score Comments

**User Story:** As a player, I want to share my result in the comments when I choose to, so that I can join the discussion without being spammed.

#### Acceptance Criteria

1. THE Client SHALL show a "Comment my result" button on the Result screen as a separate control from Launch, Retry, Ghost_Boats and every other action.
2. WHEN the player taps "Comment my result" and confirms the comment preview, THE Server SHALL post the Score_Comment with `reddit.submitComment` using `runAs: 'USER'` as a reply to the Daily_Post's Results_Thread.
3. THE Boat_Yard SHALL never post a Score_Comment without the player's explicit tap and confirmation.
4. THE Boat_Yard SHALL keep every game function available to players who never post a Score_Comment.
5. WHEN the first Score_Comment is requested for a Daily_Post and no Results_Thread exists, THE Server SHALL create the Results_Thread as the app account and sticky it.
6. THE Server SHALL build the Score_Comment text from the verified Best_Result, the filtered Boat_Name and the Puzzle_Day only.
7. IF posting the Score_Comment fails, THEN THE Client SHALL show an error message and keep the player on the Result screen.
8. THE devvit.json permissions SHALL request only the `SUBMIT_COMMENT` user action.

### Requirement 18: Reporting, Moderation and Username Privacy

**User Story:** As a Moderator, I want to remove inappropriate boats, and as a player I want control over my name, so that the community stays safe.

#### Acceptance Criteria

1. THE Client SHALL show a report control on every Ghost_Boat, Daily_Leaderboard entry and Award holder that belongs to another player.
2. WHEN a player reports an entry, THE Server SHALL record the report once per reporter per entry and add the entry to the Moderator review queue.
3. WHEN a Moderator opens the Moderator review view, THE Server SHALL verify the caller's moderator permissions before returning reported entries.
4. WHEN a Moderator removes an entry, THE Server SHALL mark the entry removed and exclude it from Daily_Leaderboards, Awards, Ghost_Boats and community features.
5. IF a caller without moderator permissions requests a moderation action, THEN THE Server SHALL reject the request.
6. THE Server SHALL set Display_Name_Opt_In to off for every new player.
7. WHILE a player's Display_Name_Opt_In is off, THE Server SHALL return an anonymous label instead of the player's username in every public response.
8. WHEN a player changes Display_Name_Opt_In, THE Server SHALL apply the new setting to all of that player's existing public entries.

### Requirement 19: Screens and Flow

**User Story:** As a player, I want a simple flow from start to result, so that I can play in a minute on my phone.

#### Acceptance Criteria

1. THE Client SHALL provide four screens: Start, Build, Replay and Result.
2. WHEN the player taps Play on the Start screen, THE Client SHALL show the Build screen with the player's last Raft_Design for the Daily_Post, or an empty Grid if none exists.
3. WHEN the player taps Launch with a valid Raft_Design, THE Client SHALL run the Simulation locally, show the Replay screen and submit the Raft_Design to the Server.
4. WHEN the player taps Skip during a Replay, THE Client SHALL show the Result screen immediately.
5. WHEN a Replay finishes, THE Client SHALL show the Result screen.
6. WHEN the player taps Retry on the Result screen, THE Client SHALL show the Build screen with the same Raft_Design.
7. THE Client SHALL keep the current Raft_Design in local storage for each Daily_Post, so that reloading the post restores it.

### Requirement 20: Failure Feedback

**User Story:** As a player whose raft failed, I want to understand exactly why, so that I can fix it quickly.

#### Acceptance Criteria

1. WHEN a Replay reaches a Tick marked Warning_State, THE Client SHALL play a creaking sound and a creaking animation on the raft.
2. WHEN a Replay of a Failure reaches the failure Tick, THE Client SHALL show the creak cue for at least 0.8 seconds before showing the failure moment.
3. WHEN a Voyage ends with Failure, THE Client SHALL show exactly one plain-language Failure_Reason message on the Result screen.
4. WHEN a Voyage ends with Failure_Reason Passenger_Fell, THE Client SHALL name the Passenger that fell and highlight the cell it fell from.
5. WHEN a Voyage ends with Failure, THE Client SHALL show one fix suggestion matched to the Failure_Reason.
6. WHEN a Voyage ends with Failure, THE Client SHALL keep the Raft_Design unchanged for the next Build.

### Requirement 21: Passenger Reactions and Visual Style

**User Story:** As a player, I want lively animals in a cheerful world, so that the game is fun to watch.

#### Acceptance Criteria

1. THE Client SHALL render the river, raft, Parts and Passengers in a paper-craft visual style on an HTML canvas.
2. WHEN the raft reaches the Far_Dock, THE Client SHALL show every delivered Passenger cheering.
3. WHILE the raft is in Warning_State, THE Client SHALL show every Passenger aboard in a worried pose.
4. WHILE the raft's tilt oscillation exceeds the seasick threshold for more than 2 simulated seconds, THE Client SHALL show a seasick expression on every Passenger aboard.
5. THE Client SHALL derive all reactions from the Run_Result timeline, so that reactions never change the Simulation outcome.

### Requirement 22: Mobile Layout and Accessibility

**User Story:** As a mobile player, I want the game to fit my screen and be easy to use, so that I can play comfortably anywhere.

#### Acceptance Criteria

1. THE Client SHALL fit every screen within the visible post viewport from 360 CSS pixels wide upward without horizontal scrolling.
2. THE Client SHALL scale the canvas to the viewport while keeping the Grid aspect ratio.
3. THE Client SHALL give every interactive control and every Grid cell a touch target of at least 44 by 44 CSS pixels.
4. THE Client SHALL render body text at no less than 16 CSS pixels and all other text at no less than 14 CSS pixels.
5. THE Client SHALL render text with a contrast ratio of at least 4.5:1 against its background.
6. THE Client SHALL provide a mute control on every screen and persist its state in local storage.
7. WHILE the operating system reports a reduced-motion preference or the player enables the in-game reduced-motion setting, THE Client SHALL replace wave bobbing, camera shake and creak shaking with static or fade transitions.
8. WHILE reduced motion is active, THE Client SHALL still show the Voyage outcome and Failure_Reason.
9. WHEN the player first reaches each screen or performs a blocked action, THE Client SHALL show one Hint relevant to that screen or action.
10. THE Client SHALL let the player dismiss Hints and SHALL not repeat a dismissed first-visit Hint.
11. THE Client SHALL give every icon-only control an accessible text label.

### Requirement 23: Shared Code, Constraints and Tests

**User Story:** As the developer, I want one tested Simulation shared by Client and Server, so that results match everywhere.

#### Acceptance Criteria

1. THE Boat_Yard SHALL place the Simulation, scoring, validation, Streak logic and Level schema in a shared module imported by both the Client and the Server.
2. THE Boat_Yard SHALL be built from the `reddit/devvit-template-react` template structure using React, Vite, Hono and TypeScript.
3. THE devvit.json permissions SHALL enable Redis and the Reddit API and SHALL not enable HTTP fetch to any external domain.
4. THE Boat_Yard SHALL not call any external API or AI service.
5. THE Boat_Yard SHALL include unit tests for the Simulation, scoring, Streak logic, validation and Name_Filter that run with one command.
6. IF the Server cannot read from or write to Redis, THEN THE Server SHALL return an error response and THE Client SHALL keep local play available and show that saving is temporarily unavailable.

### Requirement 24: Parade of Yesterday's Boats (Optional)

**User Story:** As a player, I want to watch a parade of yesterday's best rafts, so that I can enjoy the community's creations.

#### Acceptance Criteria

1. WHERE the parade feature is enabled, THE Client SHALL show a Parade view on the Start screen.
2. WHERE the parade feature is enabled, THE Server SHALL return up to 10 non-removed successful Raft_Designs from the previous Puzzle_Day, ordered by Daily_Leaderboard rank.
3. WHERE the parade feature is enabled, THE Client SHALL replay the returned Raft_Designs one after another, each labelled with its Boat_Name.

### Requirement 25: Weekly Shared Voyage (Optional)

**User Story:** As a community member, I want our daily deliveries to add up to a shared weekly journey, so that everyone contributes to one goal.

#### Acceptance Criteria

1. WHERE the weekly shared voyage feature is enabled, THE Server SHALL add each player's first daily Success Passengers delivered count to the current ISO week's shared total, at most once per player per Puzzle_Day.
2. WHERE the weekly shared voyage feature is enabled, THE Client SHALL show the shared total as progress along a river map toward the weekly goal.
3. WHERE the weekly shared voyage feature is enabled, THE Server SHALL start a new shared total at 00:00 UTC each Monday.

### Requirement 26: Passenger Vote (Optional)

**User Story:** As a community member, I want to vote on a featured Passenger, so that the community shapes future puzzles.

#### Acceptance Criteria

1. WHERE the passenger vote feature is enabled, THE Client SHALL show a vote between two Passengers on the Result screen.
2. WHERE the passenger vote feature is enabled, THE Server SHALL record at most one vote per player per Puzzle_Day inside a Redis transaction.
3. WHERE the passenger vote feature is enabled, THE Server SHALL add the winning Passenger to the next Puzzle_Day's Puzzle_Config only if the Level_Checker has verified the Level's Reference_Solution with that Passenger.
4. WHERE the passenger vote feature is enabled, THE Client SHALL show the current vote counts after the player votes.
