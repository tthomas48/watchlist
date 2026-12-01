# Phase 1 — Foundation: control plane, tenant DBs, passwordless auth

Status: **Shipped**. Depends on: nothing.

**Goal:** split the single SQLite file into a control-plane DB (`meta.sqlite`)
plus one domain DB per account, and establish **passwordless auth**: email
login links + API tokens. Web login is a single-use emailed link (no
passwords exist anywhere in the system); passkeys arrive in
[phase 7](./PHASE7_PASSKEYS.md) to make daily login frictionless. Trakt list
reads/writes and the 24h refresh keep working through this phase,
authenticated by tokens that now live on `Accounts` instead of the legacy
`Users` table.

**Non-goals:** local lists (phase 2), app-level Trakt client (phase 3),
device activation flows (phase 6), passkeys (phase 7), hosted hardening
(phase 4).

---

## 1. On-disk layout & environment

```
${DATA_DIR}/meta.sqlite
${DATA_DIR}/img/trakt/...            # shared, content-addressed (unchanged path)
${DATA_DIR}/tenants/{accountId}/watchlist.sqlite
${DATA_DIR}/tenants/{accountId}/img/local/{watchableId}.jpg
${DATA_DIR}/tenants/{accountId}/img/people/{personId}{ext}
```

- `DATA_DIR` env (default `data/`). `SQLITE_STORAGE` is removed from runtime;
  the conversion script (§8) reads it to locate a legacy DB.
- `APP_URL` env for emailed links; `OAUTH_HOST` remains as a fallback alias
  through phase 3.
- `SMTP_HOST/PORT/USER/PASSWORD/FROM`. Optional `ADMIN_EMAIL` seeds the
  first local account for headless Docker — **there is no password to seed**;
  the first login arrives by emailed link (printed to the console when SMTP
  is unset).
- `.env.example` and the Dockerfile volume docs updated here.

## 2. Control plane: `models/meta/`

- `models/meta/index.js` — a second Sequelize instance on
  `${DATA_DIR}/meta.sqlite`, loading models from `models/meta/*.js`; exports
  `{ sequelize, models }`.
- Migrations in a new **`migrations/meta/`** directory. Boot runs them
  programmatically via the same umzug runner the tenant manager uses
  (`runPendingMigrations(meta.sequelize, 'migrations/meta')`) — one migration
  mechanism for both planes, honoring `DATA_DIR` without CLI config files.
  Domain migrations never run globally again (§4).
- `20261128000000-create-meta-tables.js` creates:

| Table | Columns |
|-------|---------|
| `Accounts` | `id` PK, `email` UNIQUE **nullable** (trakt-transition accounts add one via §6; all other accounts are created with one), `display_name`, `email_verified_at`, `role` (`user`/`admin`), `status` (`active`/`disabled`), `trakt_id` nullable*, `trakt_username` nullable* (list-owner slug fallback), `trakt_access_token` nullable*, `trakt_refresh_token` nullable*, `created_at`, `updated_at` — *dropped in phase 3. **No password column — passwords do not exist in this system.** |
| `EmailTokens` | `id`, `account_id`, `token_hash`, `type` (`login`/`device`), `expires_at`, `used_at`, `created_at` |
| `ApiTokens` | `id`, `account_id`, `token_hash` UNIQUE, `label`, `created_at`, `last_used_at`, `revoked_at` |
| `AppConfig` | `key` PK, `value` (used by phase 3 for the app-level Trakt token) |
| `VoteCodeIndex` | `code` PK, `account_id`, `vote_session_id`, `expires_at`, `created_at` |
| `Sessions` | connect-session-sequelize table (moves off the domain DB) |

`VoteCodeIndex` is included **now** (not phase 4) because a hosted install is
multi-account from this phase and `/vote/:code` joins are unauthenticated.
On vote-session create: insert `code → accountId`. On join/start/vote: look up
the code, resolve `tenantManager.forAccount(accountId)`, proceed in that
tenant; expired rows swept lazily. On cancel/complete: delete the row. The
`generateSessionCode` collision path retries up to 3× on PK violation
(`vote_session_service.js`).

## 3. Domain model refactor

- `models/index.js` (eager global instance) is replaced by
  **`models/tenant.js`** exporting `buildTenantModels(sequelize)` — same model
  files, same `associate()` pass, but on a caller-supplied instance.
- **Delete `models/user.js`** and every association touching it:
  `Person.belongsTo(User)`, `VoteSession.belongsTo(User, host)`,
  `User.hasOne(UserStreamingAccess)`, `User.hasMany(Person)`.
