# ATProto / Popfeed Implementation Plan

Companion to [`ATPROTO_PORTABILITY.md`](./ATPROTO_PORTABILITY.md). This is the build plan for making Creditsroll (`creditsroll.app`) interoperate with Popfeed by writing/reading ATProto records in each user's own repo.

## Goals

- A user can sign in with an existing Atmosphere account and link it to their Creditsroll account.
- Creditsroll can import the user's existing Popfeed data.
- Creditsroll can publish local watchlist/diary state as Popfeed-compatible records.
- Creditsroll keeps SQLite as the query projection and home of private data.
- Comments and person recommendations use `app.creditsroll.*` lexicons.

## Non-goals (initial)

- Running our own PDS/AppView.
- Replacing SQLite with the PDS as the read path.
- Firehose/Jetstream consumer before the single-user pilot works.
- Poster blob uploads.
- Multi-account migration tooling.

## Current codebase touchpoints

- Control-plane DB/models: `models/meta/*`, `migrations/meta/*`, `api/meta_db.js`
- Tenant DB/models: `models/*`, `migrations/*`, `api/tenants/manager.js`
- Auth/session: `api/auth/*`, `server.js`, `frontend` auth pages
- Watchlist domain: `api/api.js`, `api/routes/lists.js`, `api/watchlist_filters.js`, `models/watchable.js`, `models/episode.js`, `models/list.js`
- People/recs: `models/person.js`, `models/watchable_person.js`, `api/people_service.js`, `api/routes/people.js`
- Export/migration: `api/routes/export.js`, `api/migration/convert_legacy.js`
- Frontend: `frontend/src/App.jsx`, `Watchlist*.jsx`, `HideButton.jsx`, `ShowHiddenButton.jsx`, `PeopleSettings.jsx`

## Phase 0 — Spike / verification (before code that writes)

**Outcome:** known-good answers for the risky assumptions.

- Create a throwaway Atmosphere account and a throwaway Creditsroll tenant.
- Confirm OAuth works against a real PDS with the scopes we need (`repo` record create/put/delete for the target collections; verify granular scope support).
- Write a `feed.list`, `feed.listItem`, and `feed.log` record manually; confirm Popfeed displays them. Record whether Activity is emitted.
- Run the delete/hide matrix (see decisions doc): delete listItem; remove from `itemOrder` only; status change; `listUri` change vs create-new+delete-old; delete referenced log; delete comment.
- Capture real record examples from a public repo with:
  - `com.atproto.repo.listRecords?repo=<did>&collection=social.popfeed.feed.listItem&limit=10`
  - same for `list`, `log`, `review`, `comment`.
- Confirm current system `listType` values Popfeed expects/creates.
- Decide the exact OAuth client metadata/callback URLs for hosted and LAN modes.

Deliverable: a short note appended to `ATPROTO_PORTABILITY.md` or `docs/atproto/spike.md` with findings.

## Phase A — Identity and OAuth

**Outcome:** a user can connect an Atmosphere account; Creditsroll stores a DID-linked session.

### Backend

- Add control-plane model/migration `AtprotoIdentity`:
  - `account_id` (FK), `did` (unique), `handle`, `pds_url`
  - `encrypted_session` (JSON/text, encrypted at rest), `scopes`
  - `claimed_at`, `last_verified_at`, `revoked_at`
- Add `AppConfig` key for one-time claim guard (`atproto.claimed_account_id`) or derive from `AtprotoIdentity` count + account count.
- Add `api/atproto/oauth.js` (or `api/auth/atproto.js`):
  - resolve handle → DID → DID doc → PDS
  - build OAuth client metadata (served at a stable HTTPS route)
  - start login, callback, session restore/refresh
  - store sessions encrypted; never log tokens
- Add routes:
  - `POST /api/auth/atproto/start` (handle input)
  - `GET /api/auth/atproto/callback`
  - `POST /api/auth/atproto/disconnect`
  - `GET /api/auth/atproto/status`
- One-time claim flow:
  - callback resolves DID
  - if no identity exists and exactly one unlinked local account exists, create a pending claim and require explicit confirmation
  - on confirm, link DID to that account and mark claimed
  - subsequent logins map DID → account directly
