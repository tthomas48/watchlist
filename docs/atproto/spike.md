# ATProto / Popfeed Phase 0 Spike

Status: in progress (local dev-env matrix executed; real-PDS/Popfeed UI checks pending)
Date: 2026-12-20 (updated)
Owner: Phase 0 / pre-implementation verification for `docs/ATPROTO_IMPLEMENTATION_PLAN.md`

## Goal

Validate the risky ATProto/Popfeed assumptions before writing production sync code. This spike answers:

- Can we authenticate against a real PDS with the scopes we need?
- Can we write Popfeed-compatible records (`feed.list`, `feed.listItem`, `feed.log`) and does Popfeed display them?
- What is the real delete/hide behavior in Popfeed?
- What do real Popfeed records and system `listType` values look like?
- What OAuth client metadata/callback shape works for hosted and LAN modes?

## Test setup (selected)

Use a split setup:

1. **Local ATProto dev-env (`bluesky-social/atproto`)** for safe, repeatable API/OAuth/write/delete mechanics. This is isolated (local PLC/PDS) and does **not** prove Popfeed indexing/display.
2. **Real Atmosphere account (user-provided)** for read-only record inspection and the Popfeed UI/Activity/system-`listType` checks that require a real, network-visible PDS.

Safety for real-account tests:
- Use a clearly named throwaway list/items (e.g. `codex-test` / `phase0-test`).
- Only mutate records created for this spike; record URIs/CIDs before deleting.
- Do not reorder or modify existing personal lists/items.
- Never commit tokens, passwords, session exports, or app passwords.

## Local dev-env setup (option 2)

From a clone of `bluesky-social/atproto` (Node per `.nvmrc`, pnpm, Docker running):

```sh
pnpm install --frozen-lockfile
pnpm run build
make run-dev-env
```

Expected local services (per dev-env README): PLC `:2582`, PDS `:2583`, AppView `:2584`, Ozone `:2587`, bsync; status at `http://localhost:2581/`.

Dev-env REPL helpers: `status()`, `startPds()`, `mkuser(handle, pdsPort?)`, `user(handle)`.

Use the local PDS for:
- `com.atproto.repo.createRecord` / `putRecord` / `deleteRecord` / `getRecord` / `listRecords` mechanics.
- delete/hide matrix behavior at the repo/API level.
- OAuth endpoint/flow exploration (treat real-PDS behavior as authoritative).

Do **not** use local dev-env as proof that Popfeed displays records or emits Activity.

## Verified read-only findings (2026-12-20)

These were fetched read-only from public ATProto endpoints; no local files/services were mutated.

### Authority / PDS resolution

- `popfeed.social` resolved to DID `did:plc:i6k6scfcdaup4e2va33nkprb`.
- DID document service endpoint (PDS): `https://woodtuft.us-west.host.bsky.network`.
- `com.atproto.repo.describeRepo` confirms Popfeed collections on that repo include:
  - `social.popfeed.feed.list`, `social.popfeed.feed.listItem`, `social.popfeed.feed.post`
  - `social.popfeed.actor.profile`, `social.popfeed.challenge.*`, `social.popfeed.feed.definition`
- Lexicon schemas are published as `com.atproto.lexicon.schema` records in the authority repo.

### Real `feed.list` examples (public, popfeed.social)

Source: `com.atproto.repo.listRecords?repo=did:plc:i6k6scfcdaup4e2va33nkprb&collection=social.popfeed.feed.list&limit=10`

Observed examples (all `listType: "default"`, `ordered: false`, no `itemOrder` present):

| URI rkey | name | listType | ordered | createdAt |
|---|---|---|---|---|
| `3m5tt2l66ds2d` | 2025 The Game Awards Nominees | `default` | false | 2025-11-17T18:09:54.291Z |
| `3ljqigu4uo222` | Best games of 2024 | `default` | false | 2025-03-06T21:58:03.408Z |
| `3ljh33fpdvc2l` | Oscar best picture winners | `default` | false | 2025-03-03T04:05:02.897Z |
| `3ljgltxuggs2w` | 2025 Oscar-Nominated movies | `default` | false | 2025-03-02T23:32:27.375Z |

