# Phase 6 — Device login: TV clients, activation codes, email magic links

Status: **Planned**. Depends on: [Phase 1](./PHASE1_FOUNDATION.md) (ApiTokens,
EmailTokens, mailer, rate limiting, `APP_URL`, `isSafeReturnTo`). Can be built
in parallel with phases 2–3; must land before phase 5's TV docs.

**Goal:** TV and set-top clients (Android TV `watchlisttv`, Roku, Apple TV)
can log in — and **create a new account for their user** — with no typing on
the TV. One client-agnostic protocol, two entry points, both ending in a
long-lived Bearer token.

---

## 1. The two flows

**Flow A — activation code (Roku, Apple TV, anything without a known email):**

```
TV:  POST /api/device/login-start {deviceName, clientType}
  ←   { deviceId, userCode, activationUrl, qrUrl, pollIntervalSec, expiresAt }
TV:  display userCode + activationUrl (+ <img src=qrUrl>)
User: opens activationUrl on phone/laptop → logs in (or registers) →
      sees "Sign in 'Living Room Roku'?" → Approve
TV:  POST /api/device/login-poll {deviceId, userCode}   (every 5s)
  ←   { status: "approved", token: "wl_...", accountId, displayName }
```

**Flow B — email request (Android TV, which knows the account email via
AccountManager):**

```
TV:  POST /api/device/login-request {email, deviceName, clientType}
  ←   { deviceId, userCode, pollIntervalSec, expiresAt }      // always 202
User: receives "Sign in to Watchlist on {deviceName}",
      clicks ${APP_URL}/api/auth/link?token=...&next=/activate/{userCode}
      → account is created if it doesn't exist (email-verified, passwordless)
      → web session established → approval page → Approve
TV:  POST /api/device/login-poll {deviceId, userCode}
  ←   { status: "approved", token: "wl_...", accountId, displayName }
```

Both flows converge on the same poll endpoint and the same outcome: a
`wl_` API token (phase 1) used as `Authorization: Bearer` on all API routes.
Flow B is exactly flow A with the email link substituting for "go to this
URL and log in". **Account creation is built into the link** — this is what
makes "create a new account for the current user" happen with zero TV input.

## 2. Control-plane schema

Meta migration `20261215000000-create-device-logins.js`:

```
DeviceLogins
  id            UUID PK            // deviceId — secret to the device
  user_code     TEXT UNIQUE        // 8 chars, SESSION_CODE_CHARS alphabet
  device_name   TEXT               // ≤ 64 chars, client-supplied
  client_type   TEXT               // androidtv | roku | appletv | web | other
  status        TEXT               // pending | approved | denied | expired
  account_id    INTEGER NULL       // set on approval
  api_token_id  INTEGER NULL       // minted ApiTokens row
  email_requested TEXT NULL       // flow B only
  link_token_id INTEGER NULL       // EmailTokens (type='device') row
  created_at, expires_at (15 min), approved_at
```

`EmailTokens` (phase 1) gains rows with `type='device'` (15 min TTL,
single-use, sha256-hashed). `user_code` collisions retry like vote codes.

## 3. API contract

| Route | Notes |
|-------|-------|
| `POST /api/device/login-start` `{deviceName, clientType}` | Creates a pending `DeviceLogins` row. Responds `deviceId` (uuid), `userCode`, `activationUrl = ${APP_URL}/activate/${userCode}`, `qrUrl = /api/device/${userCode}/qrcode.png`, `pollIntervalSec: 5`, `expiresAt` |
| `POST /api/device/login-request` `{email, deviceName, clientType}` | **Always 202** with the same poll payload (no account enumeration). If the email is well-formed: create the pending row + `EmailTokens(type='device')` + email containing `${APP_URL}/api/auth/link?token=...&next=/activate/${userCode}`. Per-email limit 3/hour, per-IP limit 10/hour |
| `POST /api/device/login-poll` `{deviceId, userCode}` | Requires the matching pair (the device that started the flow is the only one that can redeem). → `{status}` or, when approved, `{status:"approved", token, accountId, displayName}`. `410` when expired/denied (terminal — client shows the error and offers a fresh code) |
| `GET /activate/:userCode` | React route. Unauthenticated → login/register with `returnTo`; authenticated → shows `deviceName` + `clientType` + **Approve / Deny** |
| `POST /api/device/:userCode/approve` (auth) | Mints an `ApiTokens` row labeled `{deviceName}`, sets `status=approved`, links `account_id`/`api_token_id` |
| `POST /api/device/:userCode/deny` (auth) | `status=denied` |
| `GET /api/device/:userCode/qrcode.png` | Server-rendered QR of `activationUrl` (new dep **`qrcode`**; the existing `qrcode.react` is frontend-only). All TV clients — Roku included — just display this image URL |
| `GET /api/auth/link?token=...&next=...` | Validates the single-use `EmailTokens(type='device')` row; **creates the account if missing** (`email_verified_at=now`, role `user` — no password exists anywhere in the system); establishes a web session; redirects to `next` (validated by `isSafeReturnTo`, phase 1) |
| `DELETE /api/tokens/current` (Bearer) | A device revoking its own token (TV "sign out"); `last_used_at` lookup already identifies the row |

