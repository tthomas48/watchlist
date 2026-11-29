# Multi-tenant Watchlist — plan overview

Status: Phases 1–4, 6, and 7 **shipped**; phase 5 planned. Written 2026-11-27.

This is the master plan for making Watchlist a service that can be **hosted
externally for multiple users** while remaining **self-hostable locally**, with
one architecture and one on-disk layout for both modes. The per-phase details
live next to this file:

| Phase | Doc | Ships |
|-------|-----|-------|
| 1 — Foundation | [PHASE1_FOUNDATION.md](./PHASE1_FOUNDATION.md) | Control-plane DB, per-user tenant DBs, passwordless auth (single-use email login links + API tokens), image scoping, vote-code index, conversion script — **shipped** |
| 2 — Local lists | [PHASE2_LOCAL_LISTS.md](./PHASE2_LOCAL_LISTS.md) | `Lists` CRUD, add/delete/watched go local, refresh pipeline deleted, manual episode checks + web conversion wizard — **shipped** |
| 3 — Trakt read-only | [PHASE3_TRAKT_READ_ONLY.md](./PHASE3_TRAKT_READ_ONLY.md) | App-level Trakt client, metadata cache, daily episode sweep script, delete per-user Trakt entirely — **shipped** |
| 4 — Hosted hardening | [PHASE4_HOSTED_HARDENING.md](./PHASE4_HOSTED_HARDENING.md) | Rate limits, security sweep, login-link hardening, export/download, admin basics — **shipped** |
| 5 — Deploy & docs | [PHASE5_DEPLOY_DOCS.md](./PHASE5_DEPLOY_DOCS.md) | Hosted/local compose, SMTP setup, README split, TV app docs |
| 6 — Device login | [PHASE6_DEVICE_LOGIN.md](./PHASE6_DEVICE_LOGIN.md) | TV/device activation: code+QR flow and email magic-link flow, account creation from device, client-agnostic protocol (Android TV / Roku / Apple TV) — **shipped** |
| 7 — Passkeys | [PHASE7_PASSKEYS.md](./PHASE7_PASSKEYS.md) | WebAuthn passkey login as the primary web auth; email links stay as the always-available fallback — **shipped** |

Strict dependency: **1 → 2 → 3 → 4 → 5**. Phases 6 and 7 depend only on
phase 1 and can be built in parallel with 2–3; both must land before phase 5's
docs are finalized. Recommended order: **1, 7, 2, 6, 3, 4, 5** — passkeys land
right after phase 1 so the transitional "email link every time" login window
is short.

## Decisions locked in (2026-11-27 planning discussion)

| Decision | Choice |
|----------|--------|
| Trakt relationship | **Read-only lookups only.** No per-user Trakt OAuth, no sync, no scrobbling, no import. Trakt is a metadata/search/images service via one app-level account. |
| Database architecture | **SQLite per user** + a small control-plane DB. Natural tenant isolation, trivial per-user backup, and a downloaded DB file is directly self-hostable. |
| Local layout | **Unified with hosted.** A local install is the same `meta.sqlite` + one tenant DB; a DB downloaded from a hosted instance is a drop-in locally. One schema, one migration path. |
| Signup | **Open signup.** Account creation is a single-use emailed link — the click both verifies the address and logs in (no separate verification step exists). |
| Passwords | **None — removed entirely.** No password column, no password routes, no reset flow. Single-use email login links are the fallback/recovery path (the same trust class a password reset has in a password system); passkeys are the daily login. |
| Web login | **Passkeys primary** (phase 7, phishing-resistant, usernameless), **email links always-available fallback** (phase 1). TVs authenticate with device tokens (phase 6). |
| TV / device login | **Unified device-auth protocol** (phase 6): activation code + QR, or email magic-link initiated from the device; both create accounts as needed and end with a long-lived Bearer token. Nothing platform-specific on the server; Roku and Apple TV are just the activation variant. |
| Upgrade path | **One install, one wizard.** The only legacy install is the developer's local one: conversion is the phase-1 script's logic behind a first-run web page (phase 2 — enter your email, click the emailed link), with the CLI kept for headless/edge cases. Upgrade docs are runbooks for one operator, not compatibility matrices. |

