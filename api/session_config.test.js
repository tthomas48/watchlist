// global test, expect, describe, it, beforeEach, afterEach
const {
  COOKIE_MAX_AGE_MS,
  isBehindProxy,
  buildSessionSettings,
  buildCorsOptions,
  proxyConfigWarnings,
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

  it('keeps the legacy hard pair for direct-exposure production', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'production', behindProxy: false,
    });
    // SameSite=None; Secure unconditionally — the HA-panel iframe case
    // when the app itself terminates TLS.
    expect(settings.cookie.secure).toBe(true);
    expect(settings.cookie.sameSite).toBe('none');
  });

  it('pairs SameSite=None with secure auto behind an explicit proxy', () => {
    const settings = buildSessionSettings({
      secret: 's', store: {}, env: 'development', behindProxy: true,
    });
    // 'auto' + trust proxy follows X-Forwarded-Proto: Secure behind the
    // TLS-terminating proxy (the documented shape), instead of forcing
    // Secure over a plain-http hop where browsers drop the cookie.
    expect(settings.cookie.secure).toBe('auto');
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

describe('proxyConfigWarnings', () => {
  const savedAppUrl = process.env.APP_URL;
  const savedOauthHost = process.env.OAUTH_HOST;

  afterEach(() => {
    if (savedAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = savedAppUrl;
    if (savedOauthHost === undefined) delete process.env.OAUTH_HOST;
    else process.env.OAUTH_HOST = savedOauthHost;
  });

  it('warns when TRUST_PROXY is set but APP_URL is plain http', () => {
    process.env.APP_URL = 'http://watchlist.example.com';
    const warnings = proxyConfigWarnings({ behindProxy: true, env: 'production' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('TRUST_PROXY');
  });

  it('is quiet for the documented hosted shape', () => {
    process.env.APP_URL = 'https://watchlist.example.com';
    expect(proxyConfigWarnings({ behindProxy: true, env: 'production' })).toHaveLength(0);
  });

  it('warns in proxy-less production that per-IP budgets need the knob', () => {
    delete process.env.APP_URL;
    delete process.env.OAUTH_HOST;
    const warnings = proxyConfigWarnings({ behindProxy: false, env: 'production' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('TRUST_PROXY');
  });

  it('warns when proxy-less production uses a plain http APP_URL (Secure cookie footgun)', () => {
    process.env.APP_URL = 'http://localhost:8000';
    const warnings = proxyConfigWarnings({ behindProxy: false, env: 'production' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Secure');
    expect(warnings[0]).toContain('NODE_ENV=development');
  });

  it('is quiet for plain local development', () => {
    delete process.env.APP_URL;
    delete process.env.OAUTH_HOST;
    expect(proxyConfigWarnings({ behindProxy: false, env: 'development' })).toHaveLength(0);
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
