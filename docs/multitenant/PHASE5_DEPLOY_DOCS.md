# Phase 5 — Deploy & docs: local quickstart and hosted runbook

Status: **Shipped**. Depends on: [Phase 4](./PHASE4_HOSTED_HARDENING.md),
and phase 6 for the TV-client sections.

**Goal:** ship the two deployment stories cleanly, and bring the repo's docs
up to date with everything above (including committing this plan set to
`docs/multitenant/`).

---

## 1. Local self-host

- Dockerfile update: `DATA_DIR` volume replaces the sqlite-file volume;
  optional `ADMIN_EMAIL` seeding (no password exists — the first login is an
  emailed/console link); `AUTOMATION_*` removed from docs and image env.
- README **Self-hosting quickstart** (top of README):
  1. `cp .env.example .env` (Trakt app id/secret + optional SMTP; no email
     required locally).
  2. `docker run ... ghcr.io/tthomas48/watchlist:latest` or `pnpm start`.
  3. First-run wizard creates your account; the login link prints to the
     server console when SMTP is unset. Passkeys (phase 7) are optional
     locally and recommended.
  4. Native device playback works as before — document any LAN requirements
     clearly (receivers are per-account now; a hosted server cannot reach
     your TV).
  5. TV app sign-in via the phase-6 device flow (or Settings → API tokens
     for manual token entry).
- README **Upgrading from the single-user version**: pull the new image and
  visit the site — the first-run wizard detects the legacy DB and converts
  it in the browser (enter your email, click the emailed/console link;
  [phase 2 §8](./PHASE2_LOCAL_LISTS.md)). `scripts/migrate-single-user.js`
  stays documented for headless installs and custom `--legacy-db` paths.
- Local crontab example for non-Docker self-hosts wanting automatic badges:
  `0 4 * * * cd /opt/watchlist && node scripts/episode-sweep.js`.
  Unscheduled installs still get badges via the in-app "Check for new
  episodes" button — the README says so explicitly.
- `docs/BUSINESS_LOGIC.md` final pass: refresh section (rewritten in phase
  2), settings-per-account, device tokens.

## 2. Hosted instance

- `compose.hosted.yml`: app (bind `0.0.0.0` behind a TLS proxy — include a
  Caddy example with automatic certs), `DATA_DIR` volume, env:
  `APP_URL`, `SESSION_SECRET`, `TRAKT_CLIENT_ID/SECRET`, `SMTP_*`
  (login links are the auth path — deliverability is launch-critical),
  `WEBAUTHN_RP_ID` (if credentials should be shared across subdomains),
  `SENTRY_DSN`, `RAPIDAPI_KEY` (optional).
- Runbook (in order):
  1. DNS + TLS (reverse proxy terminates; app trusts first proxy — already
     configured in `server.js`).
  2. SMTP with a verified sending domain (SPF/DKIM) — signup **and every
     fallback login** depend on it (passkeys reduce but do not remove this).
  3. `pnpm exec sequelize-cli db:migrate --migrations-path migrations/meta ...`
     creates `meta.sqlite`; first registered account is a normal user —
     create the admin via the setup wizard (zero-accounts gate) **before**
     opening signup, or seed `ADMIN_*` env.
  4. `node scripts/trakt-app-auth.js` once; verify
     `/api/capabilities → { traktAppConfigured: true }`.
  5. Open signup; monitor rate limits + Trakt budget note (phase 3).
- **Episode sweep scheduling** (phase 3's script): a compose sidecar runs
  `node scripts/episode-sweep.js` daily at e.g. 04:00 (supercronic, or
  host cron with `docker compose run --rm app node scripts/episode-sweep.js`);
  a non-zero exit trips the sidecar's restart/alerting. Unscheduled
  installs fall back to the in-app check button.
- Admin runbook: `POST /api/admin/accounts/:id/disable`, backups via file
  copy, Sentry alerts.

## 3. TV client integration docs

- New `docs/TV_CLIENT_AUTH.md` (or README section) pointing at
  [PHASE6_DEVICE_LOGIN.md](./PHASE6_DEVICE_LOGIN.md):
  - Android TV (`watchlisttv`): AccountManager email → `login-request` →
    poll → store token → `Authorization: Bearer wl_...` on every call.
  - Roku / Apple TV: activation code + QR image URL, same poll.
  - Token lifecycle: long-lived, labeled with the device name, revocable in
    Settings → API tokens; re-login repeats the same flow.
- Retire all Trakt-token login instructions (README's TV app section and the
  `POST /api/auth/device` Trakt semantics).

## 4. Repo hygiene

- Commit this plan set to `docs/multitenant/` (source of truth for the
  architecture; phases marked as they ship).
- `TODO.md`: check off "Allow not using trakt.tv" and "Allow configuring
  different databases"; keep the "adb in the browser / shared server
  instance" line — it's the future local-agent story for hosted device control.
- `.env.example` final rewrite (see the overview's env table).
- Release notes per phase (semver bump each): migration steps, the phase-3
  cutover checklist, the phase-1 conversion wizard (CLI fallback for
  headless), the phase-3 sweep scheduling recipe.

## 5. Acceptance criteria

- Fresh clone → working local install in ≤ 5 commands, account created by
  the wizard, lists/voting/TV login all functional.
- `compose.hosted.yml` + Caddy up: registration email arrives, signup
  works, two test accounts isolated, export downloads and drops into a
  local install.
- No doc references Trakt login or `AUTOMATION_*`; docs match the shipped
  env table.
- The daily episode sweep is scheduled in `compose.hosted.yml` and documented
  for local self-hosts; an unscheduled install still gets badges via the
  in-app check button.
