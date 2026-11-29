# watchlist

Personal watchlist with local lists, streaming availability, swipe-to-vote
picking sessions, and Google TV / ADB playback. Trakt.tv is used only as a
**read-only** metadata/search service (one app-level account) — there is no
per-user Trakt login.

![Watchlist UI](images/ui.png?raw=true "UI")

Launch titles in a browser or on a Google TV. The Google TV player includes a
full remote for profiles and episodes.

![Watchlist Remote](images/remote.png?raw=true "Remote")

Architecture and phased plan: [docs/multitenant/OVERVIEW.md](docs/multitenant/OVERVIEW.md).

---

## Self-hosting quickstart

Local installs need **no SMTP** — sign-in links print to the server console.
Passkeys (Settings → Passkeys) are optional locally and recommended.

1. Copy env and set at least Trakt app credentials + `SESSION_SECRET`:

   ```bash
   cp .env.example .env
   # Edit .env: TRAKT_CLIENT_ID, TRAKT_CLIENT_SECRET, SESSION_SECRET, APP_URL
   ```

2. Run with Docker **or** Node:

   ```bash
   mkdir -p data
   docker run --name=watchlist \
     --volume="$PWD/data:/usr/src/watchlist/data" \
     --volume="$PWD/.android:/root/.android" \
     --network=host \
     --env-file=.env \
     --restart=unless-stopped \
     --detach \
     ghcr.io/tthomas48/watchlist:latest
   ```

   Same-LAN Google TV / ADB needs `--network=host` (or equivalent) so the
   container can reach your TV. Receivers are **per-account**; a hosted
   server on the public internet cannot reach a TV on your LAN.

   Or without Docker (Node 24 + pnpm):

   ```bash
   corepack enable && pnpm install
   pnpm run trakt:app-auth   # once — store the app-level Trakt token
   pnpm start
   ```

3. Open `APP_URL` (default `http://localhost:8000`). The first-run wizard
   creates your account; when SMTP is unset the login link is printed in the
   container/server logs. Add a passkey from Settings when convenient.

4. **TV app sign-in:** use the device flow described in
   [docs/TV_CLIENT_AUTH.md](docs/TV_CLIENT_AUTH.md) (email magic-link or
   code+QR). Or mint a token under Settings → API tokens and enter it
   manually. Bearer `Authorization: Bearer wl_…` on every API call.

5. **Episode badges:** unscheduled installs use the in-app **Check for new
   episodes** button. For automatic daily badges on a bare-metal install:

   ```cron
   0 4 * * * cd /opt/watchlist && node scripts/episode-sweep.js
   ```

   Hosted compose schedules this for you (see below).

Optional: set `RAPIDAPI_KEY` for streaming-availability lookups; omit it to
disable that feature without breaking the app.

---

## Upgrading from the single-user version

1. Pull the new image (or update the git checkout) and start the app with the
   same `data/` volume that held your old `watchlist.sqlite`.
2. Visit the site — the first-run wizard detects the legacy DB and converts
   it in the browser (enter your email, click the emailed/console link).
   Details: [phase 2 §8](docs/multitenant/PHASE2_LOCAL_LISTS.md).
3. For headless installs or a custom DB path:

   ```bash
   node scripts/migrate-single-user.js --email you@example.com
   # optional: --legacy-db /path/to/watchlist.sqlite
   ```

`AUTOMATION_API_KEY` / `AUTOMATION_USER_ID` and `SQLITE_STORAGE` are **no
longer read at runtime**. Conversion can mint a per-account API token (shown
once) for the TV app.

---

## Hosted instance

Use [compose.hosted.yml](compose.hosted.yml) behind TLS (example:
[deploy/Caddyfile.example](deploy/Caddyfile.example)).

**Runbook (in order):**

1. **DNS + TLS** — reverse proxy terminates TLS; set `TRUST_PROXY=1` and
   `APP_URL=https://your.domain` in `.env`.
2. **SMTP** with a verified sending domain (SPF/DKIM). Signup and every
   email-link login depend on deliverability (passkeys reduce daily link
   use but do not remove the need for mail).
3. Start the stack (`docker compose -f compose.hosted.yml up -d`). Meta
   migrations run at boot. Create the admin via the setup wizard (zero
   accounts) **before** opening signup, or seed `ADMIN_EMAIL`.
4. One-time Trakt app auth:

   ```bash
   docker compose -f compose.hosted.yml run --rm app pnpm run trakt:app-auth
   ```

   Confirm `GET /api/capabilities` → `{ traktAppConfigured: true }` (after
   login).
5. Open signup; watch rate limits. Trakt is a shared app-level budget —
   see [phase 3](docs/multitenant/PHASE3_TRAKT_READ_ONLY.md).

The compose `sweep` sidecar runs `node scripts/episode-sweep.js` daily at
04:00 via supercronic. Backups: stop or checkpoint, then copy the
`DATA_DIR` volume (`meta.sqlite` + `tenants/`). Per-account export:
`GET /api/export` (Settings → Download my data). Admin disable:
`POST /api/admin/accounts/:id/disable` (admin session). Optional
`SENTRY_DSN` for error alerts.

Full deploy notes: [docs/multitenant/PHASE5_DEPLOY_DOCS.md](docs/multitenant/PHASE5_DEPLOY_DOCS.md).

---

## Develop

### Account setup

- Optional ngrok tunnel for HTTPS on a laptop: set `NGROK_AUTHTOKEN`,
  `NGROK_DOMAIN`, and `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` in `.env`.
- Create a Trakt.tv OAuth app: https://trakt.tv/oauth/applications  
  Redirect URI (exact): `http://localhost:17742/callback`
- Store the application account token once (Trakt is read-only metadata —
  there is no user login with Trakt):

  ```bash
  pnpm run trakt:app-auth
  ```

### Install code

```bash
corepack enable
pnpm install
cp .env.example .env
# Add Trakt secrets + SESSION_SECRET
pnpm run start-dev
```

### Database tasks

Migrations for the control plane and each tenant DB run automatically at
boot / first open. To scaffold a new tenant migration:

```bash
pnpm exec sequelize-cli migration:create --migrations-path=migrations/ --name my_migration_name
```

### Tests / lint

```bash
pnpm run lint
pnpm test
```

---

## Docs

| Doc | Topic |
|-----|--------|
| [docs/multitenant/OVERVIEW.md](docs/multitenant/OVERVIEW.md) | Multi-tenant architecture |
| [docs/TV_CLIENT_AUTH.md](docs/TV_CLIENT_AUTH.md) | TV / device login protocol |
| [docs/BUSINESS_LOGIC.md](docs/BUSINESS_LOGIC.md) | Voting, lists, episode checks |
| [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md) | Multi-tenant cutover notes |
