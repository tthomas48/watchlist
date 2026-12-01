# Phase 7 — Passkeys: WebAuthn as the primary web login

Status: **Shipped**. Depends on: [Phase 1](./PHASE1_FOUNDATION.md) (Accounts,
sessions, rate limiting, `APP_URL`). Only.

**Goal:** passkeys (WebAuthn) become the day-to-day web login —
phishing-resistant and passwordless (there are no passwords anywhere in the
system; phase 1 removed them). The single-use email login link from phase 1
remains the **always-available fallback and recovery path**. Device/TV clients
are unaffected (their credential is the API token from phase 6).

Lands immediately after phase 1 in the recommended order so the transitional
"email link every time" window is short.

---

## 1. Policy model

| Account state | Behavior |
|---------------|----------|
| Has passkey(s) | Passkey login — the default experience. Login page leads with "Sign in with a passkey" |
| No passkey yet | Email login link (phase 1) — works for every account, forever |
| Device-created (phase 6) | First web visit goes through a login link, then add a passkey from Settings |

- **No step-up, no 2FA gate.** With no passwords in the system there is no
  weaker factor to guard; passkey-only login is the strong path by itself.
- Hosted instances show a **dismissible "add a passkey" prompt after each
  link login** until one exists (soft nudge; a hard
  `AUTH_REQUIRE_PASSKEY` gate was considered and deferred — see overview
  open decision 3).
- The email link is *always* valid for login — it is the recovery root, the
  same trust class a password reset has in a password system. Losing all
  passkeys means using links until a new one is registered; no lockout.

## 2. Dependencies & configuration

- New deps: **`@simplewebauthn/server`** (v13+) and
  **`@simplewebauthn/browser`** (frontend).
- Env: `WEBAUTHN_RP_ID` (default: hostname of `APP_URL`; may be the eTLD+1
  if sibling subdomains will ever share credentials), `WEBAUTHN_RP_NAME`
  (default `Watchlist`). HTTPS is inherent (production already sits behind
  TLS; `localhost` is WebAuthn-valid for dev).
- Meta migration `20261220000000-create-passkeys.js`.

## 3. Schema (control plane)

`Passkeys`:

| Column | Notes |
|--------|-------|
| `id` | UUID PK |
| `account_id` | FK |
| `credential_id` | TEXT UNIQUE (base64url) |
| `public_key` | TEXT (base64url COSE key) |
| `counter` | BIGINT — clone detection |
| `transports` | TEXT (JSON array) |
| `device_type` / `backed_up` | `singleDevice` vs `multiDevice` (synced passkey) — surfaced in UI copy ("iCloud/Google-synced" vs "security key") |
| `name` | user label, default `Passkey {YYYY-MM-DD}` |
| `created_at`, `last_used_at`, `revoked_at` | revocation is soft (history) |

Challenges are session-held, never a new table:
`req.session.webauthn = { challenge, purpose: 'register' | 'login', exp }` —
120s TTL, single-use (cleared on verify).

## 4. API contract

**Registration** (authenticated web session — including the first session
created by a login link):

| Route | Behavior |
|-------|----------|
| `POST /api/auth/passkey/register/options` | `generateRegistrationOptions`: excludes existing credential ids, resident key `required`, userVerification `preferred` |
| `POST /api/auth/passkey/register {name?, credential}` | Verify; store; returns the list row |
| `GET /api/auth/passkeys` | List: name, created, lastUsed, deviceType, backedUp |
| `DELETE /api/auth/passkeys/:id` | Revoke. UI notes when it is the account's **last** passkey: "you'll receive login links until you add another" |

**Login (complete, no second factor, no passwords exist):**

| Route | Behavior |
|-------|----------|
| `POST /api/auth/passkey/login/options {email?}` | Omit `email` → discoverable/resident-key flow (usernameless, the default); provide `email` → `allowCredentials` for non-resident authenticators |
| `POST /api/auth/passkey/login {credential}` | Verify (counter regression → revoke credential + notify, per simplewebauthn guidance); `req.session.regenerate()`; sets `accountId` |

Public endpoints never reveal whether an email has an account, a passkey, or
which passkeys — identical response shapes everywhere.

**Bootstrap touchpoints** offer immediate passkey registration: first login
after setup/register/conversion, and after each hosted link login (the
dismissible prompt).

## 5. Frontend

- Login page: **"Sign in with a passkey"** is the primary control
  (usernameless discoverable flow; friendly fallback when the browser has no
  passkey for this site). "Email me a login link" is the secondary form.
- Settings → Account → **Passkeys**: list (labels, synced-vs-security-key
  badge, last used), add, revoke (last-passkey note).
- The hosted link-login prompt ("add a passkey so you can skip this next
  time") is dismissible and stops appearing once one exists.

## 6. Security notes

- Passkey login is single-factor *by design*: WebAuthn binds to origin,
  making it phishing-resistant — strictly stronger in practice than
  password + second factor (which the password surface made attackable).
- The email link keeps its phase-1 guarantees: single-use, short TTL,
  hashed, rate-limited, enumeration-safe. Email compromise is the root
  threat for this system — same as a password system's reset flow, and the
  phase-4 hardening (login notifications, email-change verification)
  addresses it.
- Counter regression on a credential → revoke + email notification.
- A user losing all passkeys keeps full access via login links; no
  recovery ceremony exists because none is needed.

## 7. Tests

- Virtual-authenticator end-to-end (simplewebauthn test helpers):
  register → logout → usernameless passkey login → session works.
- `allowCredentials` flow with a provided email; wrong-email/no-account
  responses byte-identical (no oracle).
- Revoking the last passkey: allowed, UI note only; link login still works.
- Counter regression triggers revocation + notification.
- Hosted prompt: appears after link logins until a passkey exists; absent
  once one does.

## 8. Acceptance criteria

- A passkey-only account exists end-to-end: created via wizard, signs in on
  a second browser via a synced passkey, never sees a password field
  (because none exist).
- An account with no passkey still logs in via email link; adding a passkey
  makes it the default experience.
- TV device flows (phase 6) work untouched.
- `pnpm test` / `lint` green.
