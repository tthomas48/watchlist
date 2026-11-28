# Phase 3 — Trakt read-only: one app-level client, per-user Trakt deleted

Status: **Planned**. Depends on: [Phase 2](./PHASE2_LOCAL_LISTS.md).

**Goal:** the server talks to Trakt through **one application-level account**
whose token lives in `AppConfig`, and every per-user Trakt concept is deleted:
OAuth login, user tokens, scrobbling, personalized recommendations, and the
dead client methods. After this phase a user has no Trakt identity in the
system at all; Trakt is a read-only metadata service. Badge freshness also
becomes automatic again: the phase-2 episode checks gain a standalone,
externally scheduled daily sweep script (§3).

**Non-goals:** device flows (phase 6), rate-limit/security sweep (phase 4).

---

## 1. App-level client bootstrap

- `scripts/trakt-app-auth.js` — run once per install against a dedicated
  Trakt account (the "application account"):
  1. Prints the authorize URL built from `TRAKT_CLIENT_ID` and a
     `redirect_uri` of `http://localhost:17742/callback`.
  2. Listens on that port for the OAuth callback.
  3. Writes `trakt_app.access_token`, `trakt_app.refresh_token`,
     `trakt_app.expires_at` into `AppConfig` (meta DB).
- `api/trakt_app_client.js` — singleton `TraktClient` (existing class, same
  plugins):

```js
await appTrakt.searchText(query, type, opts)     // cache-first, 1h TTL
await appTrakt.searchByTraktId(mediaType, id)    // cache-first, 24h
await appTrakt.getSeasons(traktId)               // cache-first, 24h
await appTrakt.getVideos(mediaType, id)          // cache-first, 24h
await appTrakt.getImages(ids)                    // disk cache only (existing)
```

  - `ensureToken()`: `import_token` from `AppConfig`; on 401 refresh **once**
    via the trakt.tv lib and persist whatever the lib rotated back to
    `AppConfig`.
  - This single shared client also closes the phase-1 known gap where the
    per-process `TraktClient` could execute one account's Trakt writes
    (`sync/history`) under another account's token.
  - All former `importToken(req.user.access_token)` call sites switch to the
    app client: `/api/trakt/search`, add-item hydration
    (`searchByTraktId`), `check-episodes` and the episode sweep (§3)
    (`getSeasons`), trailer routes (`getVideos`), poster routes +
    `poster_serve` + `poster_helper`.
  - Simple outbound budget: in-process token bucket (~150 req/min burst
    300) so N users sharing one key can't hammer Trakt; queued, not failed.
- `GET /api/capabilities` adds `{ traktAppConfigured }` — search works with
  `client_id` alone; images/trailers degrade gracefully when unset.

## 2. Shared metadata cache

- Meta migration `20261210000000-create-trakt-meta-cache.js`:
  `TraktMetaCache (cache_key PK, payload TEXT, fetched_at)`.
- `cache_key = sha256(method + canonical-params)`; cache-first wrappers in
  `appTrakt` (TTLs above); stale rows swept lazily on write.
- Posters keep the existing disk cache (`img/trakt/`, shared across users).

## 3. Background episode sweep (badge freshness)

Episode checks stop being manual-only: the phase-2 service becomes an
externally scheduled job, and "new season" / "new episodes" (and MotN
streaming) badges stay fresh with no user action.

- `api/episode_sweep.js` — the library: `runEpisodeSweep()` resolves every
  meta `Account` through the tenant manager and runs the phase-2
  `checkListEpisodes(models, listId)` per list (show cap 5, small
  concurrent-list cap). `syncStreamingServiceIds` +
  `syncStaleStreamingSnapshots` move onto this sweep.
- `scripts/episode-sweep.js` — thin one-shot CLI over the library: same
  boot libs (`DATA_DIR`, tenant manager, app client via `ensureToken()`),
  prints a one-line summary, exits non-zero on failure so cron/compose can
  alert. **There is no in-process timer anywhere** — scheduling is
  external and expected to be **daily** ([phase 5](./PHASE5_DEPLOY_DOCS.md)
  documents the compose/cron recipes); the manual check endpoints remain
  the no-schedule fallback. List reads stay pure DB reads; the sweep is
  the only non-user-triggered Trakt consumer.
- All `getSeasons` go through the app client (and its token bucket): the
  24h cache dedups a show across every tenant's lists — one fetch per
  distinct show per sweep. The cache TTL matching the sweep cadence is
  **intentional**: the sweep is the freshness mechanism and repopulates
  daily; the cache's other job is making manual same-day `check-episodes`
  presses nearly free. (Written down so nobody "fixes" the mismatch later.)
