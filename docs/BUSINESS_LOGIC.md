# Business logic

Voting rules live below. Browse-improvement design plans (not all shipped yet):

| Plan | Doc |
|------|-----|
| Streaming freshness + on-demand rentals | [STREAMING_AVAILABILITY.md](./STREAMING_AVAILABILITY.md) |
| Synopsis / metadata API + WebUI detail | [TV_BROWSE_METADATA.md](./TV_BROWSE_METADATA.md) |
| Genres + moods (“I feel like”) | [FEEL_LIKE_BROWSING.md](./FEEL_LIKE_BROWSING.md) |
| People / recommenders | [PEOPLE_RECOMMENDERS.md](./PEOPLE_RECOMMENDERS.md) |
| Trailers | [TRAILERS.md](./TRAILERS.md) |

Related: [VOTING_SESSIONS.md](./VOTING_SESSIONS.md), [ANDROID_VOTING_HOST.md](./ANDROID_VOTING_HOST.md).

---

# Voting session business logic

## Round 1 (swipe)

- Pool: non-hidden watchables on the list at session create (`pool_ids` snapshot).
- Each turn: random title from pool minus excluded and finalists.
- Every participant votes `want` or `reject`.
- **Unanimous `want`** → title becomes a finalist (max 3).
- **Any `reject`** → title is excluded for this session.
- Repeat until 3 finalists or pool exhausted.

## Round 2 (final)

- Present the finalists (1–3 if pool ran out early).
- Each participant picks one (`pick`).
- **Plurality wins**; ties broken randomly server-side.

## Launch

- Winner must have `web_url` or play returns 400.
- Host web UI and `play-winner` use the session `service_type` (e.g. `browser`; native apps may specify `device-googletv`).

## Open join model

- No login for voters; `code` in `/vote/:code` is the secret to join.
- `participantId` dedupes votes; authenticity comes from the
  per-participant `participantToken` minted at join (phase 4): start/vote
  require it, so a code holder cannot vote as another participant.
- Session start is participant-initiated from phones; the host display is read-only during lobby.

## Edge cases

| Case | Behavior |
|------|----------|
| Pool exhausted before 3 unanimous picks | Final round with 1–2 finalists |
| Round 2 tie | Random among tied titles |
| Missing `web_url` on winner | Play fails with clear error |
| Session idle 4h | Marked `cancelled` on read |
| Duplicate display names | Allowed |
| Revote same item | Upsert — one vote per participant per phase/item |

## List reads, CRUD, and episode checks

- Lists are rows in the account's own DB (`Lists`): create / rename / reorder / delete are local operations (`GET/POST/PATCH/DELETE /api/lists`). Deleting a list destroys its titles (with episodes and recommender joins), its notifications, and cancels its active vote sessions.
- Watchlist JSON is served from the local DB (filtered/sorted rows) — **list reads never trigger network I/O**.
- Trakt is a read-only metadata service behind one application-level account (`api/trakt_app_client.js`, phase 3): `POST /api/lists/:id/items` hydrates a title via `search.id` (extended full) through the shared client — meta-cached, token-bucketed — and stores it locally, poster prefetched, genres → moods applied. Adding never writes to Trakt, and no per-user Trakt identity exists anywhere.
- "New episodes" is an explicit check: per-show (`POST /api/watchables/:id/check-episodes`) or per-list (`POST /api/lists/:id/check-episodes`, concurrency cap 5). Notifications: `new season` when the remote max season grew beyond a non-empty local set, `New episodes.` when the latest season's episode count grew. Repeated checks are idempotent — the diff is closed by applying it, and a unique index on `Episodes(watchable_id, season, episode)` makes overlapping checks harmless.
- Badge freshness is automatic again (phase 3): the standalone sweep script (`pnpm run sweep:episodes`, externally scheduled — daily by design, no in-process timer) runs the same check for every account's every list, with `getSeasons` deduped through the shared `TraktMetaCache` (one Trakt fetch per distinct show across all tenants per day). Hosted compose schedules it via the `sweep` sidecar ([compose.hosted.yml](../compose.hosted.yml)); local crontab example is in the README. The in-app **Check for new episodes** button remains the no-schedule fallback.
- `syncStreamingServiceIds` and the MotN snapshot batch (cap 15) ride the list-level check and the daily sweep.

## Settings and receivers (per account)

- Settings, moods/genres prefs, and streaming-access profile live in the
  **tenant** DB — they never cross accounts.
- A hosted server cannot reach a home-LAN TV: receivers are only useful when
  the Node process shares a network path to the device (typical local
  self-host with `--network=host`).

## Device / API tokens

- TV clients authenticate with long-lived `wl_…` bearer tokens minted by the
  phase-6 device flows or Settings → API tokens. See
  [TV_CLIENT_AUTH.md](./TV_CLIENT_AUTH.md).
- Tokens are labeled (often with the device name), listed in Settings, and
  soft-revoked (`revoked_at`). `DELETE /api/tokens/current` lets a device
  sign itself out.
- Web sessions are separate (cookie after email link or passkey).
  `POST /api/auth/device` only exchanges an existing `wl_` token for a
  session (embedded web) — it does not accept Trakt credentials.

## List sort

- Sort options: least recently watched, recently watched, recently added, A–Z, Z–A.
- **Recently added** orders by `Watchables.added_at` descending (then id).
- Titles added from Trakt search carry no `listed_at`, so `added_at` is the local creation time. Local-only items and legacy converted rows keep their existing `added_at`.

