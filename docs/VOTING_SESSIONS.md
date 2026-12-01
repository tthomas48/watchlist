# Voting sessions API

Jackbox-style voting for a Trakt playlist. Phones join via URL; the host (web or Android) creates the session and launches the winner.

## Authentication

| Client | Auth |
|--------|------|
| Host (web) | session cookie (email-link / passkey login) |
| Android host | `Authorization: Bearer <wl_ API token>` |
| Phone voters | **None** to join — the session `code` in the URL is the gate. Start/vote additionally require the per-participant secret minted at join (`participantToken`) |

## Create session

`POST /api/vote-sessions`

**Auth:** host (session or Bearer)

**Body:**
```json
{
  "trakt_list_id": "12345",
  "trakt_list_user_slug": "username",
  "service_type": "adb-googletv"
}
```

Optional feel-like pool subset (see [FEEL_LIKE_BROWSING.md](./FEEL_LIKE_BROWSING.md)): when `use_list_filters` is true, the same single-select facets as the watchlist list API AND together to build `pool_ids`:

```json
{
  "trakt_list_id": "12345",
  "trakt_list_user_slug": "username",
  "service_type": "adb-googletv",
  "use_list_filters": true,
  "genre": "comedy",
  "mood": "comfort",
  "decade": 1980,
  "media_type": "movie",
  "q": "blade"
}
```

If the filtered pool is empty, the API returns **400** with a clear message.

**Response:**
```json
{
  "id": "uuid",
  "code": "ABC123",
  "joinUrl": "https://your-host/vote/ABC123"
}
```

Android (and the web host) should generate a QR code locally from `joinUrl`.

## Poll session state

`GET /api/vote-sessions/:code`

**Auth:** none

Returns lobby, active, final, and complete state. Poll every ~5s during play — the open vote routes are rate-limited per IP (300/min session reads, 120/min posters, 30/min join/start/vote; the read budget is sized for a party sharing one NAT IP, so do not poll faster).

```json
{
  "code": "ABC123",
  "joinUrl": "https://your-host/vote/ABC123",
  "status": "active",
  "phase": "round1",
  "serviceType": "adb-googletv",
  "participants": [{ "id": "uuid", "displayName": "Alice" }],
  "currentCandidate": {
    "id": 42,
    "title": "Movie",
    "year": 2019,
    "imageUrl": "/api/vote-sessions/ABC123/img/42",
    "overview": "...",
    "rogerebertUrl": "https://www.rogerebert.com/reviews/...",
    "webUrl": "https://..."
  },
  "finalists": [],
  "voteProgress": { "submitted": 2, "required": 4 },
  "winner": null
}
```

## Join (phones)

`POST /api/vote-sessions/:code/join`

**Body:** `{ "displayName": "Alice" }`

**Response:** `{ "participantId": "uuid", "participantToken": "64-hex", "session": { ... } }`

Store **both** values in `sessionStorage` (keyed by `code`) and send them on every start/vote call. The token is the participant's secret — it proves this phone is that participant, so a code holder cannot vote as someone else (only its sha256 is stored server-side). A stale or rejected token means joining again, which re-mints both values.

## Start (phones)

`POST /api/vote-sessions/:code/start`

**Auth:** none

**Body:** `{ "participantId": "uuid", "participantToken": "64-hex" }`

Any joined participant may start the session when at least one player has joined. The host display (`/vote-host/:code`) is read-only during lobby.

## Vote (phones)

`POST /api/vote-sessions/:code/vote`

**Body:**
```json
{
  "participantId": "uuid",
  "participantToken": "64-hex",
  "vote": "want",
  "watchableId": 42
}
```

- Round 1: `vote` is `want` or `reject` ( `watchableId` optional; server uses current candidate)
- Round 2: `vote` is `pick`, `watchableId` must be one of the three finalists
- A wrong or missing `participantToken` is **403**

## Cancel (host)

`POST /api/vote-sessions/:code/cancel`

## Play winner (host / Android)

`POST /api/vote-sessions/:code/play-winner`

**Auth:** host

Requires `status === "complete"` and winner `web_url` set. Uses the session’s `service_type`.

Alternative: `POST /api/play/:service_type/:watchable_id` with the winner id.

## Android TV host

Full integration guide for the separate Android repo: **[ANDROID_VOTING_HOST.md](./ANDROID_VOTING_HOST.md)**.

Summary:

1. Trakt OAuth → `access_token`
2. `GET /api/lists` → pick list (`ids.trakt`, `user.username`)
3. **Start Voting** → `POST /api/vote-sessions` with Bearer → `code`, `joinUrl`
4. Render QR from `joinUrl` on TV; poll `GET /api/vote-sessions/:code` every ~5s (per-IP read budget: 300/min)
5. **Lobby:** show `participants` count/names; phones call `POST .../join` and `POST .../start` (TV does not start)
6. **Round 1 / final:** display `currentCandidate` or `finalists` and `voteProgress` from poll
7. **Complete:** show `winner`; user taps Play → `POST /api/vote-sessions/:code/play-winner` (Bearer)

## Roger Ebert lookup (watchable editor)

`POST /api/watchables/:id/rogerebert-lookup` — session auth; returns `{ "url": "..." | null }` and saves when found.
