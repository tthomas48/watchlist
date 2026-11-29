# TV / device client authentication

TV and set-top clients (Android TV `watchlisttv`, Roku, Apple TV) authenticate
with a long-lived per-account API token (`wl_…`) sent as
`Authorization: Bearer` on every API call. There is **no Trakt login** for
devices and no shared `AUTOMATION_*` env key.

Protocol details and security properties:
[multitenant/PHASE6_DEVICE_LOGIN.md](./multitenant/PHASE6_DEVICE_LOGIN.md).

---

## Flow A — activation code (Roku, Apple TV, unknown email)

1. `POST /api/device/login-start` with `{ deviceName, clientType }`  
   (`clientType`: `roku` | `appletv` | `androidtv` | `web` | `other`).
2. Response includes `deviceId`, `userCode`, `activationUrl`, `qrUrl`,
   `pollIntervalSec`, `expiresAt`.
3. Display the user code + activation URL; render `qrUrl`
   (`GET /api/device/:userCode/qrcode.png`) as an image — no on-device QR
   generation required.
4. User opens the URL on a phone/laptop, signs in (or registers), and
   **Approves** on `/activate/:userCode`.
5. Poll `POST /api/device/login-poll` with `{ deviceId, userCode }` every
   `pollIntervalSec` seconds until `status: "approved"` and a one-time
   `token`.
6. Persist the token; use `Authorization: Bearer wl_…` thereafter.

## Flow B — email request (Android TV / AccountManager)

1. Read the device's account email (e.g. via `AccountManager`).
2. `POST /api/device/login-request` with `{ email, deviceName, clientType }`  
   — always **202** (no account enumeration).
3. User receives "Sign in to Watchlist on {deviceName}", clicks the link,
   which creates the account if needed and lands on the approval page.
4. Same poll as flow A; on `approved`, store the token.

Show the `userCode` on the TV as well so the user can open
`/activate/{userCode}` manually if mail is slow.

## Token lifecycle

- Tokens are long-lived, labeled with `deviceName`, and listed under
  **Settings → API tokens** for revocation.
- Sign out: `DELETE /api/tokens/current` with the bearer, then clear local
  state.
- Re-login repeats flow A or B.
- Errors: `410` → code expired/denied — offer "Try again"; `429` → honor
  `Retry-After`.

## Manual token entry

Settings → API tokens → **New token**. Enter the shown `wl_…` value in the
TV app. Prefer the device flows above so the token is minted and labeled
automatically.

## Embedded web (Flutter webview)

`POST /api/auth/device` with `{ "token": "wl_…" }` exchanges a bearer for a
browser session cookie. Bearer alone is enough for most JSON API clients;
this path remains for embedded-web cases only. It does **not** accept Trakt
tokens.

## API surface used by TV apps

Prefer numeric DB `Watchable.id`. Common routes: `GET /api/lists`,
`GET /api/watchlist/...`, `POST /api/play/...`, vote sessions, and the
device login endpoints above. Browse metadata conventions:
[TV_BROWSE_METADATA.md](./TV_BROWSE_METADATA.md).