## Target state

```
data/
  meta.sqlite                     control plane
  │                                 Accounts, EmailTokens, ApiTokens, Sessions,
  │                                 AppConfig (app-level Trakt token),
  │                                 VoteCodeIndex, TraktMetaCache, DeviceLogins,
  │                                 Passkeys
  img/trakt/{type}_{traktId}.jpg   shared Trakt poster cache (content-addressed,
  │                                 identical for all users, no privacy issue)
  tenants/{accountId}/
    watchlist.sqlite               domain data: Lists, Watchables, Episodes,
    │                                 People, VoteSessions, Moods/Genres,
    │                                 Settings, UserStreamingAccess, Notifications
    img/local/{watchableId}.jpg    per-user content
    img/people/{personId}.jpg      per-user content
```

- **Local self-host** = the same layout with exactly one account (created by a
  first-run wizard; login links print to the console when SMTP is unset, so
  no mail server is required locally).
- **Hosted** = open signup; each account gets a tenant DB on first login.
  TV clients authenticate via the phase-6 device flows; the web prefers
  passkeys (phase 7) with email links as fallback.
- `GET /api/export` (phase 4) zips `watchlist.sqlite` + the account's `img/`;
  the result is a drop-in for a local install.

## Trakt usage: before → after

Live surface today (note: `findWatchable`, `getWatched`, and the five
people-lookup methods in `api/traktclient.js` are **dead code** — defined, never
called):

| Use | Trakt endpoints | After |
|-----|-----------------|-------|
| Login/identity | OAuth + `users/profile` | **Gone** (own auth, phase 1/3) |
| List of lists | `users/lists`, `collaborations` | **Gone** (local `Lists`, phase 2) |
| List contents | `users/list/items` | **Gone** (rows already mirrored locally) |
| Add/remove items | list items add/remove | **Gone** (local CRUD, phase 2) |
| Mark watched (scrobble) | `sync/history/add` | **Gone** (state is already local) |
| 24h list refresh | — | **Read-triggered pipeline deleted** (phase 2); automatic freshness returns as an externally scheduled daily sweep script (phase 3) |
| Personalized recs | `recommendations/*` | **Gone** (meaningless with one app account; phase 3) |
| Title search | `search/text`, `search/id` | **Kept** — app-level client |
| Seasons/episodes | `seasons/summary` | **Kept** — app-level client |
| Trailers | `movies|shows/:id/videos` | **Kept** — app-level client |
| Posters | images plugin + CDN | **Kept** — app-level client + disk cache |

## Conventions

- **Control plane** = things that must exist before a tenant DB can be
  resolved: accounts, sessions, tokens, app config, device logins, passkeys.
  Models live in `models/meta/`, migrations in `migrations/meta/` (run at boot
  by `sequelize-cli`).