- Frontend: the notifications query gains `refetchInterval: 60_000` so
  sweep-created badges surface without a press.
- Phase 2's unique index on `Episodes(watchable_id, season, episode)` is
  what makes sweep / button / manual overlaps harmless — no advisory lock
  or singleflight needed.

## 4. Deletions

**Auth & identity**

- `passport-trakt` strategy, `GET /api/login` (trakt redirect),
  `GET /api/auth/trakt(\/callback)`; the frontend login page drops the
  "Sign in with Trakt" button.
- `Accounts.trakt_id` / `trakt_access_token` / `trakt_refresh_token`
  (meta migration `20261210010000-accounts-drop-trakt.js`); `email` becomes
  NOT NULL in practice (constraint added by this migration).
- The transitional `TraktOauthProvider` file, `passport-access-token`
  strategy usage, and `POST /api/auth/device`'s Trakt-token semantics (the
  route stays only as the phase-1 `wl_`-token-to-session exchange until
  phase 6 supersedes it).

**Client methods** (`api/traktclient.js`): `getProfile`, `getLists`,
`getCollaborations`, `getListItems`, `addListItems`, `removeListItems`,
`setWatched`, `getWatched`, `findWatchable`, `getRecommendationsMovies`,
`getRecommendationsShows`, and the dead people-lookup methods
(`peopleSummary`, `peopleMoviesFromPerson`, `peopleShowsFromPerson`,
`moviePeople`, `showPeople`). What remains is exactly the read surface in §1.

**Recommendation boost**

- `api/trakt_search_rank.js` + tests; the `preferRecommended` param on
  `/api/trakt/search`; the AddItem UI toggle. (Personalized recs are
  meaningless with one shared app account — this is the accepted cost of the
  read-only decision.)

**Provenance columns**

- Domain migration `20261210020000-drop-trakt-provenance.js`: drop
  `Watchables.trakt_list_id`, `trakt_list_user_slug`, and `local`
  (everything is local now); **keep `trakt_id`, `imdb_id`, `tmdb_id`** —
  they drive search, seasons, posters, rentals.
- Drop `Lists.trakt_list_id`.

## 5. Cutover runbook

Exactly one legacy install exists (the developer's local one), and its
account has carried a verified email since the phase-1 conversion — so this
is a two-step checklist for one operator, not a migration matrix:

1. Run `scripts/trakt-app-auth.js` once; verify
   `GET /api/capabilities → { traktAppConfigured: true }`.
2. Deploy. The transitional Trakt login button disappears; login is the
   emailed link (passkeys arrive in phase 7).

## 6. Tests

- `trakt_app_client` unit tests with a mocked trakt.tv lib: cache hit/miss,
  401 → refresh-once → persist, budget queueing.
- Search/hydration/episode-check/trailer/poster integration tests repointed
  at the app client.
- Episode sweep (§3): consecutive runs idempotent; cross-tenant cache dedup
  (a show on two users' lists → one mocked `getSeasons`); the script exits
  non-zero on failure.
- Confirm zero references: `grep -r "passport-trakt\|importToken(req\."
  api/ models/` is empty; `preferRecommended` gone from API and UI.

## 7. Acceptance criteria

- Search, add-item hydration, posters, trailers, and episode checks work for
  every user with **no per-user Trakt token anywhere in the system**.
- Running the sweep script creates "new season"/"new episodes" (and MotN
  streaming) notifications with no user action; the web process contains
  no timer or scheduler.
- The database contains no `trakt_access_token`, no `Users` table, no
  `trakt_list_id` outside `trakt_id` on `Watchables`.
- A fresh install never mentions Trakt login anywhere in the UI.
- `pnpm test` / `lint` green.

## Risks & notes

- Trakt's ~1000 req / 5 min per-key budget is now shared by all users — the
  `TraktMetaCache` and poster disk cache are load-bearing, not optional:
  the cache is what keeps the daily sweep's cross-tenant dedup to one
  fetch per distinct show.
  If a hosted instance ever grows beyond friends-and-family scale, re-check
  Trakt's API terms for multi-tenant use.
- Token rotation by the trakt.tv lib is persisted on the refresh path; if
  refresh fails repeatedly (revoked app), capabilities flag flips false and
  lookups degrade rather than crash.