- Domain migration `20261128010000-tenant-foundation.js` (runs per tenant):
  - Create **`Lists`**: `id` PK, `name` NOT NULL, `description`,
    `position` INT default 0, `trakt_list_id` TEXT nullable (provenance for
    converted lists), `created_at`, `updated_at`.
  - `Watchables.list_id` INT nullable + index (routes keep using
    `trakt_list_id` until phase 2; this column exists so the conversion script
    can populate it once).
  - `VoteSessions.list_id` INT nullable (backfilled by conversion).
  - Drop `People.userId`, `VoteSessions.host_user_id`,
    `UserStreamingAccess.userId` (a tenant DB has exactly one owner).
- Code changes that follow those drops:
  - `people_service.setWatchablePeople(models, watchableId, personIds)` —
    the `userId` argument is removed; update `api/api.js` and route tests.
  - `streaming_access_service.getOrCreateUserStreamingAccess(models)` —
    the `userId` argument is removed; singleton row per tenant; update call
    sites in `api/api.js` and tests.
  - `vote_session_service` — host is implicitly the tenant owner; drop
    `hostUserId` from create/serialize.
- `Settings` semantics change silently: one row **per tenant** (googletv
  host/port per user). No schema change needed; only multi-account installs
  will notice.

## 4. Tenant manager & request middleware

- New dependency **`umzug`**. New `api/tenants/manager.js`:

```js
tenantManager.configure({ dataDir, migrationsDir: 'migrations' });
await tenantManager.forAccount(accountId)   // → { sequelize, models }
// - opens ${dataDir}/tenants/{accountId}/watchlist.sqlite
// - builds models via buildTenantModels(sequelize)
// - on first open (per-account mutex): runs pending domain migrations with
//   umzug over the tenant's queryInterface, tracked in a `TenantMigrations` table
// - caches open instances; evicts after ~10 min idle (sequelize.close())
```

- New `api/tenants/middleware.js` (`requireAccount`): resolves the account from
  (a) `req.session.accountId` → meta `Accounts`, or (b) `Authorization: Bearer
  wl_...` → sha256 hash lookup in `ApiTokens` (touches `last_used_at`), then
  sets `req.account`, `req.tenant`, and the **transitional alias**
  `req.models = req.tenant.models` so existing handlers keep working unchanged.
  Disabled accounts → 403. *(Implementation note: these semantics live on
  `AuthProvider.requireLogin` in `api/auth/auth_provider.js` rather than a
  separate middleware file — one resolution path for session, passport
  (transitional Trakt/device), and Bearer auth.)*
- `server.js`: session store moves to the meta instance; wiring order becomes
  session → passport (transitional trakt, §6) → auth/tenant middleware →
  `/api` routes. Unauthenticated routes (`/vote/:code`, auth endpoints,
  activation) do their own control-plane resolution instead of global
  `req.models` injection, which is **removed**.
- **Per-account receivers** (required now that Settings is per-tenant):
  `receiver/factory.js` becomes a class; new `api/receivers/registry.js`
  caches instances keyed by `accountId`, initialized lazily from that
  tenant's `Settings` row. `/api/play`, `/api/remote`, `/api/reconnect`, and
  settings save all route through the registry
  (`registry.forAccount(req.account.id).getReceiver(serviceType)`). The
  boot-time global `receiverFactory.init(settings)` is removed.

## 5. Mailer

New dependency **`nodemailer`**. `api/auth/mailer.js`:

- `sendMail({to, subject, text, html})` from `SMTP_*` env.
- **Login links are the authentication mechanism**, so the local/dev
  fallback (SMTP unset) logs the message **and the link** to the console —
  local self-hosting works with no mail server at all; production/hosted
  requires real SMTP (phase 5 documents deliverability).

## 6. Auth: routes & flows (passwordless)

New `api/auth/auth_provider.js` replaces `TraktOauthProvider` (which survives
in parallel until phase 3). `requireLogin` semantics move here. One mechanism
— single-use emailed links — covers **signup, login, verification, and
recovery**.

- `GET /api/auth/status` — public: `{ setupRequired: true }` when zero
  accounts exist (drives the first-run wizard), else
  `{ setupRequired: false }`.
- `POST /api/auth/setup {email, displayName?}` — allowed **only** when zero
  accounts exist; creates the first account (role `admin`) and emails a
  login link. Optional boot-time `ADMIN_EMAIL` env seeds the account row for
  headless Docker; its owner then just requests a login link.
- `POST /api/auth/register {email, displayName?}` — validates email format;
  creates the account + emails a login link. Always responds 201 (no account
  enumeration; silently no-ops on duplicate).
