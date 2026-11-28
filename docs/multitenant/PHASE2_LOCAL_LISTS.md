# Phase 2 — Local lists: own CRUD, refresh pipeline deleted

Status: **Shipped** — implementation notes in [§9](#9-implementation-notes-shipped).
Depends on: [Phase 1](./PHASE1_FOUNDATION.md).

**Goal:** lists become first-class rows in the user's own DB. Adding, removing,
and watched state are pure local operations. The entire 24h Trakt refresh
pipeline is deleted; "new episodes" becomes an explicit, on-demand check in
this phase, with automation returning as a standalone sweep script in
[phase 3 §3](./PHASE3_TRAKT_READ_ONLY.md). Trakt remains the
search/metadata/hydration source during this phase (via the account's
transitional trakt token until phase 3 swaps in the app client). One
phase-1 follow-up is carried here: the conversion gains a first-run web
wizard (§8).

**Non-goals:** removing per-user Trakt tokens (phase 3), device login
(phase 6), vote-code work (already shipped in phase 1).

---

## 1. API changes

| New / changed route | Behavior |
|--------------------|----------|
| `GET /api/lists` | Local `Lists` rows ordered by `position` then `name` — replaces the Trakt `users/lists` + collaborations concat |
| `POST /api/lists {name, description?}` | Create; `position` = max+1 |
| `PATCH /api/lists/:id` | Rename / edit description / reorder |
| `DELETE /api/lists/:id?confirm=true` | Destroys the list's `Watchables` (episodes cascade via existing FK), `WatchablePeople` joins, `Notifications`, and **cancels active vote sessions** for the list |
| `GET /api/lists/:id/items` | Replaces `GET /api/watchlist/:user/:listId/`. Same query params (`sort`, `hidden`, `genre`, `mood`, `decade`, `media_type`, `q`, `personId`, `video_store`) and identical row shape (`watchableToBrowseJson`) — **pure DB read, no refresh hook** |
| `POST /api/lists/:id/items {type, traktId, personIds?}` | Replaces `POST /api/trakt/lists/:user/:listId/items`. Hydrates via `searchByTraktId` (search.id, extended full), creates the `Watchable` with `list_id` + full metadata (overview, year, trailer, genres → moods, ids), prefetches the poster. `personIds` optional. Returns the browse JSON row |
| `DELETE /api/watchables/:id` | Local destroy only. The entire "must have trakt list data / remove on Trakt first" branch is deleted; the `local` distinction stops driving behavior (column removed in phase 3) |
| `POST /api/watchables/:id/check-episodes` | On-demand "new episodes" check for one show (see §3) |
| `POST /api/lists/:id/check-episodes` | Iterates the list's shows, concurrency cap 5 → `{checked, newNotifications}` |
| `GET /api/notifications/:list_id/` | Same handler, keyed by local list id |
| `POST /api/watchables/:id/episodes/:episodeId` | Local watched toggle only; the `setWatched` scrobble branch is deleted |
| Vote-session create | Accepts `listId`; `vote_session_service` pools and filters by `list_id`; `trakt_list_id` params removed from the create API |

`markWatched` (`api/api.js`): show auto-advance (next unwatched episode)
stays exactly as-is — it was already local. Both `traktClient.setWatched`
call sites are deleted.

## 2. Deletions

- `RefreshStatuses` model + table (domain migration
  `20261201000000-drop-refresh-statuses.js`), `getLastRefresh` /
  `lastRefresh` / `touchRefresh`, `STALE_REFRESH_MS`,
  `maybeRefreshIfStale`, `refreshInBackground`, `refresh()`, and the
  `singleflight` import (its only use).
- `GET /api/refresh/:user/:listId/` route.
- `updateWatchable`-from-Trakt-item (the refresh update path);
  `createWatchable` survives, repurposed for the add-item route.
- `prefetchMissingPosters` batch pass — posters are fetched on add (single
  item) and on demand by `/api/img/...` routes, which already disk-cache.
- `syncStreamingServiceIds` and `syncStaleStreamingSnapshots` (MotN snapshot
  batch, cap 15) move onto `checkListEpisodes` — riding the manual
  list-level check in this phase (§3) and phase 3's standalone sweep script
  after that — so the MotN refresh behavior survives without the refresh
  pipeline.
- `GET /api/watchlist/...` and `POST /api/trakt/lists/...` routes (replaced
  above); `frontend/src/service/api.js` call sites updated.
- `docs/BUSINESS_LOGIC.md`: rewrite the "List refresh on GET /api/watchlist"
  section as "list reads are pure DB reads; episode checks are explicit".

## 3. On-demand episode checks

Extract `refreshEpisodes`'s diff logic into
`api/episode_check_service.js`:

```js
checkWatchableEpisodes(req.tenant.models, watchable)   // one show
// getSeasons(trakt_id) → diff against local Episodes
// create missing Episode rows; emit Notifications:
//   'New season.'  when remote max season > local max season (local > 0)
//   'New episodes.' when latest-season episode count grew
checkListEpisodes(req.tenant.models, listId)           // concurrency cap 5
```

- **Manual in this phase, automatic in phase 3 (deliberate sequencing):**
  a per-show action in the detail sheet + a list-level "Check for new
  episodes" (`CheckEpisodesButton`, replacing `RefreshButton`). Badge
  freshness is button-driven until phase 3's standalone sweep script ships
  ([phase 3 §3](./PHASE3_TRAKT_READ_ONLY.md)) — an accepted transitional
  cost, chosen over writing sweep code against per-user tokens that phase 3
  deletes weeks later. `checkListEpisodes` is designed as the unit of work
  the phase-3 sweep reuses unchanged. Lazy check-on-detail-open stays
  deferred (superseded by the sweep).
- Trakt call volume: N shows per invocation, capped by the sweep; phase 3's
  `TraktMetaCache` (24h TTL on seasons) makes repeat checks nearly free.
- Bugs the extraction must fix (found in the current `refreshEpisodes`):
  notifications are pushed into an already-started `Promise.all` array (so
  they are never awaited), and `Math.max` runs over possibly-empty episode
  maps. Episode inserts use `findOrCreate` (or tolerate the §5 unique-index
  violation) so overlapping checks are harmless.

## 4. Frontend

- `ListPicker`: fetches `GET /api/lists`; menu gains create / rename / delete
  (confirm dialog for delete). Stored list selection (`watchlist.trakt_list`
  localStorage key) migrates to the local list id; if the stored id is absent,
  default to the first list.
- `AddItem`: unchanged search (`GET /api/trakt/search`, including the
  transitional `preferRecommended` toggle until phase 3), but "Add" posts to
  `POST /api/lists/:id/items`.
- `RefreshButton` → `CheckEpisodesButton` (list-level; toast summarizing any
  notifications). Once phase 3's sweep script exists this stays as the
  no-schedule fallback — installs that never schedule the job still get
  badges on demand.
- `StartVotingButton` / `VoteHost`: pass `listId`.
- `WatchableDetail`: per-show "Check for new episodes" action on shows.

## 5. Migration

- Domain: drop `RefreshStatuses`; drop `VoteSessions.trakt_list_id` +
  `trakt_list_user_slug` (`list_id` is authoritative).
- Domain: unique index on `Episodes(watchable_id, season, episode)`
  (`20261201010000-episodes-unique-index.js`), deduping existing rows
  first (keep lowest id) — the old refresh paths never enforced it. This is
  the data-level guard that makes overlapping episode checks (button vs
  button, later button vs the phase-3 sweep script) a harmless constraint
  rejection instead of duplicate rows corrupting auto-advance.
- Converted installs already have `list_id` populated (phase 1 script);
  fresh installs start empty.

## 6. Tests

- `watchlist_filters.integration.test.js` repointed at `list_id`.
- `episode_check_service` tests (mocked seasons): new season, new episodes,
  notification creation, and **double-run idempotency** — two consecutive
  list checks produce one notification set (load-bearing: the phase-3
  sweep re-runs unattended).
- Lists CRUD route tests incl. delete-cascades and vote-session cancellation.
- Vote-session pool tests by `list_id`.
- Add-item hydration test (mocked `searchByTraktId`): metadata, genres→moods,
  poster prefetch.

## 7. Acceptance criteria

- Create / rename / delete a list from the UI; add from search results with no
  Trakt write; delete a watchable with no Trakt write.
- Two accounts' lists are fully isolated; list reads never trigger network
  I/O.
- "Check for new episodes" produces the same notifications the old refresh
  did; repeated checks are idempotent.
- Badge freshness is button-driven until phase 3's sweep script ships — an
  accepted transitional state, not a feature regression.
- Watched/auto-advance behavior unchanged (local).
- No code path references `maybeRefreshIfStale` or `RefreshStatuses`;
  `pnpm test` / `lint` green.
- The web conversion wizard (§8) converts a legacy install end-to-end and
  then self-disables.

## 8. Carried from phase 1: web conversion wizard

Upgrade preciousness is deliberately low: exactly one legacy install exists
(the developer's local one), and anyone hosting this converts a
single-user install. The conversion becomes a first-run web page instead
of a CLI prerequisite.

- Extract the script's conversion core ([phase 1 §8](./PHASE1_FOUNDATION.md))
  into `api/migration/convert_legacy.js`, exporting
  `convertLegacyInstall({dataDir, legacyDb, email, traktNames})` → a result
  object (no `console.log`). `scripts/migrate-single-user.js` becomes a thin
  CLI wrapper; its flags stay (`--force`, custom paths, prompts) for
  headless Docker and edge cases.
- `GET /api/auth/status` gains `legacyInstall: true` when zero accounts
  exist **and** a legacy DB is found at the server-resolved default path
  (`SQLITE_STORAGE` or `${DATA_DIR}/watchlist.sqlite`). The path is never
  client-supplied.
- `POST /api/auth/migrate {email}` — the browser entry, gated exactly like
  `POST /api/auth/setup` (the same trust class: unauthenticated but only
  while zero accounts exist, 403 forever after — self-disabling,
  rate-limited via the existing limiter). Runs the conversion
  synchronously (a single-user install is seconds of data), performs the
  failure cleanup so it is re-runnable, then `issueLink()` — the login
  link is emailed (console fallback locally). **No auto-login:** the link
  click is both login and email verification, same as `/setup`.
- `frontend/src/pages/Setup.jsx` renders its conversion variant when
  `legacyInstall` ("Found a legacy single-user install — enter your email
  to convert it"); the `App.jsx` first-run gate already routes there.
- Tests: the status flag; route gating (403 once any account exists);
  conversion-via-route with a programmatic fixture sqlite and a mocked
  mailer; the conversion script's tests now run against the extracted core.

---

## 9. Implementation notes (shipped)

Everything in §1–§8 landed as written, with the deviations below (all
verified against the one real legacy install before shipping; `pnpm test`
54 suites / 297 tests green, `pnpm run lint` clean).

**Route/behavior details beyond the table in §1:**

- Notifications: the DELETE sibling route was repointed alongside the GET
  (`/api/notifications/:list_id/:notification_id/`) — same handler family,
  and the UI dismiss path needs it.
- `searchByTraktId` passes `extended: 'full'` (the §1 "search.id, extended
  full" hydration).
- `POST /api/lists/:id/items` rejects a duplicate add with **409 + the
  existing row** (matched on `trakt_id`); the old flow silently no-oped.
- `GET /api/lists/:id/items` 404s on an unknown list id (the old watchlist
  route returned `[]`; a 404 lets the UI detect deleted lists).
- Per-show check response: `{ checked, newNotifications, created,
  notifications }`; list-level: `{ checked, newNotifications, failures }` —
  `failures` counts per-show errors that were caught, so one broken show
  never fails the whole check.
- Vote-session cancellation on list delete keeps the rows (`status:
  'cancelled'`, matching `cancelSession`) and releases their control-plane
  `VoteCodeIndex` entries so open joins stop resolving.
- `vote-sessions` create validates `list_id` (400) and the list's
  existence (404) before pooling.

**Deliberate deviations (both required for correctness):**

1. **Auto-advance was not actually local.** §1 says show auto-advance
   "stays exactly as-is — it was already local", but
   `getNextUnwatchedId` selected the episode's `trakt_id` while
   `markWatched` looked the row up by local `id` — the local write never
   matched, and the Trakt scrobble was the only effect (verified: episode
   `id` and `trakt_id` value spaces are disjoint in the real install).
   Deleting the scrobble as-is would have left auto-advance dead, so
   `getNextUnwatchedId` now selects the local `id`; auto-advance now
   genuinely works, locally.
2. **No FK cascade exists.** §1 says "episodes cascade via existing FK",
   but the migration-created `Episodes` table has no FK constraint
   (Sequelize's software cascade only applies to `sync()`-created tables).
   Both `DELETE /api/watchables/:id` and `DELETE /api/lists/:id` destroy
   episodes and `WatchablePeople` joins explicitly.

**Service shape (§3):** signatures match the doc exactly
(`checkWatchableEpisodes(models, watchable)`,
`checkListEpisodes(models, listId)`); the Trakt client is registered once
via `configureEpisodeCheckService({ traktClient })` (called by
`mountListRoutes`), following the codebase's `configureMetaDb` /
`configureTenantManager` singleton pattern — phase 3's app client and sweep
swap the registration, nothing else. Both documented `refreshEpisodes` bugs
are fixed (notifications awaited; empty-map guards instead of `Math.max`
over possibly-empty objects), inserts use `findOrCreate`, and notifications
are skipped (debug-logged) for list-less watchables, which could never be
displayed. `syncStreamingServiceIds` + `syncStaleStreamingSnapshots` moved
onto `checkListEpisodes` as planned and are best-effort.

**Migrations (§5):** names are `20261201000000-drop-refresh-statuses.js`,
`20261201000050-drop-vote-session-trakt-columns.js` (the VoteSessions
trakt columns got their own file), and
`20261201010000-episodes-unique-index.js` (dedupe keeps the lowest id; the
one real legacy install had zero duplicates). The `Episode` model also
declares the composite unique so `sync()`-based test DBs match production.

**Conversion wizard (§8):**

- `convertLegacyInstall({ dataDir, legacyDb, email, traktNames, force,
  meta })` — the optional injected `meta` handle lets the route reuse the
  live control-plane singleton; the CLI creates and configures its own.
  `issueLink` is lazily required inside the function (the auth provider
  imports this module for the route — a top-level import would be
  circular).
- `POST /api/auth/migrate` holds an in-process `legacyConversionInFlight`
  guard so two concurrent first-run conversions cannot race each other
  into the same tenant dir.
- The `AUTOMATION_API_KEY` token is printed by the CLI and logged to the
  **server console** by the route — never in an HTTP response (it is a
  credential in a pre-auth route).
- Verified end-to-end against a copy of the developer's real legacy DB
  (258 watchables, 24,903 episodes, 194 notifications, 5 lists, 4 vote
  sessions): original untouched, `.bak` written, all three new migrations
  applied, unique index present, login link issued. Committed tests use a
  programmatic fixture (`tests/legacy_fixture.js`) — no real data or
  tokens enter the repo.

**Frontend (§4):**

- `ListPicker` keeps the `watchlist.trakt_list` localStorage **key** and
  migrates its **value**: match by local id, then by Trakt provenance
  (`Lists.trakt_list_id`) so a converted install keeps its selected list,
  else the first list; no lists → selection cleared. The ⋮ menu
  (create / rename / delete-with-confirm) sits next to the select.
- Per-list viewMode/videoStore localStorage maps were keyed by Trakt list
  id and reset to defaults once (accepted one-time UX reset).
- `AddItem` sends `personIds` in the add body; the follow-up
  `saveWatchable` runs only when a streaming provider link was picked.
- `canDeleteWatchable` in the edit dialog collapsed to "always" (delete
  is local).
- `CheckEpisodesButton` toasts "Checked N shows — M new notification(s)"
  (or "no new episodes").

**Docs:** `docs/BUSINESS_LOGIC.md` "List refresh on GET /api/watchlist"
rewritten as "List reads, CRUD, and episode checks"; the related
"on list refresh" mentions (metadata, trailers, posters, sort, MotN batch)
repointed to add-time / the list-level check. `.env.example` documents the
wizard's use of `SQLITE_STORAGE`.

**Pre-merge audit round (all high/medium findings fixed before shipping):**

- **Legacy duplicate episodes** could fail the conversion against the new
  unique index, unrecoverably — the copy now dedupes on read
  (`MIN(id) GROUP BY watchable_id, season, episode`; skipped count
  reported as `duplicateEpisodesSkipped`).
- **Legacy local-only rows** (no `trakt_list_id`) now convert into a
  fallback **"Local" list** instead of `list_id = null` (invisible
  everywhere); count reported as `localOnlyWatchables`. The one real
  legacy install has zero such rows — defensive.
- Add-item validates `personIds` **before** creating the row (a failed
  people write used to orphan it; the retry dead-ended on the 409), and
  the duplicate 409 check matches **`media_type` too** (Trakt movie/show
  ids are separate namespaces, so a same-id cross-type add was a false
  409).
- Episode checks skip **null/empty season/episode rows** before numeric
  coercion (`Number(null) === 0` fabricated S0E0 junk that corrupted the
  diff and auto-advance ordering), and notification counts only include
  rows actually created.
- `DELETE /lists/:id` runs in **one transaction** (crash/concurrent-add
  safety); the control-plane `VoteCodeIndex` release commits after.
- `DELETE /watchables/:id` also destroys the watchable's notification
  rows; `POST /img/:watchable_id` now responds 502 on fetch failure
  (previously hung).
- `/auth/setup` and `/auth/migrate` share one **first-run in-flight
  gate** (a conversion could no longer race a concurrent setup into a
  second first account); the migrate route's 500 response is generic
  (raw error messages could name server paths to pre-auth callers).
- `Watchable` sortable-title hooks are null-safe (legacy NULL titles
  crashed the conversion); the conversion stopped passing the dropped
  VoteSessions trakt columns; the frontend treats a **409 duplicate add
  as success** (closes and refreshes instead of dead-ending the dialog).
- Deferred with rationale: the shared per-process TraktClient token race
  is the phase-1 known gap that phase 3's app client removes; the
  migration's NULL-row dedupe collapse is acceptable (junk rows).

**Carry-overs:** none — phase 3 receives a clean handoff: the sweep script
reuses `checkListEpisodes` unchanged, and the `local` / `trakt_list_id`
watchable columns survive until their planned phase-3 removal.
