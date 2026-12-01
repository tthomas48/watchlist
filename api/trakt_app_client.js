const crypto = require('crypto');
const debug = require('debug')('watchlist:trakt-app');
const { Op } = require('sequelize');
const TraktClient = require('./traktclient');
const { metaDb } = require('./meta_db');
const ErrorWithStatus = require('../ErrorWithStatus');

/**
 * Application-level Trakt client (phase 3 —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §1).
 *
 * One shared, read-only identity talks to Trakt for every user; per-user
 * Trakt tokens no longer exist anywhere. The token lives in AppConfig
 * (`scripts/trakt-app-auth.js` writes it); this wrapper:
 *
 *   - imports/refreshes it lazily (refresh single-flighted — Trakt rotates
 *     refresh tokens single-use — and memoized; a definitive grant
 *     rejection clears the stored token so the capabilities flag flips
 *     false and lookups degrade instead of crashing, while transient
 *     failures keep the credential; re-running the auth script heals a
 *     degraded live process),
 *   - fronts the read surface with the shared `TraktMetaCache`
 *     (cache-first; stale rows swept lazily on write),
 *   - funnels every outbound call through a simple token budget so N users
 *     sharing one key cannot hammer Trakt (queued, never failed).
 *
 * `getImages` is deliberately NOT meta-cached: posters keep the existing
 * content-addressed disk cache (`img/trakt/`), which is a stronger cache.
 *
 * Technical note: the trakt.tv lib only attaches `Authorization` on
 * `auth: true` endpoints, and the entire remaining read surface
 * (search/text, search/id, seasons/summary, videos) is public — so the
 * token currently rides along as posture/terms signal + capabilities flag
 * and is kept healthy (refresh path) for any future authenticated endpoint.
 */

const APP_REDIRECT_URI = 'http://localhost:17742/callback';

const APP_TOKEN_KEYS = {
  accessToken: 'trakt_app.access_token',
  refreshToken: 'trakt_app.refresh_token',
  expiresAt: 'trakt_app.expires_at',
};

const DEFAULT_TTL_MS = {
  searchText: 60 * 60 * 1000, // 1h
  searchByTraktId: 24 * 60 * 60 * 1000,
  // 24h on seasons matches the daily sweep cadence ON PURPOSE: the sweep is
  // the freshness mechanism and repopulates daily; the cache's other job is
  // cross-tenant dedup (one fetch per distinct show) and making manual
  // same-day check-episodes presses nearly free. Do not "fix" the mismatch.
  getSeasons: 24 * 60 * 60 * 1000,
  getVideos: 24 * 60 * 60 * 1000,
};

// Rows older than every TTL are unservable; they are swept lazily (a random
// sample of writes) so the table never grows unbounded.
const STALE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_SWEEP_PROBABILITY = 0.1;

/**
 * Deterministic JSON for cache keys: object keys sorted, arrays ordered.
 * @param {unknown} value
 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * In-process token bucket (~150 req/min sustained, burst 300 by default).
 * Callers await `take()`; when the bucket is empty the call is queued, not
 * failed.
 */
function createTokenBucket({ capacity = 300, tokensPerSecond = 2.5, tickMs = 100 } = {}) {
  let available = capacity;
  let lastRefillAt = Date.now();
  const waiters = [];
  let timer = null;

  function refill() {
    const now = Date.now();
    const elapsedSeconds = (now - lastRefillAt) / 1000;
    if (elapsedSeconds > 0) {
      available = Math.min(capacity, available + elapsedSeconds * tokensPerSecond);
      lastRefillAt = now;
    }
  }

  function pump() {
    while (waiters.length > 0) {
      refill();
      if (available < 1) {
        return;
      }
      available -= 1;
      const waiter = waiters.shift();
      waiter.resolve();
    }
  }

  function ensureTimer() {
    if (timer) {
      return;
    }
    timer = setInterval(() => {
      pump();
      if (waiters.length === 0) {
        clearInterval(timer);
        timer = null;
      }
    }, tickMs);
    timer.unref?.();
  }

  async function take() {
    refill();
    if (available >= 1 && waiters.length === 0) {
      available -= 1;
      return;
    }
    await new Promise((resolve) => {
      waiters.push({ resolve });
      ensureTimer();
    });
    // The pump deducted this waiter's token before resolving.
  }

  return { take };
}

/** got HTTPError shape: err.response.statusCode. */
function isTraktUnauthorized(err) {
  return Boolean(err && err.response && err.response.statusCode === 401);
}

/**
 * A definitive rejection from Trakt's token endpoint — the credential
 * itself is dead (invalid_grant / invalid_client / a token-endpoint 401).
 * Only these may ever clear the stored credential. Everything else
 * (429, 5xx, DNS, socket, timeouts) is transient and must keep the rows so
 * a valid credential survives an outage. Shapes come from the trakt.tv
 * lib's `_exchange`: 400s rethrow as got HTTPError (err.response); token
 * 401s rethrow as a plain Error built from the www-authenticate header;
 * network faults have neither.
 */