Note: this confirms schema shape and one real `listType` value, but **not** Popfeed system list types (watchlist/watched/currently-watching). Those must be confirmed from a real Popfeed user account.

### Lexicon confirmations (authority-published)

Fetched via `com.atproto.repo.getRecord` from `did:plc:i6k6scfcdaup4e2va33nkprb` / `com.atproto.lexicon.schema`.

#### `social.popfeed.feed.list`
- key: `tid`
- required: `name`, `createdAt`
- properties: `name` (max 100), `tags` (string[]), `ordered` (bool), `listType` (string, max 50, freeform), `createdAt` (datetime), `itemOrder` (uri[]), `description` (max 500)
- implication: `listType` is freeform in schema; system values are a Popfeed convention to confirm.

#### `social.popfeed.feed.listItem`
- key: `tid`
- required: `identifiers`, `creativeWorkType`, `addedAt`, `listUri`
- notable properties:
  - `status` knownValues: `#finished`, `#in_progress`, `#backlog`, `#abandoned`
  - `listType` string (max 50)
  - `identifiers` ref with `tmdbId`, `imdbId`, `tmdbTvSeriesId`, `seasonNumber`, `episodeNumber`, `isbn*`, `igdbId`, etc. (strings/integers as defined)
  - `watchedEpisodes[]` (`seasonNumber`, `episodeNumber`, optional `tmdbId`)
  - `sourceLogUri` (at-uri)
  - `posterUrl`/`backdropUrl` (uri, marked deprecated in favor of blobs), `poster`/`backdrop` blobs
  - `creativeWorkType` enum includes `movie`, `tv_show`, `tv_season`, `tv_episode`, `book`, `book_series`, `video_game`, `album`, `ep`, `track` (note: some values appear duplicated in schema)
- implication: matches plan assumptions; `status` + list membership model is viable.

#### `social.popfeed.feed.log`
- key: `tid`
- required: `creativeWorkType`, `identifiers`, `experiencedOn`, `createdAt`
- notable properties: `experiencedOn` (`YYYY-MM-DD`), `rating` (1-10), `isRevisit`, `historical`, `reviewUri` (at-uri), `startedOn`, `legacySourceUris`, `tags`, title/poster/genres/mainCredit fields
- identifiers ref: `social.popfeed.defs#identifiers`
- implication: matches plan exactly (`historical` for backfill, separate records for rewatches).

#### `social.popfeed.feed.comment`
- key: `tid`
- required: `text`, `subjectUri`, `createdAt`
- `subjectType` enum: `review`, `list`, `post`, `comment`, `note` (**no `listItem`**)
- uses `subjectUri`/`rootUri` string URIs (not strongRefs)
- implication: confirms plan decision to use `app.creditsroll.watchlist.comment` for per-list-item comments; Popfeed comment cannot target list items.

#### `social.popfeed.defs`
- provides shared `identifiers`, `creativeWorkType`, and status tokens.

#### Notable gaps / to confirm
- `com.atproto.lexicon.schema/social.popfeed.feed.post` record was not found by NSID rkey during this check, but `social.popfeed.feed.post` appears in repo collections; confirm schema location/name during spike.
- Real-account samples captured (2026-12-20, Bluesky-hosted PDS) for lists/listItems/logs/reviews; no `note` or `comment` records present in that account.
- Movie/TV list-item examples still not captured from this account (captured book list items + movie logs/reviews). Need a real watchlist/currently-watching/watched-show sample.

### Real account record observations (2026-12-20)

