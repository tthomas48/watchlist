# Creditsroll Spaces Implementation Plan (Draft)

Status: draft (2026-12-23)
Depends on: [`SPACES_DATA_MODEL.md`](./SPACES_DATA_MODEL.md), [`ATPROTO_PORTABILITY.md`](../ATPROTO_PORTABILITY.md), [`ATPROTO_IMPLEMENTATION_PLAN.md`](../ATPROTO_IMPLEMENTATION_PLAN.md)

## Objective

Make ATProto the source of truth for Creditsroll user data where practical:

- **Public PDS repo (`at://`)**: public Popfeed-interoperable tracking records (`social.popfeed.feed.*`) when the user chooses to share/publish.
- **Creditsroll personal space (`at:space/`)**: private Creditsroll-specific data, plus Popfeed-shaped tracking records for private sync and future migration to a community generic tracking record set.
- **Local SQLite**: projection/cache/index/runtime state (rebuildable), not the primary store.

## Locked / proposed decisions (confirm before coding)

- [ ] **One personal space** to start: `app.creditsroll.library`, `key: literal:self`, authority = user DID, policy = `personalspace`.
- [ ] **Popfeed-shaped tracking records in space** for private sync/migration (field-compatible with Popfeed; namespace TBD: `app.creditsroll.tracking.*` or `app.creditsroll.feed.*`).
- [ ] **Public Popfeed records only when shared** (`listType:"default"` for shareable lists). No public "hidden" custom listType hack.
- [ ] **Dual-home rule**: shared tracking state gets a public Popfeed record + linked space record; private tracking state gets space record only. Define canonical source per record type and deterministic record links/rkeys.
- [ ] **SQLite becomes projection** for synced data; keep local-only for secrets, ephemeral runtime, and caches.
- [ ] **No secrets in space** (API tokens, passkeys, OAuth session secrets, KEM/private keys, email tokens).

## Phase S0 — Decisions + lexicon design (no runtime writes yet)

**Outcome:** schemas and mapping rules are explicit.

- [ ] Confirm namespace/name for space-mirrored tracking records.
- [ ] Define record-link model for dual-home records (public URI/CID + space URI/CID + local row id + canonical flag).
- [ ] Define rkey strategy (stable/deterministic; idempotent).
- [ ] Define "share on Popfeed" transition behavior:
  - local/space-only -> publish public `feed.list`/items/logs, link records
  - unshare -> delete public records (per 0.4 semantics), retain private space copy
- [ ] Define capability/fallback behavior when PDS does not support spaces or space OAuth scopes.

Deliverable: finalized data-classification table + lexicon drafts.

## Phase S1 — Lexicons (v0)

**Outcome:** versioned lexicon JSON in repo.

Create `lexicons/`:

- [ ] `app.creditsroll.library` (space type, `literal:self`, collections list)
- [ ] `app.creditsroll.settings` (googletv host/port, default player/UI defaults as needed)
- [ ] `app.creditsroll.streamingPrefs` (country, directServiceIds, addonsByHost, receiversEnabled)
- [ ] `app.creditsroll.moodMap` (moods + genre->mood mappings)
- [ ] `app.creditsroll.listPrefs` (shareOnPopfeed, view mode/sort overrides, published list link, local list key)
- [ ] `app.creditsroll.person` + `app.creditsroll.recommendation` (recommender graph; private by default)
- [ ] Tracking-shaped records (Popfeed-field-compatible): list/listItem/log (and review only if needed)
- [ ] Vendor Popfeed lexicons used for public interop (`social.popfeed.feed.*`, defs)

Validation:
- [ ] Lexicon JSON lint/validation test.
- [ ] Golden examples for each record type.

## Phase S2 — Space capability + auth plumbing

**Outcome:** app can detect space support and obtain space-capable auth safely.

- [ ] Add space OAuth scope support (`space:app.creditsroll.library?...`) alongside existing ATProto scopes; keep fallback when unsupported.
- [ ] Capability probe: can create/open personal space, read/write/list space records.
- [ ] Store space linkage metadata locally (space URI/type/skey/authority, support flags) — no secrets beyond existing encrypted session storage.
- [ ] Feature flag / graceful fallback: if spaces unavailable, keep local projection behavior and public-Popfeed-only path where applicable.

