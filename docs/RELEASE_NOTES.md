# Release notes — multi-tenant Watchlist (5.x)

Cutover from the single-user Trakt-synced app to the multi-tenant,
passwordless architecture described in
[multitenant/OVERVIEW.md](./multitenant/OVERVIEW.md).

## 5.0.0 — Multi-tenant foundation through passkeys

### What changed for operators

- **Layout:** `DATA_DIR` (default `data/`) holds `meta.sqlite` plus
  `tenants/{accountId}/watchlist.sqlite`. `SQLITE_STORAGE` is removed at
  runtime (conversion still reads it / the legacy file).
- **Auth:** no passwords; email login links + WebAuthn passkeys (web);
  device activation for TVs ([TV_CLIENT_AUTH.md](./TV_CLIENT_AUTH.md)).
  `AUTOMATION_API_KEY` / `AUTOMATION_USER_ID` are gone — use per-account
  API tokens.
- **Trakt:** one app-level OAuth account for search/metadata only. Run
  `pnpm run trakt:app-auth` once. No per-user Trakt login or list sync.
- **Lists:** fully local CRUD; read-triggered Trakt refresh is deleted.
- **Episode badges:** schedule `pnpm run sweep:episodes` daily (compose
  sidecar in [compose.hosted.yml](../compose.hosted.yml), or host cron).
  Unscheduled installs use the in-app check button.
- **Deploy:** local quickstart and hosted runbook in the
  [README](../README.md); details in
  [multitenant/PHASE5_DEPLOY_DOCS.md](./multitenant/PHASE5_DEPLOY_DOCS.md).

### Upgrade from single-user

1. Keep your existing `data/` (or `watchlist.sqlite`) volume.
2. Deploy 5.x and open the site — the first-run wizard converts the legacy
   DB (enter email → click link). Headless:
   `node scripts/migrate-single-user.js --email you@example.com`
   (`--legacy-db` for a custom path).
3. If you used `AUTOMATION_*`, conversion may mint a replacement API token
   (printed once). Re-pair TV clients via the device flow or Settings →
   API tokens.
4. Set `APP_URL`, `SESSION_SECRET`, and (for hosted) `SMTP_*` +
   `TRUST_PROXY`. Optional: `WEBAUTHN_RP_ID`, `ADMIN_EMAIL`, `SENTRY_DSN`,
   `RAPIDAPI_KEY`.

### Phase checklist (shipped)

| Phase | Ships |
|-------|--------|
| 1 Foundation | Control plane, tenants, email links, API tokens, conversion |
| 2 Local lists | Lists CRUD, no read-triggered refresh, web conversion wizard |
| 3 Trakt read-only | App Trakt client, meta cache, episode sweep script |
| 4 Hosted hardening | Rate limits, export, admin disable, login-link hardening |
| 5 Deploy & docs | Compose/Caddy, README, TV auth docs, this file |
| 6 Device login | Code+QR and email device flows |
| 7 Passkeys | WebAuthn primary web login |

### Phase 3 cutover reminder

After deploy, confirm `GET /api/capabilities` reports
`traktAppConfigured: true` and that search/add-item hydration works. Schedule
the episode sweep before relying on automatic badges.