Source: read-only `com.atproto.repo.listRecords` from the user's real Popfeed-using account on a Bluesky PDS (did/PDS provided in chat; no tokens; public records). Captured after Trakt import, so this reflects the user's actual live lists.

**Lists (system/user list types observed):**

| name | listType | ordered | itemOrder | notes |
|---|---|---:|---:|---|
| Favorites | `default` | false | absent/empty |  |
| Watched Shows | `watched_tv_shows` | false | absent/empty |  |
| Currently Watching Shows | `currently_watching_tv_shows` | false | absent/empty |  |
| Read Books | `read_books` | false | absent/empty | has `tags: []`, `description` |
| Currently Reading | `currently_reading_books` | false | absent/empty | has `tags: []`, `description` |
| Want to Read | `to_read_books` | false | absent/empty | has `tags: []`, `description` |
| Watched Movies | `watched_movies` | (absent) | absent/empty | has `authorDid`, `indexedAt`; no `ordered`/`tags` fields |

Implications:
- Confirmed `listType` values: `default`, `watched_tv_shows`, `currently_watching_tv_shows`, `watched_movies`, `read_books`, `currently_reading_books`, `to_read_books`.
- Naming pattern is `<state>_<media>` (plus `default` for generic/favorites). TV uses `tv_shows` segment.
- Still not observed in this account: movie watchlist, currently-watching movies, want-to-watch movies (names likely follow same pattern but should be confirmed).
- Some list records include extra fields (`authorDid`, `indexedAt`) and omit optional fields (`ordered`, `tags`) — mappers must tolerate this.

**List items (TV shows observed, 100 fetched):**
- Types/counts: 82 `tv_show` / `currently_watching_tv_shows`, 17 `tv_show` / `watched_tv_shows`, 1 `tv_show` / `default`.
- Fields present (common): `identifiers` (`tmdbId`, `imdbId` strings), `creativeWorkType`, `addedAt`, `listUri`, `listType`, `title`.
- Watched/currently-watching items also had: `watchedEpisodes[]`, `startedAt`, `sourceLogUri`; watched items also had `completedAt`.
- `watchedEpisodes` shape: `{ "tmdbId": "...", "seasonNumber": 1, "episodeNumber": 1 }` (includes season 0 specials). 99/100 items had episodes; max 126; avg ~8.7.
- `status` was **not set** on any sampled item (state represented by list membership/listType, not `status` field).
- No `poster`/`posterUrl`/`backdropUrl` on sampled TV items (likely import/source difference).

**List items (books observed earlier):**
- Had poster blob + `posterUrl`/`backdropUrl`, `completedAt`, `mainCredit/mainCreditRole`, `genres`, `description`, `releaseDate`, ISBN identifiers. No `status`, no `watchedEpisodes`.

**Logs (TV shows observed, 30 fetched):**
- All `creativeWorkType=tv_show` (show-level, not episode-level).
- Minimal fields: `creativeWorkType`, `identifiers` (`tmdbId`,`imdbId`), `experiencedOn` (YYYY-MM-DD), `createdAt`, `title`, `historical` (true), `isRevisit` (false).
- No rating/poster/reviewUri/genres/mainCredit on these sampled TV logs.

**Logs (movies observed earlier):** richer metadata (rating, genres, mainCredit, poster/backdrop blobs, `reviewUri`), `historical` not set.

**Reviews (book + movie examples observed):**
- Linked via `log.reviewUri` (movie example confirmed), `rating` 0–10 per schema, `text` can be empty, has `facets/tags/containsSpoilers/isRevisit`, poster blob + URLs.
- Sampled reviews had no `logUri`.

**Not observed in this account:** `note`, `comment`, movie watchlist/currently-watching list types, TV episode-level logs, `status` set on list items, `itemOrder` populated.

## Phase 0 execution checklist

