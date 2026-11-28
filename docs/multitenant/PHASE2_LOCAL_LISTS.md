# Phase 2 — Local lists: own CRUD, refresh pipeline deleted

Status: **Planned**. Depends on: [Phase 1](./PHASE1_FOUNDATION.md).

**Goal:** lists become first-class rows in the user's own DB. Adding, removing,
and watched state are pure local operations. The entire 24h Trakt refresh
pipeline is deleted; "new episodes" becomes an explicit, on-demand check.
Trakt remains the search/metadata/hydration source during this phase (via the
account's transitional trakt token until phase 3 swaps in the app client).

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
  batch, cap 15) move into the **check-episodes sweep** so the MotN refresh
  behavior survives without the refresh pipeline.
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

- Open decision (default chosen): **manual only** — a per-show action in the
  detail sheet + a list-level "Check for new episodes" replacing
  `RefreshButton`. Lazy check-on-detail-open is deliberately deferred
  (shared Trakt key rate budget; revisit after phase 3's cache exists).
- Trakt call volume: N shows per invocation, capped by the sweep; phase 3's
  `TraktMetaCache` (24h TTL on seasons) makes repeat checks nearly free.

## 4. Frontend

- `ListPicker`: fetches `GET /api/lists`; menu gains create / rename / delete
  (confirm dialog for delete). Stored list selection (`watchlist.trakt_list`
  localStorage key) migrates to the local list id; if the stored id is absent,
  default to the first list.
- `AddItem`: unchanged search (`GET /api/trakt/search`, including the
  transitional `preferRecommended` toggle until phase 3), but "Add" posts to
  `POST /api/lists/:id/items`.
- `RefreshButton` → `CheckEpisodesButton` (list-level; toast summarizing any
  notifications).
- `StartVotingButton` / `VoteHost`: pass `listId`.
- `WatchableDetail`: per-show "Check for new episodes" action on shows.

## 5. Migration

- Domain: drop `RefreshStatuses`; drop `VoteSessions.trakt_list_id` +
  `trakt_list_user_slug` (`list_id` is authoritative).
- Converted installs already have `list_id` populated (phase 1 script);
  fresh installs start empty.

## 6. Tests

- `watchlist_filters.integration.test.js` repointed at `list_id`.
- `episode_check_service` tests (mocked seasons): new season, new episodes,
  idempotency, notification creation.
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
- Watched/auto-advance behavior unchanged (local).
- No code path references `maybeRefreshIfStale` or `RefreshStatuses`;
  `pnpm test` / `lint` green.