- CLI scripts:
  - `scripts/atproto-link.js --did <did> --account <id>` (writes only after verifying DID format; intended for operator use after OAuth returned the DID)
  - `scripts/atproto-unlink.js --account <id>`

### Frontend

- Settings/auth UI: "Sign in with Atmosphere" (handle input), connection status, disconnect.
- First-login claim confirmation screen.
- Keep existing email/passkey/device auth working during rollout.

### Tests

- handle resolution/DID validation
- claim allowed only once / only for the single unlinked account case
- callback rejects mismatched DID
- encrypted session not present in export payloads

## Phase B — Lexicons, mappers, and record store

**Outcome:** Creditsroll can build/validate Popfeed and `app.creditsroll.*` records deterministically.

### Lexicon assets

- Vendor authority schemas for:
  - `social.popfeed.feed.list`, `listItem`, `log`, `review`, `note`, `comment`
  - `social.popfeed.defs` / richtext/embed refs they require
- Vendor/publish our own:
  - `app.creditsroll.watchlist.comment`
  - `app.creditsroll.watchlist.recommendation`
- Store under `lexicons/` with source metadata (DID, CID/hash, fetched-at).

### Code

- Add `api/atproto/lexicons/` (JSON schemas) and a small validation helper.
- Add `api/atproto/records/` mappers:
  - `listMapper.js` — local List ↔ `feed.list`
  - `listItemMapper.js` — Watchable/membership ↔ `feed.listItem`
  - `logMapper.js` — Viewing ↔ `feed.log`
  - `reviewMapper.js` / `noteMapper.js` as needed
  - `commentMapper.js` — local comment ↔ `app.creditsroll.watchlist.comment`
  - `recommendationMapper.js` — local recommendation ↔ `app.creditsroll.watchlist.recommendation`
- Deterministic rkeys:
  - lists/items: stable hash or tid stored at creation
  - logs: tid recorded locally (or deterministic key from work + experiencedOn + sequence for same-day rewatches)
- Normalizers:
  - IMDb integer → `tt...` string
  - year/releaseDate formatting
  - TMDb/IMDb identifiers into Popfeed `identifiers`

### Tenant schema

- Migration/model `AtRecordLink`:
  - `collection`, `rkey`, `uri`, `cid`, `rev`
  - `local_table`, `local_id`, `direction` (`out`/`in`/`both`)
  - `last_pushed_at`, `last_pulled_at`, `sync_error`
- Migration/model `AtOutbox`:
  - `op` (`create`/`put`/`delete`), `collection`, `rkey`, `payload_json`
  - `local_table`, `local_id`, `attempts`, `next_attempt_at`, `last_error`, `status`

### Tests

- mapper golden tests (local row → expected record)
- invalid records rejected before write
- IMDb/TMDb normalization
- rkey stability/idempotency

## Phase C — Import (read-only)

**Outcome:** existing Popfeed data appears in Creditsroll without publishing anything.

- Add `api/atproto/import.js`:
  - list records by collection from the user's PDS (`com.atproto.repo.listRecords`)
  - page through cursors
  - map into local Lists/Watchables/Viewings/notes
- Matching strategy:
  1. TMDb ID
  2. IMDb ID
  3. normalized title + year + media type
  4. otherwise create new local row, flagged as imported
- Store `AtRecordLink` for every imported record.
- UI: "Import from Popfeed" button with dry-run summary (counts, unmatched, conflicts).
- Do not delete local data during import.

Tests:
- idempotent re-import
- duplicate detection
- partial/cursor resume
- unmapped records reported, not dropped silently

## Phase D — Lists and list items outbox

**Outcome:** local list/watchlist changes sync to Popfeed records.

### Local model changes

- Introduce explicit list memberships (recommended): `WatchableListMembership` (or equivalent) so a work can be in multiple lists. If deferred, document the one-list constraint and keep `Watchable.list_id` as the source.
- Add/confirm state fields needed for status mapping (`status` / state enum) rather than overloading `hidden`.

### Sync

- Add `api/atproto/outbox.js` worker:
  - drain pending outbox rows with backoff
  - call `createRecord`/`putRecord`/`deleteRecord`
  - record URI/CID/rev in `AtRecordLink`
  - on conflict, re-read remote record and reapply local-wins/private-wins policy