### 0.1 Environment / identities
- [x] Local dev-env running (`http://localhost:2581/` status OK). Used `bluesky-social/atproto` shallow clone in `/tmp/atproto-phase0` (`make run-dev-env`).
- [x] Throwaway local dev-env user created (local PLC/PDS; DID recorded in scratch only, not committed).
- [ ] Real Atmosphere account available for read-only inspection (and optional carefully-scoped write test).
- [ ] Record test DIDs/handles/PDS endpoints in a local scratch note (not committed).

Notes:
- Dev-env required Node version relaxation for this machine (`v26.13.0` vs `.nvmrc` 24 / `devEngines` expecting 26.15.1+); temp clone patched `devEngines.runtime.onFail` to `warn` for local spike only.
- Dev-env is ephemeral/in-memory; the first run was killed by a 120s tool timeout and had to be restarted, losing prior in-memory records. Recreated account/records after restart.

### 0.2 OAuth feasibility (real PDS)
- [x] Confirm OAuth works against target real PDS (hosted flow). Verified on `https://creditsroll.app` (2026-12-21/22) against Bluesky-hosted PDS (`morel.us-east.host.bsky.network`, auth server `bsky.social`): start -> authorize -> callback -> status(linked) -> disconnect worked.
- [x] Verify scopes needed for repo record create/put/delete on:
  - `social.popfeed.feed.list` (create+delete OK)
  - `social.popfeed.feed.listItem` (create+delete OK)
  - `social.popfeed.feed.log` (create+delete OK)
- [x] Verify granular scope support / exact scope strings accepted.
  - Accepted/working scope: `atproto transition:generic` (also advertised by `bsky.social` OAuth server metadata).
  - Note: PAR is required by bsky.social (`require_pushed_authorization_requests: true`) — handled by `@atproto/oauth-client-node`.
- [x] Decide callback/client-metadata URLs:
  - hosted: `GET /api/auth/atproto/client-metadata.json`, `GET /api/auth/atproto/jwks.json`, `GET /api/auth/atproto/callback`, `POST /api/auth/atproto/start`, `POST /api/auth/atproto/disconnect`, `GET /api/auth/atproto/status` under existing `/api` mount.
  - LAN: still pending decision; default to app-password fallback unless localhost OAuth client-id flow is validated.
- [ ] Confirm token/session refresh behavior and storage requirements.

Prod smoke-test (2026-12-22, authenticated, linked account): created throwaway list/item/log then deleted all three successfully via stored OAuth session (`smoke-test` endpoint).

### 0.3 Write/display smoke test (real account, mutating)
- [x] Create throwaway `feed.list` record.
- [x] Create throwaway `feed.listItem` record pointing to that list.
- [x] Create throwaway `feed.log` record for same work.
- [x] Confirm records visible in Popfeed UI (list/library). **Yes** (list + item visible).
- [x] Confirm whether Activity entry is emitted (separate from list visibility). **Yes** (log appeared in diary/history and Activity entry appeared).
- [x] Record URIs/CIDs and cleanup actions.

Result (2026-12-20, real Bluesky-hosted account, Popfeed UI):
- Created (throwaway, `default` list / movie item / historical log):
  - `at://<did>/social.popfeed.feed.list/3n55qdjiyp62l`
  - `at://<did>/social.popfeed.feed.listItem/3n55qeepteh27`
  - `at://<did>/social.popfeed.feed.log/3n55qevfkah2d`
- Popfeed UI: list visible, item visible, log visible in diary/history, **Activity entry emitted** for the write.
- Cleanup: completed by user with fixed delete commands; test entries confirmed gone.

### 0.4 Delete/hide matrix

Run each case and record observed behavior (API + Popfeed UI where applicable).

Local dev-env results below are **repo/API-level only** (local PDS, no Popfeed appview/UI). Key delete cases were manually confirmed in Popfeed UI (2026-12-22); remaining cases are deferred (not required for Phase A).

