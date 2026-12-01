# Phase 4 — Hosted hardening: safe to expose to the internet

Status: **Shipped** — implementation notes in [§9](#9-implementation-notes-shipped).
Depends on: [Phase 3](./PHASE3_TRAKT_READ_ONLY.md)
(earlier phases are functional, this makes them safe for open signup).

**Goal:** everything needed to run a public instance with open signup:
rate limits, a security sweep, login-link hardening (the recovery path),
per-account data export, and minimal admin tooling.

**Non-goals:** device flows (phase 6 — its endpoints ship with their own
limits), multi-process deployments, per-user MotN keys.

---

## 1. Rate limiting (final pass)

Extend `api/rate_limit.js` (shipped basic in phase 1) into named policies,
all in-memory, single-process:

| Policy | Budget |
|--------|--------|
| Auth routes (register/link-request/setup) | 10 / 5 min per IP; 3 / hour per email for link-request |
| API surface (all `/api` behind auth) | 600 / min per account (and per IP for unauth vote routes: 30 / min) |
| Trakt-backed reads (search/check-episodes) | small per-account sub-budget so one user can't drain the shared Trakt key |
| Export | 1 / hour per account |

429 responses carry `Retry-After`. Note in code: in-memory = per-process;
fine under the single-instance assumption in the overview.

## 2. Security sweep

- **CORS**: replace the wide-open `app.use(cors())` with a lock to `APP_URL`
  (same-origin otherwise). The vote-join and activation pages are same-site.
- Sessions: `regenerate()` on login (shipped phase 1) — verify; cookie
  flags already correct for production (`SameSite=None; Secure` behind
  proxy).
- Auth responses: no account enumeration anywhere (register, forgot,
  device email-request) — identical 202/201 shapes regardless of existence.
- Input validation: email format on register/link-request/setup; limit
  `deviceName`/`label` lengths (≤ 64); body size limits already in place via
  express.json defaults.
- Account status enforced centrally: `requireAccount` rejects `disabled`
  accounts on every request (phase 1) — add tests proving no route bypasses.
- Optional: `helmet` for baseline headers (small dep; otherwise set
  `X-Content-Type-Options`, `Referrer-Policy` manually).
- Vote-code + device-code endpoints: constant-time comparisons, single-use
  enforcement, sweep-on-access for expired rows.

## 3. Login-link hardening (no password reset exists)

There is no password to reset — the single-use login link (phase 1) **is**
the recovery path, so phase 4's job is hardening that one mechanism:

- Finalize rate budgets (phase 1 shipped basic): `link-request` /
  `register` / `setup` at 10 / 5 min per IP and 3 / hour per email, with 429 +
  `Retry-After`.
- Single-use + TTL enforcement tests for `EmailTokens` (`type='login'`);
  sweep expired rows lazily.
- Optional (default on for hosted): a notification email on every link
  login ("new sign-in to your account") — cheap with the mailer present and
  the best early-warning an account's email has been compromised.
- Account-email changes: verify-before-switch + notice to the old address
  (phase 1 route; see overview open decision 4 — email is the recovery root,
  so this is the most sensitive operation in the system).
- Enumeration: `link-request`/`register` responses byte-identical for
  existing and missing accounts.

## 4. Data export

- `GET /api/export` (auth, rate-limited):
  1. `PRAGMA wal_checkpoint(TRUNCATE)` on the tenant DB.
  2. Stream a zip via **`archiver`** (new dep): `watchlist.sqlite` +
     `img/local/` + `img/people/`. Filename
     `watchlist-export-YYYYMMDD.zip`.
- Documented contract (phase 5 README): the zip is a **drop-in** — on a
  local install, place the sqlite at
  `${DATA_DIR}/tenants/{accountId}/watchlist.sqlite` (or run the adoption
  variant of the conversion script, which reuses §8 of phase 1 minus the
  legacy table mapping), images alongside, log in with your local account.
- Optional stretch: `GET /api/export.json` (Lists + Watchables JSON) for
  portability to other tools.

## 5. Admin (minimal)

- `role=admin` (first-run account, phase 1).
- `GET /api/admin/accounts` (list, with counts of lists/watchables) and
  `POST /api/admin/accounts/:id/disable` / `:id/enable`.
- No admin UI in the frontend — curl/docs only for now (stretch: a Settings →
  Admin tab).

## 6. Ops notes (documented in phase 5)

- Email deliverability is a launch requirement: SPF/DKIM on the sending
  domain, or signup silently stalls.
- Backups = file copies: checkpoint + copy `tenants/{id}/watchlist.sqlite`
  (or the whole `DATA_DIR`); no dump tooling needed.
- `RAPIDAPI_KEY` is **shared** across all users — the phase-2 design already
  caps the batch at 15 shows per sweep; if a hosted instance grows, move
  MotN to per-user keys (out of scope, noted in the overview).
- Sentry: already wired (`instrument.js`), verify DSN set for hosted.
- **Deferred from the phase-1 pre-merge audit** (fix here):
  - Gate `trust proxy` on an explicit env (`TRUST_PROXY`) instead of
    `NODE_ENV=production` — a production deploy without a reverse proxy
    makes the `req.ip`-keyed auth limiters spoofable via `X-Forwarded-For`.
  - `sessionSettings.maxAge` sits top-level instead of `cookie.maxAge`, so
    the intended one-week rolling cookie is silently ignored.
  - `handleError` returns full error objects (incl. stacks) to clients —
    gate behind `NODE_ENV`.
  - Vote-session races: `castVote`/`maybeAdvanceSession` read-modify-write
    can double-advance under concurrency; serialize per session.
  - Vote ballot stuffing: participant ids are exposed and unauthenticated,
    so any code holder can vote as any participant — an accepted
    open-join design today; revisit for hosted.
  - Email-change conflict responses ("email is already in use") let an
    authenticated caller probe the account table — consider a generic `ok`.

## 7. Tests

- Rate-limit policies (429 + Retry-After; per-account vs per-IP).
- Enumeration: register/forgot responses byte-identical for existing and
  missing accounts.
- Login links: single-use, TTL enforced, enumeration-safe; login-notification
  email fires on hosted.
- Export: zip contains a loadable sqlite (open it, count rows); WAL
  checkpoint actually truncates.
- Disabled account blocked on: API routes, vote join (host check), export.

## 8. Acceptance criteria

- Two accounts on one hosted instance are isolated by construction and by
  test; a disabled account is fully locked out.
- Login links work end-to-end with the mocked mailer and resist scripted
  abuse (rate limits, single-use, TTL, enumeration-safe).
- Export downloads, and the zip's sqlite loads as a tenant DB with all rows.
- Rate limits hold under scripted abuse (auth + vote + export).

---

## 9. Implementation notes (shipped)

Everything in §1–§8 landed as written, with the deviations and decisions
below (`pnpm test` 60 suites / 400 tests green, `pnpm run lint` clean).

**Rate limits (§1):**

- `api/rate_limit.js` grew named policy presets (`POLICIES`) plus
  `perIpLimiter` / `perAccountLimiter` / `keyedLimiter` factories, and the
  limiter exposes a synchronous `consume()` so `requireLogin` can apply the
  per-account budget inline (consumed after account resolution, before any
  tenant DB open) without breaking its all-awaited middleware shape.
- **Vote read budget deviation:** the doc's flat 30/min for unauth vote
  routes could not cover clients polling session state — the shipped
  clients polled every 1s (60 req/min per client), and a voting party
  shares one NAT IP. The clients now poll every **5s**
  (`VoteHost`/`VoteMobile`); mutations (join/start/vote) keep the doc's
  30/min per IP, session reads get 300/min per IP (≈25 polling clients
  behind one address — sized for parties, since reads are cheap DB
  lookups and the budget only guards hammering), and posters get their
  own 120/min bucket so image bursts cannot crowd out polling.
  Recorded here and in the route code.
- Trakt-read sub-budget (30/min per account) is one limiter instance per
  surface: `/trakt/search`, `/watchables/:id/check-episodes`, the
  list-level `/lists/:id/check-episodes`, **and `/img/trakt/...`** —
  the poster backfill does uncached Trakt lookups for caller-chosen
  trakt_ids, so leaving it at the 600/min API budget alone would have
  left the shared key unprotected.
- `POST /auth/device` gained the auth-surface IP limiter (§1's table
  predates noticing it was unlimited; it mints sessions from an
  unauthenticated request).

**Security sweep (§2):**

- **helmet** ships with `contentSecurityPolicy: false` (MUI/Emotion
  injects inline `<style>` elements; a real nonce/hash-based CSP needs
  Vite build + `index.html` plumbing first — tracked in `TODO.md`) and
  with `frameguard: false`: the app is deliberately embeddable in
  third-party iframes (Home Assistant panel — that is what the
  `SameSite=None` cookie exists for), which helmet's default
  `X-Frame-Options: SAMEORIGIN` would break. Revisit both with the
  future CSP.
- Session/proxy config extracted into testable `api/session_config.js`:
  `maxAge` now sits at `cookie.maxAge` (the one-week rolling cookie is
  finally in effect), `trust proxy` is gated on the new `TRUST_PROXY` env,
  and cookie hardening is split: `TRUST_PROXY` pairs `SameSite=None`
  with `secure: 'auto'` (the cookie follows `X-Forwarded-Proto` — Secure
  behind the TLS-terminating proxy, the documented shape; forcing Secure
  over a plain-http proxy hop would make the cookie unsendable), while
  direct-exposure production keeps the legacy unconditional
  `SameSite=None; Secure` pair for the HA-panel-iframe case. Boot logs
  warn about the two silent misconfigurations (`proxyConfigWarnings`:
  TRUST_PROXY with an `http://` APP_URL; proxy-less production).
  `.env.example` documents `TRUST_PROXY`.
- `handleError` in production returns `{ message }` only — the intended
  message for 4xx, a generic line for 5xx; full detail (incl. stacks)
  stays on non-production and the debug log.
- Constant-time comparisons: every secret (login tokens, API tokens,
  participant tokens, vote codes) is matched by an indexed DB lookup on
  a sha256 hash / primary key — no user-controlled value is ever
  compared in JS, so there is no early-exit comparison to make
  timing-constant (`crypto.timingSafeEqual` has no call site by design;
  this is documented at each lookup). Abuse resistance on the open
  surface comes from the per-IP limiters.
- `VoteCodeIndex` rows are destroyed on cancel (existing), swept lazily
  on expiry access (existing), and now also swept when a read cancels an
  expired session (`expireIfNeeded`) — but **kept after completion** so
  phones can keep polling the winner until the 4h TTL sweeps them.

**Login-link hardening (§3):**

- `mailer.sendLoginNotificationEmail` fires (fire-and-forget) on every
  link redemption — including `email_change` redemptions, which also
  establish a session — and `sendEmailChangeNoticeEmail` notifies the
  **old** address after an email change. Both are skipped when SMTP is
  unset (local console installs) rather than spamming the log.
- Expired `EmailTokens` are swept lazily (time-gated: at most one DELETE
  per 10 minutes) from the issue and redeem paths; no timer.
- Enumeration tests were sharpened to the property that actually matters:
  the response must be a function of the request input only — register
  was compared before/after the account exists for the same email, and
  the email-change conflict path issues its link fire-and-forget so the
  success and conflict paths are also latency-identical, not just
  shape-identical.

**Export (§4):**

- **archiver is pinned to v7** — v8 is ESM-only and this backend is
  CommonJS (`require('archiver')` fails outright on v8). Re-evaluate only
  when the codebase itself moves to ESM.
- `applyConnectionPragmas` (WAL) now runs once per SQLite open — meta at
  boot and each tenant on open, via the shared migration runner — making
  the overview's "WAL + busy_timeout cover the sweep overlap" statement
  true. `busy_timeout` is per-connection state, so it rides the pool's
  `afterCreate` hook (`sqliteAfterCreate`, wired into both Sequelize
  factories) rather than a one-shot pragma that only the migration
  connection would keep.
- The export's `watchlist.sqlite` is a **`VACUUM INTO` snapshot**, not
  the live file: a plain file copy can be torn by concurrent writes (the
  episode sweep overlaps the web process by design) or silently miss WAL
  frames a busy checkpoint could not fold in, and `VACUUM INTO` is
  SQLite's online backup — committed, consistent, independent of
  concurrent writers. The `PRAGMA wal_checkpoint(TRUNCATE)` still runs
  first as hygiene (phase 5 documents backups as "checkpoint + copy").
  The export test proves the snapshot by writing rows immediately before
  export and loading the extracted sqlite.
- Zip layout matches the phase-5 drop-in contract:
  `watchlist.sqlite`, `img/local/…`, `img/people/…`, filename
  `watchlist-export-YYYYMMDD.zip`; DEFLATE level 1 (JPEGs and sqlite gain
  nothing from higher effort); missing image dirs are skipped (fresh
  accounts); the snapshot temp file and its stream are cleaned up on
  completion, error, and client abort; mid-stream errors destroy the
  connection and report to Sentry (no JSON error is possible once
  headers are on the wire).
- Frontend: Settings → Account gains a **Data → "Download my data"**
  button (XHR-style fetch so the hourly 429 surfaces as a message
  instead of navigating the tab to a JSON error body).
- `export.json` was deferred (planning decision); it remains a cheap
  follow-up in `api/routes/export.js` if wanted.

**Admin (§5):**

- `GET /api/admin/accounts` reports per-tenant `lists`/`watchables`
  counts; accounts that never logged in (no tenant file) report zeros
  without forcing their DB into existence. Disable/enable are
  idempotent; **an admin cannot disable their own account**, and the
  disable runs a post-flip check that reverts the request's own target
  when it would leave the instance with zero active admins (a
  pre-check would pass on both sides of two admins racing each other's
  disable — there is no re-enable path without an admin).
- Disabling is enforced immediately everywhere it matters: every
  authed request (requireLogin), bearer paths, the export route, and —
  new in phase 4 — the open vote surface: `resolveVoteTenant` checks the
  host account's status, so a disabled host's codes stop resolving like
  unknown codes.

**Deferred audit fixes (§6):**

- The vote race fix is three-part: a module-level per-session write mutex
  (`serializeSessionWrite`), an under-lock re-read of the session row in
  `castVote`/`startSession`, and — a pre-merge review finding — the same
  lock on **every** status write: `cancelSession`, `expireIfNeeded`'s
  cancel, and `joinSession`. The mutex alone was not enough on two
  counts: the routes construct a fresh service per request, and the
  stale instance the caller held was itself the double-advance vector;
  and a cancel landing between a vote's under-lock re-read and its
  advance write would have been overwritten, resurrecting a cancelled
  session. `joinSession` re-checks lobby status under the lock so a
  join racing a start cannot slip a participant into an active session
  (which the all-must-vote tally would then never complete).
- Ballot stuffing: **participant tokens** (planning decision). Join
  mints a 64-hex secret, stores only its sha256 (`token_hash` on
  `VoteParticipants`, domain migration `20261211000000`, lazily applied
  per tenant; nullable so pre-existing rows from in-flight sessions age
  out via the 4h TTL instead of blocking the migration). Start/vote
  validate by hashed lookup and reject 403. `VoteMobile` stores both
  values in `sessionStorage` per code; a rejected secret falls back to
  the join form (rejoining re-mints). The TV host apps never call
  join/start/vote, so the change is contained to this repo's web client.
- Email-change conflict responses now return the generic `ok` shape and
  silently skip the link (closes the account-table probe).

**Docs updated alongside:** `VOTING_SESSIONS.md` and
`ANDROID_VOTING_HOST.md` (participant token in the join/start/vote
bodies, 5s polling under the per-IP budgets), `BUSINESS_LOGIC.md`
(open-join model now authenticated by participant tokens),
`.env.example` (`TRUST_PROXY`), `TODO.md` (real-CSP follow-up).
Pre-existing staleness in `VOTING_SESSIONS.md`'s create-session body
(phase-2-era `trakt_list_id` fields) is left for phase 5's docs pass.
