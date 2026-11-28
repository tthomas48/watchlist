// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach, afterEach
const {
  TraktAppClient,
  createTokenBucket,
  canonicalJson,
  isTraktUnauthorized,
  isDefinitiveGrantRejection,
  unavailableTraktAppClient,
  isTraktAppConfigured,
  readAppTokenConfig,
  persistAppToken,
  clearAppToken,
  configureTraktAppClient,
  APP_TOKEN_KEYS,
} = require('./trakt_app_client');
const { setupMetaDb } = require('../tests/db_fixtures');

jest.setTimeout(30000);

const RAW_BUNDLE = {
  access_token: 'old-access',
  refresh_token: 'old-refresh',
  expires: 4102444800000, // 2100-01-01
};

const ROTATED_BUNDLE = {
  access_token: 'new-access',
  refresh_token: 'new-refresh',
  expires: 4102444800001,
};

function unauthorizedError() {
  const err = new Error('Unauthorized');
  err.response = { statusCode: 401 };
  return err;
}

/** Stub the raw trakt.tv lib under a TraktAppClient. */
function stubRawLib(client, overrides = {}) {
  const raw = {
    import_token: jest.fn().mockResolvedValue(RAW_BUNDLE),
    refresh_token: jest.fn().mockResolvedValue(ROTATED_BUNDLE),
    export_token: jest.fn().mockReturnValue(RAW_BUNDLE),
    search: {
      text: jest.fn().mockResolvedValue([{ type: 'movie', movie: { title: 'Hit' } }]),
      id: jest.fn().mockResolvedValue([]),
    },
    seasons: {
      summary: jest.fn().mockResolvedValue([{ season: 1, episodes: [{ season: 1, number: 1 }] }]),
    },
    images: { get: jest.fn().mockResolvedValue({ poster: 'https://img/x.jpg' }) },
    _call: jest.fn().mockResolvedValue([{ type: 'trailer', url: 'https://youtu.be/x' }]),
    ...overrides,
  };
  client.traktClient = raw;
  return raw;
}

function buildClient(opts = {}) {
  const client = new TraktAppClient({
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    // Tests must never queue behind the default budget.
    bucketOpts: { capacity: 1000, tokensPerSecond: 1000, tickMs: 10 },
    ...opts,
  });
  stubRawLib(client, opts.rawOverrides);
  return client;
}

describe('canonicalJson', () => {
  it('sorts object keys so param order cannot split cache entries', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson({ a: 1, b: 2 })).not.toBe(canonicalJson({ b: 2, a: 3 }));
    expect(canonicalJson([1, { x: 1, y: 2 }])).toBe(canonicalJson([1, { y: 2, x: 1 }]));
    expect(canonicalJson(undefined)).toBe('null');
    expect(canonicalJson(null)).toBe('null');
  });
});

describe('isTraktUnauthorized', () => {
  it('recognizes got HTTPError 401s only', () => {
    expect(isTraktUnauthorized(unauthorizedError())).toBe(true);
    const other = new Error('nope');
    other.response = { statusCode: 500 };
    expect(isTraktUnauthorized(other)).toBe(false);
    expect(isTraktUnauthorized(new Error('nope'))).toBe(false);
    expect(isTraktUnauthorized(null)).toBe(false);
  });
});

describe('isDefinitiveGrantRejection', () => {
  it('treats token-endpoint 400s and www-authenticate errors as definitive', () => {
    const invalidGrant = new Error('{"error":"invalid_grant"}');
    invalidGrant.response = { statusCode: 400 };
    expect(isDefinitiveGrantRejection(invalidGrant)).toBe(true);
    // The lib rethrows token-endpoint 401s as a plain Error built from the
    // www-authenticate header.
    expect(isDefinitiveGrantRejection(new Error('Bearer error="invalid_client"'))).toBe(true);
  });

  it('treats outages and plain network faults as transient', () => {
    const throttled = new Error('Too Many Requests');
    throttled.response = { statusCode: 429 };
    expect(isDefinitiveGrantRejection(throttled)).toBe(false);
    const down = new Error('Service Unavailable');
    down.response = { statusCode: 503 };
    expect(isDefinitiveGrantRejection(down)).toBe(false);
    expect(isDefinitiveGrantRejection(new Error('getaddrinfo ENOTFOUND api.trakt.tv'))).toBe(false);
    expect(isDefinitiveGrantRejection(null)).toBe(false);
  });
});