- **Domain (tenant) models** stay in `models/` (minus `User`). Their migrations
  stay in `migrations/` but are executed **lazily per tenant DB** by the tenant
  manager (umzug over the tenant's Sequelize instance), never globally.
- Everything request-scoped resolves through
  `req.tenant = { sequelize, models }`. During phase 1 we keep
  `req.models = req.tenant.models` as an alias so existing handlers keep
  working; the alias may be removed any time after.
- Account-scoped state (people, votes, posters, settings, receivers) never
  crosses tenant DBs by construction. The two cross-tenant surfaces —
  unauthenticated `/vote/:code` joins and device activation — resolve through
  control-plane tables (`VoteCodeIndex`, `DeviceLogins`).

## Environment: final state (phases add, phase 5 documents)

| Var | Status | Notes |
|-----|--------|-------|
| `DATA_DIR` | new (default `data/`) | replaces `SQLITE_STORAGE`; meta + tenants live under it |
| `APP_URL` | new | public base URL for links (replaces `OAUTH_HOST`, kept as alias through phase 3) |
| `SESSION_SECRET` | unchanged | now secures the meta-session store |
| `TRAKT_CLIENT_ID` / `TRAKT_CLIENT_SECRET` | unchanged | the app-level Trakt OAuth app |
| `SMTP_HOST/PORT/USER/PASSWORD/FROM` | new | login links + device mail (phase 1); locally unset → links print to console |
| `WEBAUTHN_RP_ID` / `WEBAUTHN_RP_NAME` | new, optional | passkey relying-party id (defaults to the `APP_URL` host) and display name (default "Watchlist") |
| `ADMIN_EMAIL` | new, optional | seeds the first local account for headless Docker; first login is an emailed/console link (no password exists) |
| `AUTOMATION_API_KEY` / `AUTOMATION_USER_ID` | **removed** | replaced by per-account API tokens; conversion script mints one |
| `SQLITE_STORAGE` | **removed** | conversion script reads it to find the legacy DB |
| `RAPIDAPI_*`, `SENTRY_DSN`, `BIND_HOST`, `PORT`, `NGROK_*` | unchanged | |

## Non-goals

- **Multi-process / horizontal scaling.** Per-user SQLite + lazy migrations
  assume a single Node process (fine well past friends-and-family scale).
  Multi-process needs a locking story; declared out of scope. *Sanctioned
  exception: the web process plus a short-lived, externally scheduled sweep
  job (phase 3's `scripts/episode-sweep.js`) — WAL + `busy_timeout` cover
  the overlap, and the script resolves everything through the same tenant
  manager.*
- **Trakt sync as an option.** Decided against; if ever wanted again it would be
  an additive "linked account" feature on top of phase 3.
- **Password logins.** Removed by design (phase 1). If ever reintroduced, they
  would arrive as an optional factor requiring passkey step-up — a design that
  was planned and dropped in favor of going fully passwordless.
- **Cloud ADB.** GoogleTV-over-ADB remains local-network-only (server on the
  same LAN). A dial-home agent is a separate future project (already hinted in
  `TODO.md`).
- **Per-user Streaming Availability (MotN) keys.** Out of scope; see the note in
  phase 4 about the shared `RAPIDAPI_KEY` budget.
- **WebAuthn on TV clients.** TVs keep token-based auth (phase 6); passkeys are
  a web/browser feature (phase 7).

## Open decisions (defaults chosen; veto during implementation review)

1. **Episode checks** (phases 2–3): phase 2 is *manual* — per-show
   "Check for new episodes" plus a list-level check with a concurrency cap;
   list reads stay pure DB reads. The read-triggered daily refresh dies
   with the pipeline, but automation returns in phase 3 as a **standalone,
   externally scheduled daily sweep script** (no in-process timer), with
   `getSeasons` deduped through the shared `TraktMetaCache` — keeping
   "new season"/"new episodes" (and streaming) badges fresh with no user
   action. Lazy check-on-detail-open stays deferred (superseded by the
   sweep, and still a rate-limit risk with a shared Trakt key).
2. **List names during conversion** (phase 1 script): default is to call
   `getLists` **one last time** with the legacy user's stored token to capture
   real names, falling back to `List {n}`. Cheap, and the token still works at
   conversion time.
3. **Hosted passkey encouragement** (phase 7): default is a *soft* prompt
   after each email-link login until a passkey exists. A hard
   `AUTH_REQUIRE_PASSKEY` gate was considered and deferred — with links always
   available, a hard gate would only strand users on passkey-incapable
   browsers without adding security.
4. **Account email changes** (phase 1 route, phase 4 hardening): default is
   verify-before-switch (a login link to the new address must be clicked
   before the account email changes) plus a notification to the old address.
   Since email is the recovery root, this is the most sensitive operation in
   the system; a grace period where both addresses work is a possible
   later addition.