Tests:
- [ ] capability detection unit tests
- [ ] scope/request construction tests
- [ ] fallback path tests (no spaces support)

## Phase S3 — Settings/preferences vertical slice (smallest real space sync)

**Outcome:** Creditsroll-specific settings sync via space; local DB is cache.

- [ ] Implement space record client for `app.creditsroll.settings` and `app.creditsroll.streamingPrefs`.
- [ ] On load: read space record -> hydrate local projection; if missing, seed from local/existing values.
- [ ] On update: write local projection + enqueue/publish space record (idempotent).
- [ ] Migrate existing `Settings` and `UserStreamingAccess` rows into space records once.
- [ ] Keep API/UI contract unchanged (`/api/settings`, streaming access endpoints).

Tests:
- [ ] mapper round-trip tests
- [ ] idempotent publish tests
- [ ] fallback to local when space unavailable

## Phase S4 — Mood map + list prefs

**Outcome:** personalization and per-list share/UI prefs sync privately.

- [ ] Sync `Moods/Genres/GenreMoodMaps` as `app.creditsroll.moodMap` (or normalized records).
- [ ] Sync per-list prefs (`shareOnPopfeed`, viewModeByList, videoStoreByList, sort overrides) as `app.creditsroll.listPrefs`.
- [ ] Keep ephemeral browse filters local.

Tests:
- [ ] mood-map normalization/migration tests
- [ ] list-pref merge/conflict tests

## Phase S5 — Tracking records (Popfeed-shaped) + public share

**Outcome:** watch tracking can be private-space synced and optionally published to Popfeed.

- [ ] Model local tracking state to Popfeed-shaped records (list/listItem/log; episode/watch state included).
- [ ] Write private space tracking records for all tracked items (canonical for private sync).
- [ ] When list is marked "Share on Popfeed": publish public `feed.list` (`listType:"default"`) + related public records; link records.
- [ ] When unshared: delete public records; retain private space records.
- [ ] Import existing public Popfeed records into local projection + link to space records (dedupe by identifiers/URI).

Tests:
- [ ] mapping golden tests (movie/show/episode/log)
- [ ] dual-home link/idempotency tests
- [ ] share/unshare transition tests (delete public record on unshare)

## Phase S6 — Recommendations/people

**Outcome:** recommender graph is private/synced (and optionally publishable later).

- [ ] Sync `Person` + `WatchablePerson` as private space records.
- [ ] Decide avatar blob storage (space blob vs public blob) based on visibility.
- [ ] Keep UI behavior unchanged.

## Phase S7 — Local-tenant minimization / projection rebuild

**Outcome:** local SQLite is disposable cache.

- [ ] Rebuild tenant projection from space + public repo records.
- [ ] Mark which tables are cache-only vs local-runtime-only.
- [ ] Background refresh/reconcile on login/startup.
- [ ] Migration command for existing installs.

## TV / watchlisttv connection (no Bluesky OAuth on TV)

Keep existing device-code flow:
- TV: `/api/device/login-start` -> QR/code -> `/api/device/login-poll` -> API token.
- Phone/browser approval page: normal Creditsroll sign-in or **Sign in with Atmosphere** (web OAuth), then approve device.

Follow-ups:
- [ ] Add Atmosphere sign-in option to device approval web UX (not TV app).
- [ ] Keep Creditsroll API token as the TV credential; backend reads projection backed by PDS/space.
- [ ] Revisit direct space-scoped client access only later (higher complexity, credential handling risk).

## Risks / guardrails

- Spaces beta/API changes: isolate behind a small space client interface + capability checks.
- Public leak risk: never publish space-only records to public repo; keep explicit share flag.
- Secret leak risk: never store tokens/passkeys/session secrets in lexicon records.
- Dual-home drift: record links + deterministic rkeys + reconciliation tests.
- PDS support gaps: fallback to local projection and existing public-Popfeed path.

## Immediate next actions (recommended)

1. Confirm decisions in S0 (especially dual-home canonical rules + tracking-record namespace).
2. Create `lexicons/` with S1 v0 schemas (`app.creditsroll.library`, settings, streamingPrefs, listPrefs).
3. Implement S2 capability probe behind a feature flag.
4. Ship S3 settings/streamingPrefs vertical slice end-to-end (lowest risk, no Popfeed visibility impact).
5. Then do S5 list share + tracking records.