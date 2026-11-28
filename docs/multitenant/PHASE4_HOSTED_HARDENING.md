# Phase 4 — Hosted hardening: safe to expose to the internet

Status: **Planned**. Depends on: [Phase 3](./PHASE3_TRAKT_READ_ONLY.md)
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