## Watchable metadata

- `overview` and `year` are set from Trakt when a title is added (hydration).
- `rogerebert_url` is editable in the watchable editor; optional Lookup fills it via slug URL check.
- Vote serialize includes `year`, `trailerUrl`, and `recommenders` (camelCase). Browse/TV use `/api/lists/:id/items` snake_case rows (`overview`, `year`, `rogerebert_url`, `trailer_url`, `genres`, `moods`, `recommenders`) — [TV_BROWSE_METADATA.md](./TV_BROWSE_METADATA.md).
- WebUI: poster opens a detail sheet (synopsis, year, Ebert link); Edit is an explicit action from detail or the card menu.

## Max / HBO Max play URLs

- `play.max.com`, `www.max.com`, `play.hbomax.com`, and `www.hbomax.com` are the same Max provider.
- Device launch (native app) normalizes Max hosts to `https://play.max.com` (HTTPS, no query string) and uses Android component `com.wbd.stream/com.wbd.beam.BeamActivity`.
- Homepage paths like `www.max.com/shows/{slug}/{uuid}` become `play.max.com/show/{uuid}`.
- Stored `web_url` values may still use legacy `hbomax.com` hosts; matching and rewrite happen at play time.

---

# Streaming availability & rentals

See [STREAMING_AVAILABILITY.md](./STREAMING_AVAILABILITY.md).

- **Subscription** is the normal save/play path (`web_url` + service ids). Watchables are **never** saved as rental-only.
- Persist a snapshot (`streaming_options_json`, `streaming_checked_at`) with `subscription` (profile matches) and `other` (non-profile subscription/free). Treat as stale after ~24h; refresh on the list-level episode check (best-effort batch), after add-item save when still stale, or `POST /api/watchables/:id/streaming/refresh`.
- Watchlist JSON includes additive `streaming: { checkedAt, stale, subscription, other }` (no rental price lists on rows).
- **Play URL:** fill/rewrite only from profile `subscription` (missing always; existing when `last_played` null or older than **3 months**). The list-level episode check backfills from stored snapshot. Never persist `other` or rent/buy as `web_url`.
- **Rentals** are on-demand: `GET /api/watchables/:id/rentals` (detail auto-fetches). Short TTL MotN cache; informational only.
- Opening an other/rent link does not change persisted `web_url` unless the user explicitly edits it.
- **Video Store Mode:** list/vote default is playable-only (`web_url` set). `video_store=true` shows the full shelf (titles without Play URL). Not a MotN/rentals filter — browse framing only.
- **Posters:** Trakt-backed titles download/cache posters on add (single-item prefetch); `/api/img/...` backfills on demand, and placeholder JPEGs are retried. Poster URLs keep Trakt's `.webp` suffix — the CDN 404s the extensionless path — and cache files are `.jpg`-keyed but may hold webp bytes, streamed without a Content-Type (browsers sniff; same as manual Image URL uploads). Local-only titles still use manual Image URL.

---

# Genres, moods, and feel-like filters

See [FEEL_LIKE_BROWSING.md](./FEEL_LIKE_BROWSING.md).

- Global catalogs: `Moods`, `Genres`, `GenreMoodMaps` (install-wide). Editable in **Settings → Moods**.
- Trakt genres are stored when a title is added (locked rows keep their edited genres); `moods` are derived from the DB genre→mood map. Editing genres on a watchable sets `genres_locked` and recomputes moods; custom genres are upserted into the `Genres` catalog.
- Saving moods/mappings via `PUT /api/moods` recomputes moods on all watchables.
- List filters (single-select each, **AND** combined): `genre`, `mood`, `decade`, `media_type`, `q`, `personId`.
- Video Store Mode (`video_store`) is a view preference (default off = playable-only), not counted as an active facet.
- Vote session create with `use_list_filters: true` plus the same facet fields (including `personId`) subsets `pool_ids`; `video_store` always applies.

---

# People and recommenders

See [PEOPLE_RECOMMENDERS.md](./PEOPLE_RECOMMENDERS.md).

- People belong to the logged-in account (`userId`); not Trakt users or cast/crew.
- Many-to-many with watchables via `WatchablePeople`; `personIds` on add/edit replaces the recommender set.
- Deleting a person removes join rows; deleting a watchable removes its joins.
- Browse/watchlist payloads include snake_case `recommenders: [{ id, name, avatar_url }]`.
- Vote serialize includes camelCase `recommenders: [{ id, name, avatarUrl }]`.
- `GET /api/lists/:id/items?personId=` filters to titles linked to that person.
- Vote session create may pass `personId` with `use_list_filters` to subset `pool_ids`.

---

# Trailers

See [TRAILERS.md](./TRAILERS.md).

- `Watchables.trailer_url` is set from Trakt `trailer` when a title is added (add-item hydration).
- `GET /api/watchables/:id/trailer` returns `{ trailerUrl }`; on miss, looks up Trakt videos, write-through when found.
- Watchlist rows expose `trailer_url`; vote serialize exposes `trailerUrl`.
- **Trailer** and **Play** are separate actions; trailer never overwrites `web_url`.
- On watchlist cards, **Play** stays in the footer; **Trailer** is in the overflow menu (with Comment). Detail sheet keeps Trailer next to Play.
- WebUI plays trailers in a dialog (`react-player`); non-embeddable URLs open in a new tab.
- Null trailer is allowed; Trailer control hides after an on-demand miss.
- TV cast of trailers is deferred; API still exposes `trailerUrl` for later clients.
