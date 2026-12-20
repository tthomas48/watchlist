# ATProto / Popfeed Integration

Status: decisions captured 2026-12-14. Not yet implemented.

## Context

Creditsroll (`creditsroll.app`) is a watchlist, diary, and playback app. We are integrating with **Popfeed**, an ATProto media-logging app, as a **third party**: we write records conforming to Popfeed's lexicons into each user's ATProto repository, and read public records back. We are not the Popfeed namespace authority and cannot publish or change `social.popfeed.*` lexicons.

Priorities: **portability** and **interoperability**. Public watch history is acceptable. Local-only/offline operation is not a requirement.

### What ATProto gives us (and what it doesn't)

- OAuth grants scoped access to a user's **own repo**. We can create records in `social.popfeed.feed.*` collections; the PDS does not require us to own the NSID.
- OAuth does **not** grant a social read feed. Reading other people's diaries/comments is public data via an AppView or the firehose, not via anyone's permission.
- Direct writes to a user's repo show up in Popfeed lists, but Popfeed's *Activity* entries are reportedly only created when Popfeed's own server writes the record (observed by the Jellyfin Atmosphere Sync plugin). Treat "shows in lists" and "shows in Activity" as separate validation targets.
- ATProto lexicons are schemas, not a database. We still need a local query projection for sorting, filtering, joins, and fast client reads.

## Identity and auth

- Users bring an existing ATProto account. No app-provisioned DIDs or PDS.
- Web auth is ATProto OAuth (`@atproto/oauth-client-node`, DPoP, PKCE). OAuth needs a public HTTPS client-metadata URL and callback.
- App-password fallback remains for LAN-only self-hosting; never prefer it on a hosted deployment.
- The handle is display/lookup only. Identity is the **DID**; always resolve DID → PDS from the DID document.
- OAuth sessions are sensitive: encrypt at rest, keep them out of exports.
- TV/device clients keep the existing bearer-token flow; the server acts on the linked OAuth session.
- **One-time claim (current install):** after the first Atmosphere login, if exactly one unlinked local account exists, show a single confirmation to link it. Record the claim in `AppConfig`/`AtprotoIdentity`. Later logins resolve DID → account. No multi-account mapping table is needed now.
- CLI one-shot mapping is acceptable for the current single-tenant install: `atproto:link --did <did> --account <id>` and `atproto:unlink`. The link is always written from the OAuth-returned DID, never from the handle alone.

## Data ownership

The user's repo is the canonical copy of **public** data. The tenant SQLite DB remains the query projection, cache, and home of private data.

Public/mirrored to ATProto:
- Lists → `social.popfeed.feed.list`
- Watchlist items → `social.popfeed.feed.listItem`
- Diary/viewings → `social.popfeed.feed.log`
- Ratings/reviews → `social.popfeed.feed.review` and `log.rating`
- Optional notes → `social.popfeed.feed.note`

Stays local/private:
- Accounts, email/passkeys, sessions, API tokens, device logins, email tokens
- Streaming access, receiver settings, Google TV configuration
- Vote sessions, participants, casts, token hashes
- Notifications and vote-code index
- Poster cache, Trakt metadata cache, streaming snapshots
- Local UI state (mute/hide filter), playback state

## Lexicons

- Popfeed schemas are vendored from the namespace authority (`did:plc:i6k6scfcdaup4e2va33nkprb`, `popfeed.social`), pinned by CID and validated before writes. The community GitHub repo may lag the live set.
- Our own namespace is `app.creditsroll.*` (domain `creditsroll.app`).
- Own lexicons are needed for:
  - `app.creditsroll.watchlist.comment` — per-item comments. Popfeed's `feed.comment` has no `listItem` subject type.
  - `app.creditsroll.watchlist.recommendation` — person recommendations. Popfeed has no person/credit record; `mainCredit` is a single string.

### Comment (proposed)

```json
{
  "$type": "app.creditsroll.watchlist.comment",
  "subject": { "uri": "at://did:plc:me/social.popfeed.feed.listItem/3kitem", "cid": "bafy..." },
  "root":    { "uri": "at://.../listItem/3kitem", "cid": "bafy..." },
  "parent":  { "uri": "at://.../comment/3kparent", "cid": "bafy..." },
  "text": "Episode 4 is where it clicks.",
  "facets": [],
  "createdAt": "2026-12-14T18:12:00.000Z"
}
```

