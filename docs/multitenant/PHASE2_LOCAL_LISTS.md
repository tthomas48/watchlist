# Phase 2 — Local lists: own CRUD, refresh pipeline deleted

Status: **Planned**. Depends on: [Phase 1](./PHASE1_FOUNDATION.md).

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
  conversion-via-route with the existing fixture sqlite and a mocked
  mailer; the conversion script's tests now run against the extracted core.
