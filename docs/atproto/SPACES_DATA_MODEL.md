# Creditsroll / ATProto Spaces Data Model (Draft)

Status: research draft (2026-12-23)
Related: [`ATPROTO_PORTABILITY.md`](../ATPROTO_PORTABILITY.md), [`ATPROTO_IMPLEMENTATION_PLAN.md`](../ATPROTO_IMPLEMENTATION_PLAN.md), [`spike.md`](./spike.md)

## Goal

Move Creditsroll-specific (private/app) data into a Creditsroll ATProto Space, and publish as much public/interoperable content as possible in the user's main PDS repo. Long term, make local tenant SQLite a projection/cache rather than the source of truth where ATProto can hold the data.

This draft is informed by the ATProto Spaces beta docs/spec/proposal (Dec 2026):

- https://atproto.com/guides/spaces
- https://atproto.com/guides/spaces-data
- https://atproto.com/guides/space-sync
- https://atproto.com/specs/space
- https://github.com/bluesky-social/proposals/blob/main/0016-permissioned-data/README.md
- https://atproto.com/specs/permission (`space:` permissions)

## Spaces constraints that matter

- **Spaces are non-public.** Space records are only readable by members/apps granted access by the space authority. They are not on the firehose/relay and are not visible to Popfeed/public clients.
- **Not E2EE.** PDS/apps with access can read data; spaces provide access control, not confidentiality.
- **One record, one location.** A record is written into one space. Space records are separate from public broadcast repo records (`at://`).
- **Addressing.** Space record URI: `at:space/{spaceDid}/{spaceType}/{skey}/{authorDid}/{collection}/{rkey}`.
- **Space type** is a Lexicon (`type: "space"`) declaring key shape + default collections; also the OAuth consent boundary.
- **Sync** is notification+pull (no relay); `jetstream-spaces` can aggregate.
- **Maturity risk.** Spaces are beta; spec page defers to proposal; PDS/SDK support and OAuth `space:` scopes may evolve. Design needs capability detection + fallback.

## The hard boundary (do not blur this)

| Data class | Where it goes | Why |
|---|---|---|
| Popfeed-interoperable media state (lists/items/logs/reviews intended for Popfeed) | **Public PDS repo** (`at://`, `social.popfeed.feed.*`) | Popfeed/other Atmosphere clients read public records. Putting these in a space would hide them. |
| Creditsroll-specific/private app data (settings, device config, private prefs, sync metadata not meant for Popfeed) | **Creditsroll personal space** (`at:space/...`, `app.creditsroll.*`) | Private, cross-device, app-owned; not public broadcast. |
| Secrets / auth infrastructure (API tokens, passkeys, OAuth sessions, encrypted ATProto session material) | **Local control-plane DB / secret store only** | Not user-content records; sensitive; not safe/useful as space records. |
| Ephemeral/runtime state (vote sessions, notifications, caches) | **Local cache/runtime** (optionally not persisted long term) | Short-lived or rebuildable. |
| Query/index/derived state | **Local SQLite projection/cache** | Fast joins/search/UI; rebuildable from PDS/space where possible. |

**Rule:** If Popfeed needs to read it, it must be a public `social.popfeed.feed.*` record. If it is Creditsroll-private but should sync across devices, it belongs in a Creditsroll space. If it is secret/ephemeral/derived, keep it local.

## Decision: keep Popfeed-shaped tracking records inside the Creditsroll space too (for migration)

User direction (2026-12-23): the community is likely to base a generic tracking-record set on Popfeed's shape, so keep Popfeed-shaped tracking records inside the Creditsroll space as well for later migration.

Design implication:

- Treat **Popfeed-shaped tracking records** as the canonical tracking schema family.
- Publish **public Popfeed records** (`social.popfeed.feed.*`) for interop/visibility where the user chooses to share/publicize.
- Also store **Creditsroll-space copies** (or Creditsroll-namespaced records with the same shape) for private/synced app state and future migration to a community generic tracking lexicon.
- This means some tracking data may be *dual-homed* by intent (public interop copy + private space copy), which is an exception to "one record, one space" at the *semantic* level but not a protocol violation (they are different records/locations). We must define which copy is canonical per field and keep IDs/links stable.

Proposed handling:
- Public shareable tracking state -> public `social.popfeed.feed.*` record (canonical for Popfeed interop).
- Private/non-shared tracking state -> Creditsroll space record using Popfeed-shaped fields (canonical for private sync). When later shared, materialize/publish a public Popfeed record and link them.
- Future migration target: map Creditsroll-space Popfeed-shaped records to a community generic tracking record set with minimal transformation.

Open decision: exact namespacing in space (`app.creditsroll.feed.listItem` mirroring Popfeed shape, vs `app.creditsroll.tracking.entry` etc.). Prefer mirroring Popfeed field names/shapes to minimize migration.

## Data classification (current schema)

### Tenant DB (per-user) — media/app data