- `POST /api/auth/link-request {email}` — **always 202**, existing accounts
  only (new users go through `register` or a phase-6 device flow); emails a
  login link: `EmailTokens` (`type='login'`, sha256-hashed, single-use,
  15-min TTL). Per-email 3/hour, per-IP 10/hour.
- `GET /api/auth/link?token=...` — validates the single-use token, marks
  `email_verified_at` (the click **is** the verification — no separate
  verify step exists), `req.session.regenerate()`, sets `accountId`,
  redirects to a `returnTo` validated by `isSafeReturnTo`.
- `POST /api/auth/account/email {email}` — authenticated (also the path for
  trakt-transition accounts, which are created without one): emails a
  verification link to the new address; on click, swaps the email and
  re-verifies. Optional: notification to the old address (phase 4 hardens).
- `POST /api/auth/logout`, `GET /api/auth/me` →
  `{id, email, displayName, role, emailVerified, passkeyCount}`.
- API tokens: `POST /api/tokens {label}` → returns
  `{token: 'wl_<64hex>', id}` **once** (sha256 stored); `GET /api/tokens`
  (label/created/lastUsed, never the token); `DELETE /api/tokens/:id` →
  revoke.
- `POST /api/auth/device {token}` — transitional TV path (Flutter web):
  validates an `wl_` API token and establishes a session cookie. Superseded by
  phase 6 flows.
- **Move `isSafeReturnTo`** out of `trakt_oauth_provider.js` into
  `api/auth/return_to.js`; both providers use it (the trakt provider is
  deleted in phase 3).
- Basic rate limiting: new `api/rate_limit.js` (in-memory fixed window) on
  register/link-request/setup. Full sweep in phase 4.
- **Transitional Trakt login (deleted in phase 3):** passport-trakt stays, but
  the verify callback now find-or-creates an **`Account`** keyed by
  `trakt_id` (email null until set via `POST /api/auth/account/email`,
  `display_name` from the profile), stores trakt tokens on the account, and
  ensures the tenant DB exists. `serializeUser` keys the session on
  `accountId`. `requireLogin` accepts session or `wl_` Bearer — the old
  "Trakt token as Bearer" path is gone.
- Frontend: new routes `/login` (email form → "check your inbox" state with
  resend; transitional "Sign in with Trakt" button), `/register`,
  `/setup` (first-run). `Settings` gains an **Account** section (email
  display/change) and **API tokens** management. `service/api.js` 401 handling
  redirects to `/login?returnTo=...`. An auth bootstrap query
  (`/api/auth/status` + `/api/auth/me`) gates the app shell. **No password
  fields exist anywhere in the UI.**

## 7. Image scoping

- `poster_serve.js`: `localPosterPath(watchableId)` →
  `localPosterPath(watchableId, accountId)` rooted at
  `${DATA_DIR}/tenants/{accountId}/img/local/`. Same for the `POST /api/img`
  write path and `people_service`'s `peopleImageDir` (avatars).
- **Unchanged:** `img/trakt/` cache (content-addressed by trakt id, shared
  across users — no privacy content), `defaultPosterImagePath`,
  `images/movie.jpg` placeholder logic.
- All image routes already sit behind `requireAccount`, so serving is scoped
  by construction once paths are account-rooted.

## 8. Conversion script: `scripts/migrate-single-user.js`

Converts an existing single-file install to the new layout. Flags:
`--data-dir`, `--legacy-db` (default `SQLITE_STORAGE` or
`data/watchlist.sqlite`), `--email` (prompted if omitted),
`--no-trakt-names`, `--force`.

1. Create `meta.sqlite`, run meta migrations; create the `Account`
   (role `admin`) with the given email.
2. Create the tenant DB, run domain migrations on it.
3. Derive `Lists` from distinct `Watchables.trakt_list_id`; **fetch real list
   names via `getLists`/`getCollaborations` using the legacy user's stored
   token** (default; `--no-trakt-names` → `List {n}`). Populate
   `Watchables.list_id` and `VoteSessions.list_id`.
4. Copy domain rows: `Watchables` (keep trakt provenance columns),
   `Episodes`, `Notifications` (rekeyed by `list_id`), `People` /
   `WatchablePeople` (drop `userId`), `Moods` / `Genres` / `GenreMoodMaps`,
   `Settings`, `UserStreamingAccess` (drop `userId`), `VoteSessions` /
   `VoteParticipants` / `VoteCasts` (+ `VoteCodeIndex` rows for any
   non-expired sessions). Not copied: legacy `Users`, `Sessions`,
   `RefreshStatuses` (phase 2 deletes the concept), `Providers`.
5. If `AUTOMATION_API_KEY` was set: mint an `ApiToken` labeled
   `migrated-automation` and **print it once** (TV clients must update).