| Case | Action | API result (local dev-env) | Popfeed list/library | Popfeed diary/activity | Notes |
|---|---|---|---|---|---|
| D1 | Delete `listItem` record | `deleteRecord` 200; subsequent `getRecord` 400 | confirmed removed (manual, 2026-12-22) | n/a | No repo-level cascade; record simply gone. |
| D2 | Remove item URI from `list.itemOrder` only (item still exists) | `putRecord` on list 200 (add URI) then 200 (clear `itemOrder`); item `getRecord` still 200 | deferred | deferred | API-level only; not required for Phase A. Item membership/order metadata is independent from item record existence. |
| D3 | Change `listItem.status` (`#backlog` -> `#in_progress` -> `#finished` -> `#abandoned`) | Each `putRecord` 200; new CID per change; same URI/rkey | deferred | deferred | API-level only; not required for Phase A. Real sampled items had no `status` (state carried by listType/membership). |
| D4 | Change `listItem.listUri` in place | `putRecord` 200 (URI unchanged, CID changed) | deferred | deferred | API-level only; defer to Phase D. Prefer D5 (create new + delete old) for moves unless UI proves in-place move is clean. |
| D5 | Create new list item in target list + delete old item | create 200, delete 200 | deferred | deferred | API-level only; defer to Phase D. Default move strategy (unambiguous). |
| D6 | Delete referenced `feed.log` | `deleteRecord` 200; subsequent `getRecord` 400 | n/a | confirmed removed (manual, 2026-12-22) |  |
| D7 | Delete `feed.review` referenced by `log.reviewUri` (if used) | review created 200, log referencing `reviewUri` created 200, review deleted 200; log still exists (200) and still contains dangling `reviewUri` | deferred | deferred | API-level only; not required for Phase A. Consumers must tolerate missing review targets. |
| D8 | Delete `feed.comment` (supported subject types only) | create comment (`subjectType=list`) 200; delete 200; `getRecord` 400 after delete. Also created comment with `subjectType="listItem"`: accepted by local dev-env (200, `validationStatus=unknown`) | deferred | deferred | API-level only; not required for Phase A. **Do not** test `subjectType=listItem` on real PDS (schema excludes it). |
| D9 | Delete list record with items still referencing it | delete list 200; item still exists (200) with dangling `listUri` pointing to deleted list | confirmed list removed (manual, 2026-12-22) | n/a | No referential integrity enforcement at PDS/repo level; consumers must tolerate dangling refs. |

### 0.5 Real record capture (read-only)

Use a real Popfeed-using account (your own) and capture sanitized samples:

- [x] `social.popfeed.feed.list` (confirm system list types / naming) — captured (7 lists)
- [x] `social.popfeed.feed.listItem` — captured (100 TV items; book items seen earlier)
- [x] `social.popfeed.feed.log` — captured (TV show-level logs + earlier movie logs)
- [x] `social.popfeed.feed.review` — captured (book/movie review examples)
- [x] `social.popfeed.feed.note` — checked (none in this account)
- [x] `social.popfeed.feed.comment` — checked (none in this account)

Questions to answer from samples:
- What exact `listType` values does Popfeed create/use for Watchlist / Watched / Currently Watching / typed variants?
- Are IDs always strings (`tmdbId`/`imdbId`) as schema indicates?
- How are TV episodes represented (`creativeWorkType`, identifiers, `watchedEpisodes`)?
- Are `posterUrl`/`backdropUrl` present, and are blob fields used?
- How large do `itemOrder` / `watchedEpisodes` get in practice?

### 0.6 Decisions to record