| Table/model | Key fields (today) | Class | Target |
|---|---|---|---|
| `Settings` | `googletv_host`, `googletv_port` | Creditsroll-specific device/app setting | Creditsroll space (`app.creditsroll.settings` / `app.creditsroll.device`) |
| `UserStreamingAccess` | `country`, `directServiceIds`, `addonsByHost`, `receiversEnabled` | Creditsroll-specific streaming preference | Creditsroll space (`app.creditsroll.streamingPrefs`) |
| `Lists` | `name`, `description`, `position` | Tracking/list concept; may be shareable on Popfeed | Public `feed.list` when shared (`default`); private Creditsroll-space list record when not shared; local projection |
| `Watchables` | title/ids (`trakt_id`,`imdb_id`,`tmdb_id`), `list_id`, media_type, `hidden`, `added_at`, `last_played`, `comment`, `noautoadvance`, overview/year/genres/moods, streaming snapshot/cache fields, `web_url/homepage/rogerebert_url/trailer_url/poster image` | Mixed: tracking state + media metadata + local cache | Tracking state (membership/status/hidden/added/notes/play) => Popfeed-shaped record(s) (public and/or space). Media metadata/cache (overview, streaming snapshot, poster cache, sortable title) => local projection/cache or derived from source APIs. |
| `Episodes` | `watchable_id`, `trakt_id`, season, episode, `watched`, title/overview | Tracking state (watched progress) | Popfeed-shaped tracking records (episode/watch state) in space; public only where Popfeed model supports/desired. Local projection for UI. |
| `WatchablePeople` / `People` | recommender link; person `name`, `avatar` | Creditsroll-specific social metadata (recommendations) | Creditsroll space (`app.creditsroll.recommendation`/person refs) unless/until a public interop schema exists. Avatars as blobs (space or public depending on visibility choice). |
| `Moods` / `Genres` / `GenreMoodMaps` | user mood taxonomy and genre->mood mapping | Creditsroll-specific personalization | Creditsroll space (`app.creditsroll.moodMap` / settings) + local projection. |
| `Notifications` | message, `watchable_id`, `list_id` | Ephemeral/local UI state | Local only (or transient). No lexicon. |
| `VoteSession` / `VoteParticipant` / `VoteCast` | session code/phase/pool/votes/participant token hash | Ephemeral runtime coordination | Local/runtime only. No lexicon. |
| `UserStreamingAccess` receivers/addons maps | receiver availability | App/device preference | Space settings (private). |

### Control-plane meta DB

| Table/model | Class | Target |
|---|---|---|
| `Account` | local auth identity | Local control plane (unless/until fully DID-native). |
| `ApiToken` | secret credential | Local secret store only. Never space/public. |
| `Passkey` | auth credential | Local secret store only. |
| `EmailToken` | auth flow token | Local secret store only. |
| `DeviceLogin` | device-code auth flow | Local runtime/control plane. |
| `AppConfig` | app config / claim guard / OAuth key material | Local control plane; secrets never space/public. |
| `AtprotoIdentity` | DID/handle/pds/session metadata | Local control plane (session encrypted). Public DID/handle is identity, not a space setting record. |
| `AtprotoOAuthState` / `AtprotoOAuthClaim` | OAuth transient state | Local control plane/runtime. |
| `TraktMetaCache` | cache | Local cache. |
| `VoteCodeIndex` | routing index | Local runtime/control plane. |

### Frontend localStorage (currently client-only settings)

These are also "settings" and should be considered for space sync if we want cross-device/app consistency:

| Key | Meaning | Target |
|---|---|---|
| `watchlist.trakt_list` | selected list | local UI state or `app.creditsroll.uiPrefs` |
| `watchlist.player` | selected player | `app.creditsroll.settings` / uiPrefs |
| `watchlist.hidden` | show hidden toggle | uiPrefs |
| `watchlist.sort` | sort mode | uiPrefs |
| `watchlist.browseFilters` | browse filters/view mode | uiPrefs (careful: can be noisy) |
| `watchlist.viewModeByList` | per-list flat/shelves | listPrefs/uiPrefs |
| `watchlist.videoStoreByList` | per-list video store mode | listPrefs/uiPrefs |

Recommendation: only sync stable preferences (player, default sort/view prefs) to space; keep ephemeral filter state local unless explicitly desired.

## Lexicon inventory needed (Creditsroll-specific)

No lexicons exist in repo yet (`lexicons/` absent). Proposed Creditsroll space + record lexicons:

### Space type
- `app.creditsroll.library` (`type: "space"`, `key: "literal:self"`) — personal Creditsroll space.

### Private app records (space)
- `app.creditsroll.settings` (rkey `self`) — Google TV host/port, default player, UI defaults as needed.
- `app.creditsroll.streamingPrefs` (rkey `self`) — country, direct service IDs, addonsByHost, receiversEnabled.
- `app.creditsroll.moodMap` (rkey `self` or per mood) — mood taxonomy + genre->mood mappings.
- `app.creditsroll.listPrefs` (rkey by list id/link) — share-on-Popfeed toggle, per-list view mode, sort overrides, local-only flags.
- `app.creditsroll.device` (rkey per device/install) — optional if device config needs multi-device modeling; may be folded into settings initially.
- `app.creditsroll.person` / `app.creditsroll.recommendation` — recommender graph (already planned in portability doc; private unless explicitly published).

