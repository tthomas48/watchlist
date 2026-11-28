# Phase 3 — Trakt read-only: one app-level client, per-user Trakt deleted

Status: **Shipped** — implementation notes in [§8](#8-implementation-notes-shipped).
Depends on: [Phase 2](./PHASE2_LOCAL_LISTS.md).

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

---

## 8. Implementation notes (shipped)

Everything in §1–§7 landed as written, with the deviations below (`pnpm test`
55 suites / 332 tests green, `pnpm run lint` clean).

**App client (§1):**

- `TraktAppClient extends TraktClient` (same plugins/options), exported as a
  `configureTraktAppClient()` / `traktAppClient()` singleton following the
  `configureMetaDb` / `configureTenantManager` pattern — the Api wiring, the
  sweep, and the tests all resolve through it. `ensureToken()` is memoized
  per in-flight batch; the imported bundle becomes the in-memory working
  copy (never re-imported over), with `import_token`'s auto-refresh
  rotation persisted only when it actually changed.
- **In-flight coalescing added to `cached()`**: concurrent misses on the same
  cache key share one outbound promise. Without it the sweep's two
  concurrent list workers could race the cache write and fetch the same
  show twice — the cross-tenant dedup claim in §3 is only true *with*
  coalescing. (Verified by a dedicated test: two racing `getSeasons` → one
  underlying call.)
- The 401-refresh-once path detects `got`'s `err.response.statusCode === 401`
  (got 11 under trakt.tv 8.2), refreshes via the lib's `refresh_token()`,
  persists `export_token()`, retries once; a failing refresh clears the
  stored rows so `traktAppConfigured` flips false and the original 401
  re-throws (public endpoints keep working — degraded, not crashed).
- **Technical note:** the trakt.tv lib only attaches `Authorization` on
  `auth: true` endpoints, and the entire remaining read surface
  (search/text, search/id, seasons/summary, the `_call` videos path) is
  public — so the token currently rides along as terms/posture signal +
  capabilities flag, kept healthy for any future authenticated endpoint.
  `TraktClient` gained an optional `redirect_uri` constructor param so the
  app client's refresh grant matches the auth script's flow.
- `getImages` goes through the token bucket but not the meta cache (the
  content-addressed `img/trakt/` disk cache is the stronger cache), per §1.
- The outbound budget is a classic refill bucket: capacity 300,
  150/min (2.5/s), waiters queued FIFO on an unref'd timer, never failed.
  When `TRAKT_CLIENT_ID` is unset, an `unavailableTraktAppClient()` stub
  answers clean 503s on the read surface instead of TypeErrors-turned-500s.

**Auth & identity (§4):**

- `passport`, `passport-trakt`, `passport-access-token`, and the unused
  `connect-ensure-login` dependencies are removed. `POST /api/auth/device`
  moved into `AuthProvider` rewritten **without passport**:
  `session.regenerate()` + `req.session.accountId` — the same identity
  `resolveAccount` already reads first. `resolveAccount`'s dead `req.user`
  branch is gone; any pre-phase-3 passport session just re-logins via
  emailed link.
- The meta migration refuses to run while any account has a NULL email
  (a pre-phase-3 Trakt-login account without one) with a fixable
  instruction instead of a mid-migration SQLite failure. The one real
  install's account has a verified email, so it is a two-step runbook
  exactly as §5 says.
- **Deliberate deviations (approved):**
  1. `Notifications.trakt_list_id` (dead since phase 2) and
     `Accounts.trakt_username` are dropped in the same migrations as §4's
     list — the acceptance criterion "no `trakt_list_id` outside `trakt_id`
     on `Watchables`" reads as intending them.
  2. The legacy conversion wizard **keeps** its real-list-name fetch:
     `fetchTraktListNames` is implemented directly on the raw trakt.tv lib
     (the shared client's list methods are deleted per §4). The legacy
     token is read from the legacy DB, used transiently, and never
     persisted — email is the only identity the conversion creates.
- The client method cull also removed the unused `getEpisode` and
  `importToken` (not in the §1 surface; the app client talks to the raw
  lib's `import_token`/`export_token` for the full token bundle). The
  `/api/trakt/search` response simplified to `{ results }` — the UI never
  read `meta`, and the `preferRecommended` "AddItem UI toggle" never
  shipped (the frontend never sent the param), so that deletion was
  API-only.

**Sweep (§3):**

- `runEpisodeSweep()` registers the app client with the episode check
  service itself (the web process's `mountListRoutes` registration uses the
  same singleton), builds the (account, list) job list first (one tenant
  open per account), then runs jobs with a concurrent-list cap of 2. A
  tenant that cannot open is a **counted failure**, never a sweep abort.
- `scripts/episode-sweep.js` is a thin wrapper over
  `runSweepProcess({ dataDir, meta })` (injectable meta handle, mirroring
  `convertLegacyInstall`); it prints the one-line summary and exits with
  `sweepExitCode(summary)`: fatal boot errors, and a sweep where work
  existed and NOTHING succeeded (dead Trakt / broken app token) fail the
  run for the scheduler; per-show flakes stay non-fatal inside the summary.
  Exits use `process.exitCode` + natural exit so a piped stdout (cron mail)
  is never truncated. Also exposed as `pnpm run sweep:episodes`.
- The exit-code test poisons the dataDir with an `ENOTDIR` path rather
  than the sqlite file: a broken sqlite *storage path* hangs the pool
  silently (the process drains and exits 0), which would not exercise the
  rejection path at all.

**Frontend:** the notifications query gained `refetchInterval: 60_000`;
`ViewOnTraktButton` now gates on `!item.trakt_id` (the `local` column is
gone, and "no trakt id" is the actual no-link case); `ListPicker`'s
Trakt-provenance localStorage fallback is removed (local-id match → first
list); the `watchlist.trakt_list` **localStorage key name stays** (renaming
would break stored selections).

**Docs:** `docs/BUSINESS_LOGIC.md`'s badge-freshness bullet now describes
the sweep; `docs/ANDROID_VOTING_HOST.md` / `docs/VOTING_SESSIONS.md` no
longer tell TV clients to send a (nonexistent) Trakt token as Bearer —
`wl_` API tokens only; `.env.example` and the README "Account setup"
document the `http://localhost:17742/callback` redirect URI and
`pnpm run trakt:app-auth`. Compose/cron recipes stay with phase 5 as
planned.

**Pre-merge audit round (all high/medium findings fixed before shipping):**

- **Transient failures could destroy the stored app credential.** Both
  token-layer catch blocks cleared the AppConfig rows on *any* error — a
  429/5xx/DNS hiccup during a refresh, or a locked SQLite after a rotation
  that already succeeded at Trakt, would delete a valid credential (the
  rotated refresh token is single-use, so recovery was manual re-auth).
  Now only a **definitive grant rejection** (token-endpoint 400, or the
  lib's www-authenticate plain-Error 401s — see `isDefinitiveGrantRejection`)
  clears; transient failures keep the rows and retry on later calls, and a
  failed persist keeps the in-memory rotation (one immediate retry covers
  brief locks). After a definitive rejection the client drops back to
  re-read mode, so **re-running `trakt:app-auth` heals the live process
  without a restart**.
- **Concurrent 401s raced the single-use refresh token** (the sweep runs two
  list workers): both would refresh with the same old token — one loses,
  and its old clear-path deleted the winner's fresh rotation.
  `refreshAppToken()` is now single-flighted; losers await the winner and
  retry their call against the rotated bundle (dedicated test: two racing
  401 calls → one `refresh_token` call).
- **`poster_helper`'s fallback poked the raw lib** (`traktClient.search.id`),
  bypassing the meta cache, the token bucket, and `ensureToken` — reachable
  even from the unauthenticated vote-join poster route. It now goes through
  the client's `searchByTraktId` like every other call, and `/api/img/trakt`
  copies the returned ids instead of mutating a possibly coalesced object.
- **SQLite `removeColumn` drops plain indexes** during its table rebuild —
  the migration would have silently lost the load-bearing
  `Watchables(list_id)` index (every list read and sweep job would table-
  scan). The provenance migration now re-creates it (in `up()` and the
  `down()` rebuilds). Unique constraints were verified to survive
  (including the accounts email unique and the episodes composite).
- **Missing `TRAKT_CLIENT_ID`** used to turn search/add/check/trailer into
  TypeError-500s; the Api now wires `unavailableTraktAppClient()` (clean
  503s) when the env is unset.
- **`trakt-app-auth.js` callback gaps:** a denied authorization
  (`?error=access_denied`) hung the script forever, and `exchange_code`'s
  synchronous state-mismatch throw crashed it uncaught from the request
  listener. Both paths now reject cleanly (400 to the browser), with a
  ten-minute overall timeout.
- **The NULL-email migration gate's instruction pointed at a route the
  throwing migration had just made unreachable** (migrations run at boot);
  it now tells the operator to boot the previous release or edit
  meta.sqlite directly.
- **Sweep exit code vs. §3's alerting promise:** per-show flakes stay
  non-fatal, but a sweep where work existed and nothing succeeded
  (dead Trakt all day) now exits non-zero via `sweepExitCode(summary)`
  — cron alerts on total failure, not on one broken show.
- Deferred with rationale: `poster_helper.js`'s pre-existing
  `no-use-before-define` / operator-linebreak findings and `api/api.js`'s
  nested-ternary/max-len lines are outside the project's lint glob
  (top-level `api/*.js` files have never been in it) and were left
  untouched rather than opportunistically refactored.