6. **Email a login link to the new account (or print it via the console
   fallback when SMTP is unset) — the owner's first login is that link;**
   no password is created anywhere.
7. Move `data/img/local/` and `data/img/people/` into the tenant dir; leave
   `img/trakt/` where it is.
8. Rename the legacy file to `watchlist.sqlite.bak` (never deleted);
   refuse to overwrite an existing tenant dir without `--force`.

*Follow-up (carried into [phase 2 §8](./PHASE2_LOCAL_LISTS.md)): the
conversion core is extracted into `api/migration/convert_legacy.js` and
reused by a first-run web wizard; this script remains the CLI wrapper for
headless installs and custom paths.*

## 9. Tests

- New `tests/helpers/tenant.js`: temp `DATA_DIR` per suite, fresh meta +
  tenant via the real manager, seeded account — replaces direct `models`
  requires in backend tests.
- Update: people (no `userId`), vote sessions (no host fields, code index),
  streaming access (no `userId`), `require_auth` (wl_ Bearer), api tests
  (fixture-based tenant).
- New: auth routes with a mocked mailer — register → link click → session;
  `link-request` enumeration-safe (identical 202s), single-use + TTL
  enforcement, rate limits; account-email change flow; tenant manager
  (migration-on-open, per-account isolation, eviction); conversion script
  (tiny fixture sqlite → converted tenant, list-name fallback, printed
  login link).

## 10. Acceptance criteria

- Fresh clone + `.env`: first-run wizard creates the admin account; the
  login link arrives by email (or console) and the app works exactly as
  before (Trakt lists, refresh, voting).
- No password field, password hash, or password route exists anywhere.
- Two accounts (e.g. one email-link, one trakt) on one install see fully
  isolated watchlists, people, vote sessions, posters, and settings.
- A legacy install converts via the script; the owner logs in via the
  emailed link; data, posters and episode state intact; the printed API
  token works on the TV.
- `/vote/:code` joins resolve via `VoteCodeIndex` across accounts.
- `pnpm test` and `pnpm lint` green.

## Files summary

| Kind | Items |
|------|-------|
| New | `models/meta/*`, `models/tenant.js`, `migrations/meta/20261128000000-create-meta-tables.js`, `migrations/20261128010000-tenant-foundation.js`, `api/tenants/manager.js`, `api/tenants/middleware.js`, `api/receivers/registry.js`, `api/auth/{auth_provider,mailer,return_to}.js`, `api/rate_limit.js`, `scripts/migrate-single-user.js`, `tests/helpers/tenant.js`, frontend auth pages + Settings sections |
| Changed | `server.js`, `api/api.js` (call-site signatures only), `api/routes/*`, `api/vote_session_service.js`, `api/people_service.js`, `api/streaming_access_service.js`, `api/poster_serve.js`, `receiver/factory.js`, `config/*`, `package.json` (`umzug`, `nodemailer`), `.env.example`, `frontend/src/service/api.js` |
| Deleted | `models/index.js`, `models/user.js` |

## Risks & notes

- **Email deliverability is the login path.** Locally the console fallback
  covers it; for hosted, phase 5 makes SPF/DKIM a launch requirement.
- Moving the session store invalidates existing cookies — one-time re-login,
  acceptable.
- Domain migrations must stay umzug-compatible: standard sequelize-cli
  `up(queryInterface, Sequelize)` files already are; the runner was validated
  against the full chain. Two historical migrations
  (`sortable_title`, `remove_watchable_urls`) backfilled data through the
  global model registry and were rewritten to use the migration's own
  connection — identical data outcomes, no global-model side effects.
- The `req.models` alias is deliberate phase-1 pragmatism; remove after
  phase 2 when list routes are rewritten anyway.
- Login links are short-TTL and single-use; sweep expired `EmailTokens`
  lazily so the table stays small.
- Conversion notes: per-user images are **copied** (not moved) into the
  tenant dir, and the legacy DB is preserved as `watchlist.sqlite.bak`.
- **Known gap (fixed in phase 3):** the shared per-process `TraktClient`
  imports whichever account's token was set last, so concurrent requests can
  issue Trakt calls (including `sync/history` writes) under another account's
  token. Phase 3's single app-level client removes per-user tokens entirely
  and thereby closes this. Single-account installs are unaffected.
- Pre-merge audit fixes folded in: image routes numeric-validate ids
  (traversal), link redemption is an atomic conditional update, email-change
  links are addressed to the *new* address, vote-code index creation never
  destroys another account's row, `isSafeReturnTo` rejects backslashes, and
  the receiver registry / transitional-login session paths were repaired.
- Login links are short-TTL and single-use; sweep expired `EmailTokens`
  lazily so the table stays small.