- [~] OAuth scopes + client metadata/callback URLs (hosted/LAN). Hosted settled (`atproto transition:generic`, PAR required by bsky.social; client metadata/JWKS/callback/start/disconnect/status routes under `/api/auth/atproto/*`). LAN strategy still pending (default: app-password fallback unless localhost OAuth client-id flow validated).
- [x] DID-canonical identity confirmed; handle display/lookup only.
- [~] System `listType` mapping table. Observed: `default`, `watched_tv_shows`, `currently_watching_tv_shows`, `watched_movies`, `read_books`, `currently_reading_books`, `to_read_books`. Still unconfirmed: movie watchlist, currently-watching movies, want-to-watch movies, abandoned/maybe equivalents (if any).
- [ ] "Maybe/Someday" representation (Popfeed list type vs local-only).
- [x] Delete semantics for mirrored records (delete record vs move/remove membership). **Delete the ATProto record** (confirmed: deleted listItem/log/list disappear in Popfeed UI, manual 2026-12-22). For list moves, default to D5 (create new item + delete old) at Phase D; defer D4 in-place `listUri` rewrite unless proven clean.
- [ ] Whether to cross-post local comments as `feed.note` in addition to `app.creditsroll.watchlist.comment`.

## Command cookbook

### Resolve handle -> DID (real network)

```sh
curl -s 'https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=<handle>'
```

### Inspect DID doc (PLC)

```sh
curl -s 'https://plc.directory/<did>'
```

### List records (public/read-only)

```sh
PDS='https://<pds-host>'
DID='did:plc:<...>'

curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.list&limit=50"
curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.listItem&limit=50"
curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.log&limit=50"
curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.review&limit=20"
curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.note&limit=20"
curl -s "$PDS/xrpc/com.atproto.repo.listRecords?repo=$DID&collection=social.popfeed.feed.comment&limit=20"
```

### List published lexicon schemas (authority repo)

```sh
curl -s 'https://woodtuft.us-west.host.bsky.network/xrpc/com.atproto.repo.listRecords?repo=did:plc:i6k6scfcdaup4e2va33nkprb&collection=com.atproto.lexicon.schema&limit=100'
```

### Local dev-env repo writes (example shape)

```sh
PDS='http://localhost:2583'
# Obtain ACCESS_JWT via com.atproto.server.createSession against local dev-env.

curl -s -X POST "$PDS/xrpc/com.atproto.repo.createRecord" \
  -H "Authorization: Bearer $ACCESS_JWT" \
  -H 'Content-Type: application/json' \
  -d '{
    "repo": "<did>",
    "collection": "social.popfeed.feed.list",
    "record": {
      "$type": "social.popfeed.feed.list",
      "name": "phase0-test",
      "listType": "default",
      "ordered": false,
      "createdAt": "2026-12-20T00:00:00.000Z"
    }
  }'
```

Use the returned URI/CID for follow-up `putRecord`/`deleteRecord` matrix steps.

## Execution log (2026-12-20, local dev-env)

Environment:
- `bluesky-social/atproto` shallow clone at `/tmp/atproto-phase0`
- Local PDS `http://localhost:2583` (PLC `:2582`, status endpoint `:2581`)
- Throwaway local account created via invite + `com.atproto.server.createAccount` (credentials kept only in `/tmp`, not committed)

Records created (all `validationStatus: "unknown"` on local dev-env):
- `social.popfeed.feed.list` (name=`phase0-test`, `listType=default`, `ordered=false`)
- `social.popfeed.feed.listItem` (movie, tmdb/imdb identifiers, `status=#backlog`, `listUri` -> test list, `posterUrl` set)
- `social.popfeed.feed.log` (movie, tmdb/imdb identifiers, `experiencedOn=2026-12-20`, `historical=true`, `rating=9`)

Matrix outcomes (API-level):
- Status transitions (`#backlog/#in_progress/#finished/#abandoned`) accepted via `putRecord`.
- `itemOrder` can be set/cleared without affecting item record existence.
- `listUri` can be rewritten in place (dangling refs possible; no PDS referential integrity).
- Deleting list with items referencing it leaves dangling `listUri` item.
- Deleting log/listItem/comment removes record (`getRecord` -> 400 after delete).
- Comment with `subjectType=list` accepted; comment with `subjectType=listItem` also accepted by dev-env but this is **not** schema-valid evidence (no Popfeed lexicon validation loaded).