Poll responses transition `pending → (approved | denied | expired)`; sweep
expired rows lazily on access (mirrors `VoteCodeIndex`).

Note: `POST /api/auth/link-request` is no longer an extension — it is
phase 1's core web login (single-use links, existing accounts only,
202-always). Flow B below reuses the identical link mechanism, just
addressed to a device's approval page.

## 4. Client integration notes

**watchlisttv (Android TV):**
1. Read the device's primary account email via `AccountManager`.
2. `POST /api/device/login-request` with `clientType: "androidtv"` and a
   sensible `deviceName` (e.g. model + room if available).
3. Show "Check your email on any device" + the `userCode` (so the user can
   also open `/activate/{userCode}` manually if the email is slow).
4. Poll every `pollIntervalSec`; on `approved`, persist the token
   (encrypted shared prefs) and use `Authorization: Bearer` everywhere —
   identical to today's automation-key usage, so the HTTP layer doesn't
   change.
5. "Sign out" calls `DELETE /api/tokens/current` with the bearer and clears
   local state.
6. Errors: `410` → show "code expired" + a "Try again" that restarts the
   flow; `429` → honor `Retry-After`.

**Roku / Apple TV (planned):** flow A verbatim — display `userCode` +
`activationUrl`, render `qrUrl` as an image (no on-device QR generation
needed). Nothing platform-specific exists server-side; `clientType` is
telemetry for the approval page ("Sign in 'Living Room Roku'?").

**Web/TV Flutter app:** today's `POST /api/auth/device` (wl_ token → session
cookie) remains for the embedded-web case and is unchanged by this phase.

## 5. Security properties

- The poll requires the `deviceId`/`userCode` pair — guessing a visible code
  is not enough to redeem the token.
- Link tokens: single-use, hashed, 15-min TTL; approval itself needs either
  the link (fresh email proof) or an authenticated web session.
- No account existence leaks: `login-request` (and optional
  `link-request`) always 202/identical responses.
- Flow-B emails are addressed to the *account owner's* address — an
  attacker cannot push a login email to someone else's TV session without
  that owner clicking; per-email rate limits cap abuse.
- Minted tokens are labeled with the device name and appear in Settings →
  API tokens for revocation ("Living Room Roku — revoke").
- Optional (nice-to-have): confirmation email "new device signed in:
  {deviceName}" after approval.
- Every account is passwordless (see overview decisions). Flow-B-created
  accounts log into the web with the same single-use login links (phase 1)
  or a passkey (phase 7); device email links here carry the same email-proof
  trust as web login links — one mechanism, two entry points.

## 6. Tests

- Flow A end-to-end (mocked mailer, fake web session): start → approve →
  poll returns token; token authenticates `/api/lists`.
- Flow B end-to-end: request → click link (new email) → **account created +
  verified** → approve → poll token; repeat with existing email → no new
  account.
- Deny → poll `denied`; expiry → poll `410`; wrong deviceId/userCode pair →
  `404`; second redemption attempt → `410` (single-use).
- Rate limits: `login-request` per-email and per-IP; poll flood → `429`.
- QR endpoint: `image/png`, decodes to `activationUrl`.
- `DELETE /api/tokens/current` revokes and blocks the next request.

## 7. Acceptance criteria

- An Android TV client with zero stored credentials logs in by detecting
  the account email and having the user click one emailed link; a brand-new
  user is provisioned the same way.
- A code-only client (Roku-style harness) logs in via URL + QR with no email
  knowledge.
- All devices converge on the same Bearer token usage; Settings shows and
  can revoke every device.
- `pnpm test` / `lint` green.