- `subject`, `root`, and `parent` are strongRefs (`{uri, cid}`) to detect stale/deleted targets.
- `facets` should remain compatible with `app.bsky.richtext.facet` for mentions/links.
- Popfeed will not render this. If Popfeed visibility matters, optionally emit a `feed.note` cross-post while keeping structured data in our collection.

### Recommendation (proposed)

```json
{
  "$type": "app.creditsroll.watchlist.recommendation",
  "subject": { "uri": "at://did:plc:me/social.popfeed.feed.listItem/3kitem", "cid": "bafy..." },
  "person": { "name": "Greta Gerwig", "tmdbPersonId": "139670", "role": "director" },
  "recommendedBy": "did:plc:friend",
  "note": "If you liked Lady Bird, this is the one.",
  "createdAt": "2026-12-14T18:15:00.000Z"
}
```

- Distinguish ATProto recommenders (a friend, DID) from creative-work people (actor/director, TMDb/IMDb ID).
- The local `Person` model has no external IDs today; add TMDb/IMDb person IDs for dedupe.
- Normalize to a separate person record later if the person shape grows.

## State model: hide / delete

ATProto has no visibility flag in Popfeed's schemas. "Hide" is a state move, not a privacy setting.

States: **Watchlist**, **Maybe/Someday**, **Currently Watching**, **Finished**, **Abandoned**. Map to `listItem.status` (`#backlog`, `#in_progress`, `#finished`, `#abandoned`) plus list membership.

Distinct actions:
- **Hide** → move out of the active list into Maybe or Abandoned. Diary stays.
- **Remove from list** → delete that list membership; diary stays.
- **Delete diary entry** → delete the `feed.log`; list item may remain.
- **Delete everything** → remove list memberships, logs, reviews, comments, and recommendations with explicit confirmation.

A work in multiple lists has multiple `listItem` records. Deleting one membership must not delete the work or its logs.

### UI impact

The current `hidden` boolean is wired through the model, API filters, voting pool, and frontend toggle (`HideButton`, `ShowHiddenButton`, `watchlist.hidden` localStorage, `?hidden=true`). Replacing it means:
- **HideButton → "Move to…" menu** with the states above.
- **ShowHiddenButton → state/list filter chips or tabs**.
- Separate destructive actions for remove/delete-log/delete-everything.
- Migration: move existing `hidden = true` rows into Maybe (or Abandoned), keep the column as a deprecated fallback for one release.
- Voting pool: exclude Abandoned and Maybe by default (preserve current hidden behavior).

## Popfeed record mapping

| Local data | Record | Notes |
|---|---|---|
| `Lists` | `feed.list` | `listType` drives discovery; Popfeed system lists include watchlist/watched/currently-watching patterns |
| `Watchables` | `feed.listItem` | TMDb/IMDb identifiers, title, posterUrl, genres, status, `watchedEpisodes`, `sourceLogUri` |
| Watched `Episodes` | `feed.listItem.watchedEpisodes[]` + one `feed.log` per viewing | Update items with `swapRecord`; dedupe by TMDb ID |
| `Watchable.comment` | `feed.review` text and/or `listItem.description` | `log.reviewUri` points at the review |
| Rating (future) | `feed.log.rating` or `feed.review.rating` | Note 1–10 vs 0–10 inconsistency across record types |
| Per-item comment (ours) | `app.creditsroll.watchlist.comment` | No Popfeed listItem comment subject exists |
| Recommendation (ours) | `app.creditsroll.watchlist.recommendation` | No Popfeed person record exists |
| `moods`, `hidden`, `noautoadvance`, streaming snapshot | local only | No Popfeed field |
| Vote sessions, settings, streaming access, devices, tokens | local only | Private/secret/ephemeral |

### Diary (`social.popfeed.feed.log`) details

The live schema (authority `did:plc:i6k6scfcdaup4e2va33nkprb`) is a Letterboxd-style diary entry:

- required: `creativeWorkType`, `identifiers`, `experiencedOn` (`YYYY-MM-DD`), `createdAt`
- optional: `rating` (1–10), `isRevisit`, `historical`, `reviewUri`, `tags`, `title`, `poster`, `genres`, `mainCredit`
- `historical: true` means "explicitly backfilled diary entry; do not emit a new feed activity" — use this for migration.
- `isRevisit` covers rewatches; each viewing is a separate record.
- `log` has no free text. A written note belongs in `review` or `note`, referenced by `reviewUri`.

