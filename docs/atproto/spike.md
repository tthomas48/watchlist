# ATProto / Popfeed Phase 0 Spike

Status: draft (execution checklist + verified read-only findings)
Date: 2026-12-20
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
- No real `listItem`/`log`/`review`/`comment` samples captured yet from a regular Popfeed user account.

## Phase 0 execution checklist

### 0.1 Environment / identities
- [ ] Local dev-env running (`http://localhost:2581/` status OK).
- [ ] Throwaway local dev-env user created.
- [ ] Real Atmosphere account available for read-only inspection (and optional carefully-scoped write test).
- [ ] Record test DIDs/handles/PDS endpoints in a local scratch note (not committed).

### 0.2 OAuth feasibility (real PDS)
- [ ] Confirm OAuth works against target real PDS (hosted flow).
- [ ] Verify scopes needed for repo record create/put/delete on:
  - `social.popfeed.feed.list`
  - `social.popfeed.feed.listItem`
  - `social.popfeed.feed.log`
- [ ] Verify granular scope support / exact scope strings accepted.
- [ ] Decide callback/client-metadata URLs:
  - hosted (proposed): `GET /api/auth/atproto/client-metadata.json`, `GET /api/auth/atproto/callback`, `POST /api/auth/atproto/start`, `POST /api/auth/atproto/disconnect`, `GET /api/auth/atproto/status` under existing `/api` mount.
  - LAN: confirm localhost OAuth client-id exception viability; otherwise document app-password fallback as LAN-only path.
- [ ] Confirm token/session refresh behavior and storage requirements.

### 0.3 Write/display smoke test (real account, mutating)
- [ ] Create throwaway `feed.list` record.
- [ ] Create throwaway `feed.listItem` record pointing to that list.
- [ ] Create throwaway `feed.log` record for same work.
- [ ] Confirm records visible in Popfeed UI (list/library).
- [ ] Confirm whether Activity entry is emitted (separate from list visibility).
- [ ] Record URIs/CIDs and cleanup actions.

### 0.4 Delete/hide matrix

Run each case and record observed behavior (API + Popfeed UI where applicable).

| Case | Action | API result | Popfeed list/library | Popfeed diary/activity | Notes |
|---|---|---|---|---|---|
| D1 | Delete `listItem` record |  |  |  |  |
| D2 | Remove item URI from `list.itemOrder` only (item still exists) |  |  |  |  |
| D3 | Change `listItem.status` (`#backlog` -> `#in_progress` -> `#finished` -> `#abandoned`) |  |  |  |  |
| D4 | Change `listItem.listUri` in place |  |  |  |  |
| D5 | Create new list item in target list + delete old item |  |  |  | compare to D4 |
| D6 | Delete referenced `feed.log` |  |  |  |  |
| D7 | Delete `feed.review` referenced by `log.reviewUri` (if used) |  |  |  |  |
| D8 | Delete `feed.comment` (supported subject types only) |  |  |  | comment has no `listItem` subjectType |
| D9 | Delete list record with items still referencing it |  |  |  |  |

### 0.5 Real record capture (read-only)

Use a real Popfeed-using account (your own) and capture sanitized samples:

- [ ] `social.popfeed.feed.list` (confirm system list types / naming)
- [ ] `social.popfeed.feed.listItem`
- [ ] `social.popfeed.feed.log`
- [ ] `social.popfeed.feed.review`
- [ ] `social.popfeed.feed.note`
- [ ] `social.popfeed.feed.comment`

Questions to answer from samples:
- What exact `listType` values does Popfeed create/use for Watchlist / Watched / Currently Watching / typed variants?
- Are IDs always strings (`tmdbId`/`imdbId`) as schema indicates?
- How are TV episodes represented (`creativeWorkType`, identifiers, `watchedEpisodes`)?
- Are `posterUrl`/`backdropUrl` present, and are blob fields used?
- How large do `itemOrder` / `watchedEpisodes` get in practice?

### 0.6 Decisions to record

- [ ] OAuth scopes + client metadata/callback URLs (hosted/LAN).
- [ ] DID-canonical identity confirmed; handle display/lookup only.
- [ ] System `listType` mapping table.
- [ ] "Maybe/Someday" representation (Popfeed list type vs local-only).
- [ ] Delete semantics for mirrored records (delete record vs move/remove membership).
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

## Findings / decisions (fill in during execution)

- OAuth scopes accepted:
- OAuth client metadata/callback URLs chosen:
- LAN strategy (OAuth localhost vs app-password fallback):
- System `listType` values observed:
- Popfeed displays third-party list/listItem/log writes: yes/no/partial
- Popfeed Activity emitted for third-party writes: yes/no/partial
- Delete matrix summary:
- Schema drift / surprises:
- Go/no-go for Phase A:

## References

- `docs/ATPROTO_PORTABILITY.md`
- `docs/ATPROTO_IMPLEMENTATION_PLAN.md`
- Popfeed authority DID: `did:plc:i6k6scfcdaup4e2va33nkprb` (`popfeed.social`)
- ATProto dev-env: `https://github.com/bluesky-social/atproto/tree/main/packages/dev-env`
- Bluesky PDS distribution: `https://github.com/bluesky-social/pds`