describe('unavailableTraktAppClient', () => {
  it('answers clean 503s on every read method', async () => {
    const unavailable = unavailableTraktAppClient();
    const methods = ['searchText', 'searchByTraktId', 'getSeasons', 'getVideos', 'getImages'];
    for (let i = 0; i < methods.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(unavailable[methods[i]]('x')).rejects.toMatchObject({
        status: 503,
        message: expect.stringContaining('TRAKT_CLIENT_ID'),
      });
    }
  });
});

describe('createTokenBucket', () => {
  it('releases queued waiters in FIFO order once tokens refill', async () => {
    const bucket = createTokenBucket({ capacity: 2, tokensPerSecond: 100, tickMs: 5 });
    await bucket.take();
    await bucket.take();

    const order = [];
    const waits = [
      bucket.take().then(() => order.push(1)),
      bucket.take().then(() => order.push(2)),
    ];
    // No bursting past capacity: with the bucket drained, neither waiter
    // can resolve before the refill timer accrues a full token (needs
    // ~10ms at 100 tokens/s; a zero-delay yield is safely before that).
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(order).toEqual([]);
    await Promise.all(waits);
    expect(order).toEqual([1, 2]);
  });
});

describe('TraktAppClient', () => {
  let fixture;

  beforeAll(async () => {
    fixture = await setupMetaDb();
  });

  afterAll(async () => {
    await fixture.cleanup();
  });

  beforeEach(async () => {
    await fixture.meta.models.AppConfig.destroy({ where: {} });
    await fixture.meta.models.TraktMetaCache.destroy({ where: {} });
  });

  afterEach(() => {
    configureTraktAppClient(null);
  });

  describe('meta cache', () => {
    it('serves repeat searchText calls from the cache (1h TTL)', async () => {
      const client = buildClient();
      const first = await client.searchText('batman');
      const second = await client.searchText('batman');

      expect(first).toEqual(second);
      expect(client.traktClient.search.text).toHaveBeenCalledTimes(1);
      expect(await fixture.meta.models.TraktMetaCache.count()).toBe(1);
    });

    it('separates cache entries by canonical params', async () => {
      const client = buildClient();
      await client.searchText('batman', 'movie');
      await client.searchText('batman', 'movie,show');
      await client.searchText('superman', 'movie');

      expect(client.traktClient.search.text).toHaveBeenCalledTimes(3);
    });

    it('refetches after the TTL expires', async () => {
      const client = buildClient({ ttlMs: { searchText: 0 } });
      await client.searchText('batman');
      await client.searchText('batman');

      expect(client.traktClient.search.text).toHaveBeenCalledTimes(2);
    });

    it('dedups getSeasons across call sites for 24h', async () => {
      const client = buildClient();
      await client.getSeasons(77);
      await client.getSeasons('77');
      await client.getSeasons(78);

      expect(client.traktClient.seasons.summary).toHaveBeenCalledTimes(2);
      expect(client.traktClient.seasons.summary).toHaveBeenNthCalledWith(1, { id: 77, extended: 'episodes' });
      expect(client.traktClient.seasons.summary).toHaveBeenNthCalledWith(2, { id: 78, extended: 'episodes' });
    });

    it('caches searchByTraktId and getVideos', async () => {
      const client = buildClient();
      await client.searchByTraktId('movie', 42);
      await client.searchByTraktId('movie', 42);
      await client.getVideos('show', 'slug');
      await client.getVideos('show', 'slug');

      expect(client.traktClient.search.id).toHaveBeenCalledTimes(1);
      // eslint-disable-next-line no-underscore-dangle
      expect(client.traktClient._call).toHaveBeenCalledTimes(1);
    });

    it('getImages skips the meta cache (disk cache only)', async () => {
      const client = buildClient();
      await client.getImages({ trakt: 1, type: 'movie' });

      expect(client.traktClient.images.get).toHaveBeenCalledTimes(1);
      expect(await fixture.meta.models.TraktMetaCache.count()).toBe(0);
    });
  });

  describe('token handling', () => {
    it('ensureToken imports the stored token and skips re-persisting it', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();

      await expect(client.ensureToken()).resolves.toBe(true);
      expect(client.traktClient.import_token).toHaveBeenCalledWith({
        access_token: 'old-access',
        refresh_token: 'old-refresh',
        expires: RAW_BUNDLE.expires,
      });
      // Unchanged bundle → no redundant AppConfig writes (rows are exactly
      // the three persisted keys).
      const config = await readAppTokenConfig();
      expect(config).toEqual({
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: RAW_BUNDLE.expires,
      });
    });

    it('ensureToken is memoized across concurrent callers', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();

      await Promise.all([client.ensureToken(), client.ensureToken()]);
      expect(client.traktClient.import_token).toHaveBeenCalledTimes(1);
    });

    it('proceeds unauthenticated when no token is stored', async () => {
      const client = buildClient();

      await expect(client.ensureToken()).resolves.toBe(false);
      expect(client.traktClient.import_token).not.toHaveBeenCalled();
      await expect(isTraktAppConfigured()).resolves.toBe(false);

      const results = await client.searchText('batman');
      expect(results).toEqual([{ type: 'movie', movie: { title: 'Hit' } }]);
      expect(client.traktClient.search.text).toHaveBeenCalledTimes(1);
    });

    it('refreshes once on 401, persists the rotation, and retries', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      client.traktClient.search.text
        .mockImplementationOnce(() => Promise.reject(unauthorizedError()))
        .mockResolvedValue([{ type: 'movie', movie: { title: 'Retry Hit' } }]);
      // The lib rotates _authentication on refresh; export_token shows it.
      client.traktClient.export_token
        .mockReturnValueOnce(RAW_BUNDLE) // after import_token (unchanged)
        .mockReturnValue(ROTATED_BUNDLE); // after refresh_token

      const results = await client.searchText('batman');

      expect(results).toEqual([{ type: 'movie', movie: { title: 'Retry Hit' } }]);
      expect(client.traktClient.refresh_token).toHaveBeenCalledTimes(1);
      expect(client.traktClient.search.text).toHaveBeenCalledTimes(2);
      const config = await readAppTokenConfig();
      expect(config).toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresAt: ROTATED_BUNDLE.expires,
      });
      await expect(isTraktAppConfigured()).resolves.toBe(true);
    });

    it('clears the stored token when the refresh fails, then rethrows the 401', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      client.traktClient.seasons.summary.mockRejectedValue(unauthorizedError());
      client.traktClient.refresh_token.mockRejectedValue(new Error('invalid_grant'));

      await expect(client.getSeasons(77)).rejects.toThrow('Unauthorized');
      expect(client.traktClient.seasons.summary).toHaveBeenCalledTimes(1);
      // Degraded mode: the flag flips false and the token rows are gone.
      await expect(isTraktAppConfigured()).resolves.toBe(false);
      expect(await readAppTokenConfig()).toEqual({
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
      });
    });

    it('a non-401 failure never touches the token', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      const boom = new Error('gateway dead');
      boom.response = { statusCode: 502 };
      client.traktClient.seasons.summary.mockRejectedValue(boom);

      await expect(client.getSeasons(77)).rejects.toThrow('gateway dead');
      expect(client.traktClient.refresh_token).not.toHaveBeenCalled();
      await expect(isTraktAppConfigured()).resolves.toBe(true);
    });

    it('a transient refresh failure keeps the stored credential', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      client.traktClient.seasons.summary.mockRejectedValue(unauthorizedError());
      // A 429/5xx from the token endpoint is an outage, not a revoked app:
      // the stored rows must survive it.
      const throttled = new Error('Too Many Requests');
      throttled.response = { statusCode: 429 };
      client.traktClient.refresh_token.mockRejectedValue(throttled);

      await expect(client.getSeasons(77)).rejects.toThrow('Unauthorized');
      await expect(isTraktAppConfigured()).resolves.toBe(true);
      expect(await readAppTokenConfig()).toEqual({
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: RAW_BUNDLE.expires,
      });
    });

    it('a definitive import rejection clears and re-running the auth script heals the live process', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      const rejected = new Error('invalid_grant');
      rejected.response = { statusCode: 400 };
      client.traktClient.import_token.mockRejectedValue(rejected);

      await expect(client.ensureToken()).resolves.toBe(false);
      await expect(isTraktAppConfigured()).resolves.toBe(false);

      // Re-auth while the process runs: re-read mode picks the new rows up
      // without a restart.
      client.traktClient.import_token.mockReset().mockResolvedValue(null);
      client.traktClient.export_token.mockReset().mockReturnValue(RAW_BUNDLE);
      await persistAppToken({
        access_token: 'fresh-access',
        refresh_token: 'fresh-refresh',
        expires: 4102444800000,
      });

      await expect(client.ensureToken()).resolves.toBe(true);
      expect(client.traktClient.import_token).toHaveBeenCalledWith({
        access_token: 'fresh-access',
        refresh_token: 'fresh-refresh',
        expires: 4102444800000,
      });
    });

    it('a transient import failure keeps the rows and retries on a later call', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      const down = new Error('ECONNRESET');
      client.traktClient.import_token
        .mockRejectedValueOnce(down)
        .mockResolvedValue(null);

      await expect(client.ensureToken()).resolves.toBe(false);
      await expect(isTraktAppConfigured()).resolves.toBe(true);

      await expect(client.ensureToken()).resolves.toBe(true);
      expect(client.traktClient.import_token).toHaveBeenCalledTimes(2);
    });

    it('concurrent 401s share one refresh (single-use refresh tokens)', async () => {
      await persistAppToken(RAW_BUNDLE);
      const client = buildClient();
      client.traktClient.seasons.summary.mockRejectedValue(unauthorizedError());
      client.traktClient.export_token
        .mockReturnValueOnce(RAW_BUNDLE) // after import_token (unchanged)
        .mockReturnValue(ROTATED_BUNDLE); // after the shared refresh
      client.traktClient.refresh_token.mockResolvedValue(ROTATED_BUNDLE);

      // Two concurrent calls race into 401s together.
      await Promise.allSettled([
        client.getSeasons(77),
        client.getSeasons(78),
      ]);

      // One shared refresh for both — the loser must never re-refresh with
      // the just-consumed token.
      expect(client.traktClient.refresh_token).toHaveBeenCalledTimes(1);
      const config = await readAppTokenConfig();
      expect(config).toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresAt: ROTATED_BUNDLE.expires,
      });
    });
  });

  describe('outbound budget', () => {
    it('outbound calls block on the bucket and proceed when it releases', async () => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const bucket = { take: jest.fn(() => gate) };
      const client = buildClient({ bucket });

      const pending = client.searchText('batman');
      // The chain does two meta reads before reaching the bucket — poll
      // briefly instead of guessing tick counts.
      const deadline = Date.now() + 2000;
      while (bucket.take.mock.calls.length < 1 && Date.now() < deadline) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => { setTimeout(resolve, 5); });
      }

      expect(bucket.take).toHaveBeenCalledTimes(1);
      expect(client.traktClient.search.text).not.toHaveBeenCalled();

      release();
      await expect(pending).resolves.toBeTruthy();
      expect(client.traktClient.search.text).toHaveBeenCalledTimes(1);
    });

    it('concurrent misses on one cache key coalesce into a single fetch', async () => {
      const client = buildClient();
      // Two callers race the same getSeasons key (the sweep's cross-tenant
      // shape) — only one outbound call may result.
      const [first, second] = await Promise.all([
        client.getSeasons(77),
        client.getSeasons(77),
      ]);

      expect(first).toEqual(second);
      expect(client.traktClient.seasons.summary).toHaveBeenCalledTimes(1);
    });
  });

  describe('AppConfig token helpers', () => {
    it('persistAppToken upserts and clearAppToken removes exactly the app keys', async () => {
      await persistAppToken(RAW_BUNDLE);
      const { models } = fixture.meta;
      expect(await models.AppConfig.count()).toBe(3);

      await models.AppConfig.create({ key: 'unrelated.setting', value: 'x' });
      await clearAppToken();

      const remaining = await models.AppConfig.findAll();
      expect(remaining.map((row) => row.key)).toEqual(['unrelated.setting']);
      expect(Object.values(APP_TOKEN_KEYS)).toEqual([
        'trakt_app.access_token',
        'trakt_app.refresh_token',
        'trakt_app.expires_at',
      ]);
    });
  });
});