## Findings / decisions (fill in during execution)

- OAuth scopes accepted: `atproto transition:generic` (verified on bsky.social/Bluesky-hosted PDS; list/listItem/log create+delete succeeded)
- OAuth client metadata/callback URLs chosen: hosted under `APP_URL` at `/api/auth/atproto/client-metadata.json`, `/api/auth/atproto/jwks.json`, `/api/auth/atproto/callback`, `/api/auth/atproto/start`, `/api/auth/atproto/disconnect`, `/api/auth/atproto/status`
- LAN strategy (OAuth localhost vs app-password fallback): pending (default recommendation: app-password fallback for LAN)
- DID identity: canonical by DID; handle is display/lookup only.
- System `listType` values observed (partial): `default`, `watched_tv_shows`, `currently_watching_tv_shows`, `watched_movies`, `read_books`, `currently_reading_books`, `to_read_books`. Still unconfirmed: movie watchlist, currently-watching movies, want-to-watch movies, abandoned/maybe equivalents (if any).
- Popfeed displays third-party list/listItem/log writes: **yes** (real account smoke test 2026-12-20: list, listItem, log all visible in Popfeed UI)
- Popfeed Activity emitted for third-party writes: **yes** (Activity entry appeared for the smoke-test log/write)
- Delete matrix summary: repo/API mechanics verified locally (D1-D9). Popfeed UI delete behavior manually confirmed (2026-12-22): deleting `listItem` / `log` / `list` records removes them from Popfeed. D2-D5/D7/D8 UI checks deferred (not required for Phase A); D4/D5 move semantics deferred to Phase D (default to D5 create-new+delete-old).
- Delete semantics decision: **delete the ATProto record** for mirrored removals. For moves, prefer create-new+delete-old (D5) over in-place `listUri` rewrite (D4) until proven otherwise.
- Schema drift / surprises:
  - Local dev-env PDS accepted unknown Popfeed NSID records with `validationStatus: "unknown"` (no lexicon validation). Real hosted PDS behavior may differ.
  - `feed.comment` schema excludes `listItem` subjectType (confirmed), but unvalidated PDS accepted it; do not rely on this.
  - `feed.list.itemOrder` / `listUri` have no repo-level referential integrity.
  - Dev-env is ephemeral/in-memory; process timeout killed it once and state was lost.
  - Real account data shows state carried primarily by `listType`/list membership; `status` was absent on sampled TV items (even though schema supports it). Mapping should treat `status` as optional and prefer listType+membership.
  - TV `listItem` records can include large `watchedEpisodes` arrays (max 126 observed) and `sourceLogUri`/`startedAt`/`completedAt`; movie/book items may have different field sets.
  - TV logs observed as show-level `historical:true` minimal records (no rating/poster/reviewUri), while movie logs were richer. Import mapping must handle both shapes.
- Go/no-go for Phase A: **go**. OAuth+scope+record write/delete verified on prod (`creditsroll.app`) against real Bluesky PDS (2026-12-22). Key delete semantics confirmed in Popfeed UI (2026-12-22). Remaining before full publish rollout: token refresh/session-restore durability over time, movie-watchlist/currently-watching-movies listType confirmation, LAN OAuth/app-password strategy, and Phase A hardening (persistent OAuth state store durability, explicit claim-confirm UX polish, handle/PDS capture).

## References

- `docs/ATPROTO_PORTABILITY.md`
- `docs/ATPROTO_IMPLEMENTATION_PLAN.md`
- Popfeed authority DID: `did:plc:i6k6scfcdaup4e2va33nkprb` (`popfeed.social`)
- ATProto dev-env: `https://github.com/bluesky-social/atproto/tree/main/packages/dev-env`
- Bluesky PDS distribution: `https://github.com/bluesky-social/pds`