function isDefinitiveGrantRejection(err) {
  if (err && err.response) {
    return err.response.statusCode === 400;
  }
  return /invalid_(?:grant|client|request)|error=/i.test(String(err?.message || ''));
}

/**
 * @returns {Promise<{accessToken: string|null, refreshToken: string|null,
 *   expiresAt: number|null}>}
 */
async function readAppTokenConfig() {
  try {
    const { models } = metaDb();
    const rows = await models.AppConfig.findAll({
      where: { key: Object.values(APP_TOKEN_KEYS) },
    });
    const byKey = {};
    rows.forEach((row) => { byKey[row.key] = row.value; });
    const expiresRaw = byKey[APP_TOKEN_KEYS.expiresAt];
    return {
      accessToken: byKey[APP_TOKEN_KEYS.accessToken] || null,
      refreshToken: byKey[APP_TOKEN_KEYS.refreshToken] || null,
      expiresAt: expiresRaw != null && expiresRaw !== '' ? Number(expiresRaw) : null,
    };
  } catch (e) {
    // No control plane at hand (tests, degraded boot): proceed unauthenticated.
    debug(`app token read failed: ${e.message}`);
    return { accessToken: null, refreshToken: null, expiresAt: null };
  }
}

/**
 * Upsert the app token bundle into AppConfig. Values are strings; the
 * lib's `expires` is epoch-ms.
 * @param {{access_token: string, refresh_token: string, expires: number}} token
 */
async function persistAppToken(token) {
  const { models } = metaDb();
  const entries = [
    [APP_TOKEN_KEYS.accessToken, token?.access_token],
    [APP_TOKEN_KEYS.refreshToken, token?.refresh_token],
    [APP_TOKEN_KEYS.expiresAt, token?.expires != null ? String(Number(token.expires)) : null],
  ];
  for (let i = 0; i < entries.length; i += 1) {
    const [key, raw] = entries[i];
    // eslint-disable-next-line no-await-in-loop
    await models.AppConfig.upsert({ key, value: raw == null ? null : String(raw) });
  }
}

async function clearAppToken() {
  try {
    const { models } = metaDb();
    await models.AppConfig.destroy({ where: { key: Object.values(APP_TOKEN_KEYS) } });
  } catch (e) {
    debug(`app token clear failed: ${e.message}`);
  }
}

/** Capabilities flag: has the install run scripts/trakt-app-auth.js? */
async function isTraktAppConfigured() {
  try {
    const { models } = metaDb();
    const row = await models.AppConfig.findOne({
      where: { key: APP_TOKEN_KEYS.accessToken },
    });
    return Boolean(row && String(row.value || '').trim());
  } catch {
    return false;
  }
}

class TraktAppClient extends TraktClient {
  /**
   * @param {{
   *   clientId?: string,
   *   clientSecret?: string,
   *   redirectUri?: string,
   *   bucket?: {take: Function},
   *   bucketOpts?: {capacity?: number, tokensPerSecond?: number, tickMs?: number},
   *   ttlMs?: Partial<typeof DEFAULT_TTL_MS>,
   * }} [opts]
   */
  constructor(opts = {}) {
    const clientId = opts.clientId ?? process.env.TRAKT_CLIENT_ID;
    if (!clientId) {
      throw new Error('TRAKT_CLIENT_ID is not configured');
    }
    super(
      clientId,
      opts.clientSecret ?? process.env.TRAKT_CLIENT_SECRET,
      opts.redirectUri ?? APP_REDIRECT_URI,
    );
    this.bucket = opts.bucket || createTokenBucket(opts.bucketOpts);
    this.ttlMs = { ...DEFAULT_TTL_MS, ...opts.ttlMs };
    this.ensureInFlight = null;
    /**
     * Token-layer state. `tokenLoaded` gates DB reads: once the in-memory
     * bundle is imported it is the working copy, so concurrent refreshes
     * cannot be clobbered by a stale re-import. After a definitive grant
     * rejection it returns to re-read mode so a re-run of
     * scripts/trakt-app-auth.js heals the live process without a restart.
     */
    this.tokenLoaded = false;
    this.tokenConfigured = false;
    /** @type {Promise<boolean>|null} */
    this.refreshInFlight = null;
    /** @type {Map<string, Promise<unknown>>} cache-key → in-flight fetch */
    this.fetchInFlight = new Map();
  }