- Emit outbox entries from list/watchable mutations (route/service layer, not ad hoc in controllers).
- Handle `list.itemOrder` as a list-level record update (debounced/coalesced).
- Respect PDS rate limits; batch large backfills (the Jellyfin plugin's ~400/day cap is a useful safety reference until we measure real limits).

### Backfill

- "Publish to Popfeed" dry-run: counts per collection, records missing identifiers, records that would create new lists.
- Backfill order: lists → list items → logs/reviews.
- Mark historical imports with `historical: true` for logs.

Tests:
- create/update/delete list item produces correct outbox op
- idempotent replay
- reorder coalesces into one list put
- conflict path re-reads and retries

## Phase E — Diary, viewings, and reviews

**Outcome:** watch history is representable as Popfeed diary entries.

### Schema

- Add `watched_at` to `Episode` (nullable, set when marked watched).
- Add `Viewings` table:
  - `watchable_id`, `episode_id` nullable
  - `experienced_on` (date), `watched_at` datetime nullable
  - `is_revisit`, `rating` nullable
  - `source` (`local`/`imported`/`backfill`)
  - `log_uri`, `log_cid`
- Keep `Episode.watched` for compatibility but derive/display from viewings where present.

### Behavior

- Marking watched creates a viewing (and log outbox entry).
- Rewatch creates another viewing (`isRevisit` when prior viewing exists).
- Backfill creates at most one `historical` log per known viewing; do not guess episode dates.
- Review/comment text maps to `feed.review`/`feed.note` as decided; keep local fields until cutover.

## Phase F — Sync back and cutover

**Outcome:** changes made in Popfeed appear locally.

- Poll user's PDS collections on login / periodic refresh (no Jetstream required first).
- Apply remote changes through the same mappers in reverse.
- Conflict policy:
  - mirrored public fields: PDS wins by default, except local-unsynced outbox ops win until acknowledged
  - private local fields: local wins
  - deletes: require tombstone/absence handling; never resurrect from stale local projection without an outbox op
- Cutover per collection behind feature flags:
  - `atproto.import.enabled`
  - `atproto.publish.lists`
  - `atproto.publish.logs`
  - `atproto.publish.recommendations`

## Phase G — Creditsroll lexicons (comments/recommendations)

**Outcome:** person recommendations and per-item comments are portable in our namespace.

- Add local models/routes for comments and recommendations (or extend existing person/comment surfaces).
- Publish `app.creditsroll.watchlist.comment` and `app.creditsroll.watchlist.recommendation` records.
- Add person external IDs (`tmdb_person_id`, `imdb_person_id`, optional `atproto_did` for person-as-account case).
- UI: per-item comment thread (local-first, syncs out); recommendation editor that stores structured person refs.

## UI/UX changes

- Auth/settings: Atmosphere connect/disconnect/status.
- Watchlist state controls: replace Hide/Show Hidden with state/list filters.
- Item actions: Move to…, Remove from list, Delete diary entry, Delete everything.
- Import/publish panel: dry-run summary, progress, last sync, errors.
- Person UI: show/edit external IDs and recommendation source.

## Security and ops

- Encrypt OAuth sessions at rest; exclude from `/api/export`.
- CSRF/state/PKCE checks on OAuth flows.
- Rate-limit auth/start/callback endpoints.
- Never trust handle as identity; store DID.
- Log record URIs/CIDs and sync errors, not secrets.
- Make outbox idempotent; safe to retry after crash.
- Backups: SQLite remains authoritative for private data; public data can be re-imported from PDS.

## Rollout

1. Land Phase 0 findings.
2. Ship A behind a config flag (`ATPROTO_ENABLED`).
3. Ship C (import) before D (publish) so users get value without public writes.
4. Enable publish for the single operator account first.
5. Add backfill limits and monitoring before any multi-user rollout.

## Open implementation decisions

- Own lexicon namespace host: confirm `creditsroll.app` DNS layout for `app.creditsroll.*` authority.
- Where to host OAuth client metadata in local/LAN mode.
- Whether to make Atmosphere the only web login after claim, or keep email/passkey as fallback.
- "Maybe" list representation: dedicated Popfeed list type vs local-only list plus status.
- Membership model: add join table now (preferred) or defer.
- Comment visibility: local-only until Popfeed can read our lexicon, or cross-post notes.