### Tracking records (Popfeed-shaped; space copies for private sync/migration)
- Mirror Popfeed tracking shape for list/listItem/log(/review as needed) under a Creditsroll namespace or a migration-friendly schema. Candidate: `app.creditsroll.tracking.list`, `.listItem`, `.log` with Popfeed-compatible fields, or direct structural parity with `social.popfeed.feed.*`.
- Keep field names compatible with Popfeed (`identifiers`, `creativeWorkType`, `listType`, `status`, `watchedEpisodes`, `experiencedOn`, etc.) to minimize future migration to a community generic tracking record set.

### Public interop records (main PDS repo, not space)
- Existing Popfeed lexicons as vendored: `social.popfeed.feed.list`, `listItem`, `log`, `review` (and only as needed: note/comment/defs). These remain public.

## List sharing model (recommended)

- **Local/Creditsroll-only (default):** no public Popfeed `feed.list` record. Tracking/list state lives in local projection and/or Creditsroll space (private). Not visible in Popfeed.
- **Share on Popfeed:** publish public `feed.list` with `listType: "default"` (visible under Popfeed Lists per observed behavior) and publish corresponding public listItem/log records as appropriate. Keep space/private copy linked for app state/migration.
- **Do not** publish a random custom public `listType` (e.g. `creditsroll`) as a "private but published" hack; public repo records are public. Use space/local for non-shared data.

## TV app connection (watchlisttv) and "Bluesky sign-in on TV"

Current watchlisttv flow (`/mnt/c/Users/timth/git/watchlisttv/`, Flutter):
- TV starts device login (`POST /api/device/login-start`) and shows QR/code.
- User opens activation URL on phone and approves.
- TV polls (`POST /api/device/login-poll`) and receives an API token.
- TV uses Bearer token against `/api/*` (`/auth/me`, playback, lists, vote sessions, etc.).

This is the right TV pattern; do not do Bluesky OAuth directly on TV.

How Bluesky/Atmosphere fits:
- **TV:** unchanged device-code UX.
- **Phone/browser approval page:** user signs in with existing Creditsroll auth *or* with Atmosphere (Phase A web sign-in). Once signed in, they approve the device code. The TV receives a normal Creditsroll API token/session capability as today.
- Optional later: approval page can require/offer "Sign in with Atmosphere" before approving device; device-linking can also record which DID/account authorized it.

Implication for "less local tenant":
- TV still needs an API surface. That can remain the Creditsroll backend API, but the backend should increasingly read/write from PDS/space projections rather than owning data only in local SQLite.
- A more radical future option is direct ATProto/space access from clients, but TV/device-code + app API is the pragmatic bridge and handles private space credentials safely.

## Migration / implementation implications

1. **Capability detection:** detect whether the user's PDS supports Spaces/required space APIs and OAuth `space:` scopes; fall back to local-only/private-unshared behavior.
2. **Record links/outbox generalized:** extend `AtRecordLink`/outbox design to include space records (or parallel tables) with location (`public-repo` vs `space`), collection, rkey, uri, cid/rev, local table/id.
3. **Idempotent dual-home sync:** for shareable tracking records, define canonical source and deterministic mapping to public Popfeed record + space record.
4. **SQLite as projection:** add rebuild/import paths from public repo + space records.
5. **Do not store secrets in spaces:** OAuth sessions, API tokens, passkeys, private keys remain local control-plane secrets.
6. **Minimize local tenant data:** move settings/streaming prefs/mood maps/list prefs/recommendations into space records; keep only cache/index/runtime state locally.

## Open questions

- Exact Creditsroll space type NSID and whether to use one space (`app.creditsroll.library`) or multiple.
- Whether to mirror Popfeed shape under `app.creditsroll.tracking.*` or `app.creditsroll.feed.*` for migration friendliness.
- Which data is canonical when dual-homed (public Popfeed record vs space record)?
- How to represent per-user list identity stably across local DB and ATProto records (rkey strategy).
- How to handle public share toggle transitions (local/space-only -> public default): publish + link, and reverse = delete public record (per 0.4 semantics) while retaining private space copy.
- PDS support matrix for Spaces + OAuth space scopes; fallback UX.
- Whether watchlisttv should ever obtain space-scoped credentials directly, or continue via Creditsroll API token.

## Suggested next slice

1. Add `docs` decisions above to plan.
2. Define `app.creditsroll.library` + `app.creditsroll.settings`/`streamingPrefs` lexicons (smallest private-space vertical slice).
3. Implement capability detection + local fallback.
4. Then model list/watch tracking records as Popfeed-shaped space records with optional public Popfeed publication.
