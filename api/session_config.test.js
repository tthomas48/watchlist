// global test, expect, describe, it, beforeEach, afterEach
const {
  COOKIE_MAX_AGE_MS,
  isBehindProxy,
  buildSessionSettings,
  buildCorsOptions,
} = require('./session_config');

describe('isBehindProxy', () => {
  const saved = process.env.TRUST_PROXY;

  afterEach(() => {
    if (saved === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = saved;
  });

  it.each(['1', 'true', 'YES', 'on', ' true '])('is true for %s', (value) => {
    process.env.TRUST_PROXY = value;
    expect(isBehindProxy()).toBe(true);
  });

  it.each(['', '0', 'false', 'nope', undefined])('is false for %s', (value) => {
    if (value === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = value;
    expect(isBehindProxy()).toBe(false);
  });
});

describe('buildSessionSettings', () => {
  it('puts the one-week maxAge inside cookie, not top level', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'test', behindProxy: false,
    });
    // The phase-1 bug this fixes: maxAge at the top level is silently
    // ignored by express-session.
    expect(settings.maxAge).toBeUndefined();
    expect(settings.cookie.maxAge).toBe(COOKIE_MAX_AGE_MS);
    expect(settings.rolling).toBe(true);
    expect(settings.cookie.secure).toBe('auto');
  });

  it('hardens cookies in production', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'production', behindProxy: false,
    });
    expect(settings.cookie.secure).toBe(true);
    expect(settings.cookie.sameSite).toBe('none');
  });

  it('hardens cookies behind an explicit proxy regardless of env', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'development', behindProxy: true,
    });
    expect(settings.cookie.secure).toBe(true);
    expect(settings.cookie.sameSite).toBe('none');
  });

  it('leaves cookies lax-friendly for plain local serving', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'development', behindProxy: false,
    });
    expect(settings.cookie.sameSite).toBeUndefined();
    expect(settings.cookie.secure).toBe('auto');
  });
});

describe('buildCorsOptions', () => {
  it('locks to the APP_URL origin', () => {
    expect(buildCorsOptions('https://watchlist.example.com')).toEqual({
      origin: 'https://watchlist.example.com',
      credentials: true,
    });
  });

  it('accepts the legacy OAUTH_HOST alias from env', () => {
    const savedApp = process.env.APP_URL;
    const savedOauth = process.env.OAUTH_HOST;
    delete process.env.APP_URL;
    process.env.OAUTH_HOST = 'http://localhost:8000/';
    expect(buildCorsOptions()).toEqual({ origin: 'http://localhost:8000', credentials: true });
    if (savedApp === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = savedApp;
    if (savedOauth === undefined) delete process.env.OAUTH_HOST;
    else process.env.OAUTH_HOST = savedOauth;
  });

  it('falls back to same-origin only when unset or unparsable', () => {
    expect(buildCorsOptions('')).toEqual({ origin: false, credentials: true });
    expect(buildCorsOptions('not a url')).toEqual({ origin: false, credentials: true });
    expect(buildCorsOptions(undefined)).toEqual({ origin: false, credentials: true });
  });
});