Gaps in current local data:
- `Episode` has only a `watched` boolean and no watched-at timestamp.
- `Watchable` has a single `last_played`.
- We can backfill one diary entry per item from `last_played`/`added_at`, but real per-episode/per-rewatch history must be recorded going forward.

## Lists

- Dozens of lists is fine. No protocol cap.
- The only scaling limit is the single `itemOrder` array in each list record: every reorder rewrites the whole record. Not a concern at this scale.
- One `listItem` per list membership; a work in three lists costs three records.
- Popfeed's active system lists (per Jellyfin Atmosphere Sync) include Watchlist, Watched, Currently Watching, and per-type watchlists (Movie/Show). Confirm the current `listType` values during implementation.

## Posters

- Keep the poster cache local and render from it.
- Write `posterUrl`/`backdropUrl` into records.
- Upload poster blobs only with explicit consent later: blobs are public and count against each user's repo quota.
- `posterUrl` is marked for eventual deprecation in favor of blob fields, so `tmdbId` must always be present for clients to re-resolve art.

## Migration

1. **Connect** via OAuth and claim the existing local account once.
2. **Import** the user's Popfeed records first (read-only), matching by TMDb/IMDb ID then title/year.
3. **Dry-run export** of local data → record preview, per collection, with counts and unmapped fields. Public writes need explicit consent.
4. **Backfill** with deterministic rkeys, `historical: true` for diary entries, a retry/outbox queue, and PDS write-rate backoff.
5. **Steady-state sync:** local mutation → outbox → PDS; PDS changes → index → projection. Use `swapRecord` for watched-episode updates and re-read on conflict. PDS wins for mirrored fields; local wins for private fields.
6. **Cut over per collection**, keeping the SQLite projection indefinitely for queries, TV clients, and reads.

### Data cleanup required

- `Watchable.imdb_id` is an integer; Popfeed expects a string (`tt…`).
- `Episode` has no watched timestamp; add `watched_at`.
- Add a `Viewings` table (watchable, optional episode, `experienced_on`, `is_revisit`, rating, log URI) because a boolean cannot model rewatches.
- Add TMDb/IMDb IDs to `Person` for dedupe.
- Decide whether to add a `WatchableListMembership` join table, since `Watchable.list_id` currently allows only one list per work.

## Schemas (proposed)

Control plane (`meta.sqlite`):
- `AtprotoIdentity(account_id, did UNIQUE, handle, pds_url, encrypted_session, scopes, claimed_at)`

Tenant DB:
- `AtRecordLink(collection, rkey, uri, cid, rev, local_table, local_id, direction, synced_at)`
- `AtOutbox(op, collection, rkey, payload, attempts, next_attempt_at)`
- `AtIndexCursor(collection, cursor)`
- `Viewings(id, watchable_id, episode_id NULL, experienced_on, is_revisit, rating, log_uri, log_cid)`

## Open questions to verify

- Delete behavior matrix against real Popfeed UI: delete `listItem`; remove from `itemOrder` only; status change; change `listUri` vs create-new+delete-old; delete referenced `log`; delete comment.
- Does Popfeed index third-party writes to its collections? Lists appear to work; Activity entries are created only by Popfeed's own server.
- Which Popfeed system list types exist, and how are they discovered/created?
- Record-size limits for `itemOrder` and `watchedEpisodes`.
- Granular OAuth scope support across common PDS hosts.
- Whether `posterUrl` remains honored long enough to rely on.
- Delete semantics for our own records: when removing a local note/recommendation, delete the public record with confirmation.

## Work sequence

| Phase | Deliverable | Size |
|---|---|---|
| A | OAuth connect/disconnect, identity table, one-time claim, settings UI, encrypted session | L |
| B | Lexicon vendoring + validators + record mappers (Popfeed + `app.creditsroll.*`) | M |
| C | Import Popfeed → local (read-only) | M |
| D | Outbox/backfill local → lists/items | L |
| E | Diary logs + viewings/reviews (needs watched timestamps) | M |
| F | Sync-back, conflict handling, per-collection cutover | M–L |
| G | Comments + recommendations (own lexicons) | M |

A+C is a useful pilot in a few weeks; full list/item/diary cutover is a multi-month project.

## Non-goals (for now)

- Running our own PDS or AppView.
- Storing private/secret data in ATProto repositories.
- Replacing the tenant SQLite database entirely.
- Full firehose/Jetstream indexing in phase 1.
- Multi-account mapping during the initial one-time claim.
- Poster blob uploads by default.