  /**
   * Import the stored app token (memoized per in-flight batch). The lib
   * auto-refreshes an expired token; the rotation is persisted. Returns
   * false when no token is stored — public endpoints proceed with
   * client_id alone (search still works; this is the degraded mode the
   * capabilities flag reports).
   */
  ensureToken() {
    if (!this.ensureInFlight) {
      this.ensureInFlight = this.loadToken().finally(() => {
        this.ensureInFlight = null;
      });
    }
    return this.ensureInFlight;
  }

  async loadToken() {
    if (this.tokenLoaded) {
      return this.tokenConfigured;
    }
    const config = await readAppTokenConfig();
    if (!config.accessToken) {
      // No stored credential (never configured, or cleared after a
      // definitive rejection). Stay in re-read mode: cheap enough in the
      // degraded state, and a re-run of the auth script heals the process.
      this.tokenConfigured = false;
      return false;
    }
    try {
      await this.traktClient.import_token({
        access_token: config.accessToken,
        refresh_token: config.refreshToken,
        expires: config.expiresAt,
      });
    } catch (e) {
      if (isDefinitiveGrantRejection(e)) {
        debug(`app token rejected by Trakt (${e.message}) — clearing stored token`);
        await clearAppToken();
        this.tokenConfigured = false;
        return false;
      }
      // Transient (429/5xx/DNS): keep the rows, retry on a later call.
      debug(`app token import failed transiently (${e.message}) — will retry`);
      return false;
    }
    // Imported (the lib may have auto-refreshed an expired token): the
    // in-memory bundle is now the working copy — never re-imported over.
    this.tokenLoaded = true;
    this.tokenConfigured = true;
    await this.persistTokenBundle(config);
    return true;
  }

  /**
   * Persist the current lib bundle to AppConfig, skipping when it matches
   * `previousConfig`. Never throws and NEVER clears: a locked SQLite after
   * a successful Trakt rotation must not cost the credential — the
   * rotation stays in memory, one immediate retry covers brief locks, and
   * the stored rows simply go stale rather than being destroyed.
   * @param {object|null} previousConfig pass null to force the write
   */
  async persistTokenBundle(previousConfig) {
    const exported = this.traktClient.export_token();
    if (previousConfig) {
      const unchanged = exported.access_token === previousConfig.accessToken
        && exported.refresh_token === previousConfig.refreshToken
        && (previousConfig.expiresAt == null
          || Number(exported.expires) === previousConfig.expiresAt);
      if (unchanged) {
        return;
      }
    }
    try {
      await persistAppToken(exported);
      debug('persisted rotated app token');
    } catch {
      try {
        await persistAppToken(exported);
      } catch (e2) {
        debug(`app token persist failed twice (${e2.message}) — keeping in-memory rotation`);
      }
    }
  }

  /**
   * Refresh-once on 401, single-flighted: Trakt rotates refresh tokens
   * single-use, so concurrent 401s must share ONE refresh call — the loser
   * would otherwise refresh with the just-consumed token. Losers await the
   * winner and retry their call against the rotated bundle. Only a
   * definitive grant rejection clears the stored credential; transient
   * failures keep it (degraded mode, retried by later calls).
   */
  refreshAppToken() {
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.doRefreshAppToken().finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  async doRefreshAppToken() {
    try {
      await this.traktClient.refresh_token();
    } catch (e) {
      if (isDefinitiveGrantRejection(e)) {
        debug(`app token refresh rejected (${e.message}) — clearing stored token`);
        await clearAppToken();
        this.tokenConfigured = false;
        // Back to re-read mode: re-running the auth script heals the
        // live process without a restart.
        this.tokenLoaded = false;
        return false;
      }
      debug(`app token refresh failed transiently (${e.message}) — keeping stored token`);
      return false;
    }
    this.tokenConfigured = true;
    await this.persistTokenBundle(null);
    return true;
  }

  async callWithRefreshRetry(call) {
    await this.ensureToken();
    await this.bucket.take();
    try {
      return await call();
    } catch (e) {
      if (!isTraktUnauthorized(e)) {
        throw e;
      }
      debug('trakt 401 — refreshing the app token once');
      const refreshed = await this.refreshAppToken();
      if (!refreshed) {
        throw e;
      }
      await this.bucket.take();
      return call();
    }
  }

  cacheKeyFor(method, params) {
    return crypto.createHash('sha256')
      .update(`${method}\n${canonicalJson(params)}`)
      .digest('hex');
  }

  /**
   * Cache-first wrapper over TraktMetaCache. Concurrent misses on the same
   * key coalesce into one outbound fetch — this is what dedups a show that
   * sits on several tenants' lists while the sweep checks lists in
   * parallel. Cache problems never fail the lookup — they just fall
   * through to Trakt.
   * @param {string} method
   * @param {object} params canonical params for the cache key
   * @param {number} ttlMs
   * @param {Function} fetch
   */
  async cached(method, params, ttlMs, fetch) {
    const key = this.cacheKeyFor(method, params);
    try {
      const { TraktMetaCache } = metaDb().models;
      const row = await TraktMetaCache.findOne({ where: { cache_key: key } });
      if (row && Date.now() - new Date(row.fetched_at).getTime() < ttlMs) {
        debug(`meta cache hit ${method}`);
        return JSON.parse(row.payload);
      }
    } catch (e) {
      debug(`meta cache read failed ${method}: ${e.message}`);
    }

    const alreadyFetching = this.fetchInFlight.get(key);
    if (alreadyFetching) {
      debug(`coalescing concurrent ${method} fetch`);
      return alreadyFetching;
    }
    const pending = (async () => {
      const result = await fetch();
      try {
        const { TraktMetaCache } = metaDb().models;
        await TraktMetaCache.upsert({
          cache_key: key,
          payload: JSON.stringify(result ?? null),
          fetched_at: new Date(),
        });
        if (Math.random() < STALE_SWEEP_PROBABILITY) {
          await TraktMetaCache.destroy({
            where: { fetched_at: { [Op.lt]: new Date(Date.now() - STALE_CACHE_MS) } },
          });
        }
      } catch (e) {
        debug(`meta cache write failed ${method}: ${e.message}`);
      }
      return result;
    })();
    this.fetchInFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      this.fetchInFlight.delete(key);
    }
  }

  async searchText(query, type = 'movie,show', opts = {}) {
    const fields = opts.fields != null ? String(opts.fields).trim() : '';
    const params = {
      query: String(query),
      type,
      fields: fields || undefined,
      limit: opts.limit != null && opts.limit !== '' ? Number(opts.limit) : undefined,
      page: opts.page != null && opts.page !== '' ? Number(opts.page) : undefined,
      pagination: opts.pagination === true || undefined,
    };
    return this.cached(
      'searchText',
      params,
      this.ttlMs.searchText,
      () => this.callWithRefreshRetry(() => super.searchText(query, type, opts)),
    );
  }

  async searchByTraktId(mediaType, traktId) {
    const numeric = Number(traktId);
    return this.cached(
      'searchByTraktId',
      { mediaType, id: numeric },
      this.ttlMs.searchByTraktId,
      () => this.callWithRefreshRetry(() => super.searchByTraktId(mediaType, traktId)),
    );
  }

  async getSeasons(traktId) {
    return this.cached(
      'getSeasons',
      { traktId: String(traktId) },
      this.ttlMs.getSeasons,
      () => this.callWithRefreshRetry(() => super.getSeasons(traktId)),
    );
  }

  async getVideos(mediaType, id) {
    return this.cached(
      'getVideos',
      { mediaType, id: String(id) },
      this.ttlMs.getVideos,
      () => this.callWithRefreshRetry(() => super.getVideos(mediaType, id)),
    );
  }

  /**
   * Posters: disk cache only (img/trakt/, shared across users) — no meta
   * cache layer, matching the existing behavior.
   */
  async getImages(ids) {
    await this.ensureToken();
    await this.bucket.take();
    return super.getImages(ids);
  }
}

let singleton = null;

/**
 * Test/boot seam following the configureMetaDb / configureTenantManager
 * pattern: inject a (mock) client, or null to reset to env construction.
 * @param {object|null} client
 */
function configureTraktAppClient(client) {
  singleton = client;
  return client;
}

/** The process-wide app-level Trakt client (configures itself from env). */
function traktAppClient() {
  if (!singleton) {
    singleton = new TraktAppClient();
  }
  return singleton;
}

const unavailableMethods = ['searchText', 'searchByTraktId', 'getSeasons', 'getVideos', 'getImages'];

/**
 * Stand-in used when TRAKT_CLIENT_ID is unset: every use answers a clean
 * 503 instead of a TypeError-turned-500, so a misconfigured deploy fails
 * loudly but gracefully on the Trakt-dependent routes (search, add-item
 * hydration, episode checks, trailers).
 */
function unavailableTraktAppClient() {
  const unavailable = {};
  unavailableMethods.forEach((name) => {
    unavailable[name] = () => Promise.reject(
      new ErrorWithStatus('Trakt is not configured — set TRAKT_CLIENT_ID', 503),
    );
  });
  unavailable.traktAppUnavailable = true;
  return unavailable;
}

module.exports = {
  TraktAppClient,
  createTokenBucket,
  canonicalJson,
  isTraktUnauthorized,
  isDefinitiveGrantRejection,
  isTraktAppConfigured,
  readAppTokenConfig,
  persistAppToken,
  clearAppToken,
  configureTraktAppClient,
  traktAppClient,
  unavailableTraktAppClient,
  APP_TOKEN_KEYS,
  APP_REDIRECT_URI,
  DEFAULT_TTL_MS,
};
