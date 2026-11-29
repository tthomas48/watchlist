// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach, afterEach
jest.mock('./mailer', () => ({
  ...jest.requireActual('./mailer'),
  sendLoginLinkEmail: jest.fn().mockResolvedValue({ delivered: false }),
  sendLoginNotificationEmail: jest.fn().mockResolvedValue({ delivered: true }),
  sendEmailChangeNoticeEmail: jest.fn().mockResolvedValue({ delivered: true }),
}));
// The migrate route fetches Trakt list names; keep it entirely offline.
// (Phase 3: the raw trakt.tv lib, used transiently with the legacy token.)
jest.mock('trakt.tv', () => jest.fn().mockImplementation(() => ({
  import_token: jest.fn().mockResolvedValue({}),
  users: {
    lists: {
      get: jest.fn().mockResolvedValue([]),
      collaborations: jest.fn().mockResolvedValue([]),
    },
  },
})));

const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');
const mailer = require('./mailer');
const AuthProvider = require('./auth_provider');
const { sha256Hex, generateApiToken } = require('./account_tokens');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { createLegacyDb } = require('../../tests/legacy_fixture');
// Meta migrations run per file; allow generous time under load.
jest.setTimeout(60000);

const { configureTenantManager } = require('../tenants/manager');

const {
  normalizeEmail, issueLink, sweepExpiredEmailTokens,
  LOGIN_LINK_TTL_MS, EMAIL_CHANGE_TTL_MS,
} = AuthProvider;
const { POLICIES } = require('../rate_limit');

let fixture;
let models;
let tenants;
let provider;
let routes;
let ipCounter = 0;
let savedDataDir;
let savedSqliteStorage;
let savedAutomationKey;

function legacyPath() {
  return path.join(fixture.dataDir, 'watchlist.sqlite');
}

function makeReq(overrides = {}) {
  ipCounter += 1;
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    ip: `10.0.0.${ipCounter}`,
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
    },
    ...overrides,
  };
}

function accountReq(account, overrides = {}) {
  return makeReq({
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
      accountId: account.id,
    },
    ...overrides,
  });
}

function makeRes() {
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const res = {
    headers: {},
    statusCode: 200,
    finished,
    status(code) { res.statusCode = code; return res; },
    json(body) { res.body = body; finish(); return res; },
    send(body) { res.body = body; finish(); return res; },
    redirect(url) { res.redirectedTo = url; finish(); return res; },
    set(name, value) { res.headers[name] = value; return res; },
  };
  return res;
}

function makeRouter() {
  const routesByMethod = { get: {}, post: {}, delete: {} };
  const router = {
    get: jest.fn((routePath, ...handlers) => { routesByMethod.get[routePath] = handlers; }),
    post: jest.fn((routePath, ...handlers) => { routesByMethod.post[routePath] = handlers; }),
    delete: jest.fn((routePath, ...handlers) => { routesByMethod.delete[routePath] = handlers; }),
  };
  return { router, routesByMethod };
}

/** Run the express middleware chain until it sends a response or exhausts. */
async function callRoute(chain, req, res) {
  let index = 0;
  const pipeline = new Promise((resolve, reject) => {
    let next;
    const run = () => {
      const handler = chain[index];
      try {
        Promise.resolve(handler(req, res, next)).catch(reject);
      } catch (err) {
        reject(err);
      }
    };
    next = (err) => {
      if (err) {
        reject(err);
        return;
      }
      index += 1;
      if (index >= chain.length) {
        resolve();
        return;
      }
      run();
    };
    run();
  });
  await Promise.race([pipeline, res.finished]);
}

function tokenFromMail() {
  const { calls } = mailer.sendLoginLinkEmail.mock;
  const url = calls[calls.length - 1][1];
  return new URL(url).searchParams.get('token');
}

beforeAll(async () => {
  savedDataDir = process.env.DATA_DIR;
  savedSqliteStorage = process.env.SQLITE_STORAGE;
  savedAutomationKey = process.env.AUTOMATION_API_KEY;
  fixture = await setupMetaDb();
  // defaultLegacyDbPath() and the route's dataDir must both point here.
  process.env.DATA_DIR = fixture.dataDir;
  delete process.env.SQLITE_STORAGE;
  delete process.env.AUTOMATION_API_KEY;
  ({ models } = fixture.meta);
  tenants = configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  provider = new AuthProvider();
  provider.configure();
  const captured = makeRouter();
  routes = captured.routesByMethod;
  provider.addRoutes(captured.router);
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  if (savedSqliteStorage === undefined) delete process.env.SQLITE_STORAGE;
  else process.env.SQLITE_STORAGE = savedSqliteStorage;
  if (savedAutomationKey === undefined) delete process.env.AUTOMATION_API_KEY;
  else process.env.AUTOMATION_API_KEY = savedAutomationKey;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  [legacyPath(), `${legacyPath()}.bak`].forEach((file) => {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  });
});

beforeEach(async () => {
  mailer.sendLoginLinkEmail.mockClear();
  mailer.sendLoginNotificationEmail.mockClear();
  mailer.sendEmailChangeNoticeEmail.mockClear();
  await models.ApiToken.destroy({ where: {} });
  await models.EmailToken.destroy({ where: {} });
  await models.Account.destroy({ where: {} });
});

describe('configure / addRoutes', () => {
  it('binds requireLogin and registers no Trakt login routes', async () => {
    const fresh = new AuthProvider();
    fresh.configure();
    expect(typeof fresh.requireLogin).toBe('function');

    const captured = makeRouter();
    fresh.addRoutes(captured.router);
    expect(captured.router.get).toHaveBeenCalledWith('/auth/status', expect.any(Function));
    const getPaths = captured.router.get.mock.calls.map((call) => call[0]);
    // Phase 3: the Trakt OAuth login is gone entirely.
    expect(getPaths).not.toContain('/login');
    expect(getPaths).not.toContain('/auth/trakt');
    expect(getPaths).not.toContain('/auth/trakt/callback');
    const postPaths = captured.router.post.mock.calls.map((call) => call[0]);
    // The transitional TV token-to-session exchange survives (phase 6
    // supersedes it).
    expect(postPaths).toContain('/auth/device');
    expect(postPaths).toContain('/auth/setup');
    const deletePaths = captured.router.delete.mock.calls.map((call) => call[0]);
    expect(deletePaths).toContain('/tokens/:id');

    // A detached method still works because configure() bound `this`.
    const detached = fresh.requireLogin;
    const res = makeRes();
    await detached(makeReq({ session: undefined }), res, jest.fn());
    expect(res.statusCode).toBe(401);
  });
});

describe('normalizeEmail', () => {
  it('trims and lowercases valid addresses', () => {
    expect(normalizeEmail('  Alice@Example.COM  ')).toBe('alice@example.com');
    expect(normalizeEmail('USER+tag@Sub.Domain.Example')).toBe('user+tag@sub.domain.example');
  });

  it('returns null for garbage', () => {
    ['', '  ', 'not-an-email', 'a@b', '@example.com', 'a b@example.com', null, undefined]
      .forEach((value) => expect(normalizeEmail(value)).toBeNull());
  });
});

describe('issueLink', () => {
  it('hashes a single-use login token and sends a link with a 15 minute TTL', async () => {
    const account = await models.Account.create({ email: 'login@example.com' });
    const before = Date.now();
    const url = await issueLink(account, 'login');

    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
    expect(mailer.sendLoginLinkEmail.mock.calls[0][0].id).toBe(account.id);
    expect(url).toMatch(new RegExp(`^${mailer.appUrl()}/api/auth/link\\?token=[0-9a-f]{64}$`));

    const raw = tokenFromMail();
    const row = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(row.token_hash).toBe(sha256Hex(raw));
    expect(row.token_hash).not.toBe(raw);
    expect(row.type).toBe('login');
    expect(row.payload).toBeNull();
    const ttl = new Date(row.expires_at).getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(LOGIN_LINK_TTL_MS - 2000);
    expect(ttl).toBeLessThanOrEqual(LOGIN_LINK_TTL_MS + 2000);
  });

  it('stores the new address as payload for email_change with a 1 hour TTL', async () => {
    const account = await models.Account.create({ email: 'change@example.com' });
    const before = Date.now();
    await issueLink(account, 'email_change', 'new@example.com');

    const row = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(row.type).toBe('email_change');
    expect(row.payload).toBe('new@example.com');
    const ttl = new Date(row.expires_at).getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(EMAIL_CHANGE_TTL_MS - 2000);
    expect(ttl).toBeLessThanOrEqual(EMAIL_CHANGE_TTL_MS + 2000);
  });
});

describe('resolveAccount', () => {
  it('finds the account by session accountId', async () => {
    const account = await models.Account.create({ email: 'session@example.com' });
    const found = await provider.resolveAccount(makeReq({
      session: { regenerate(cb) { cb(); }, accountId: account.id },
    }));
    expect(found).not.toBeNull();
    expect(found.id).toBe(account.id);
  });

  it('resolves a wl_ bearer token through the meta DB', async () => {
    const account = await models.Account.create({ email: 'bearer@example.com' });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });
    const req = makeReq({ session: undefined, headers: { authorization: `Bearer ${rawToken}` } });
    const found = await provider.resolveAccount(req);
    expect(found.id).toBe(account.id);

    // last_used_at is stamped fire-and-forget; wait one tick for the write.
    await new Promise((resolve) => { setImmediate(resolve); });
    const row = await models.ApiToken.findOne({ where: { token_hash: sha256Hex(rawToken) } });
    expect(row.last_used_at).not.toBeNull();
  });

  it('returns null without a session or bearer token', async () => {
    expect(await provider.resolveAccount(makeReq({ session: undefined }))).toBeNull();
  });

  it('returns a disabled session account (status decided by requireLogin)', async () => {
    const account = await models.Account.create({
      email: 'disabled-session@example.com', status: 'disabled',
    });
    const req = makeReq({
      session: { regenerate(cb) { cb(); }, accountId: account.id },
    });
    const resolved = await provider.resolveAccount(req);
    expect(resolved?.id).toBe(account.id);
    expect(resolved?.status).toBe('disabled');
  });
});

describe('requireLogin', () => {
  it('responds 401 without a session or bearer token', async () => {
    const req = makeReq({ session: undefined });
    const res = makeRes();
    const next = jest.fn();
    await provider.requireLogin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toBe('Unauthorized');
    expect(next).not.toHaveBeenCalled();
  });

  it('sets account, tenant, models and sequelize for a valid session', async () => {
    const account = await models.Account.create({ email: 'valid-session@example.com' });
    const req = accountReq(account);
    const res = makeRes();
    const next = jest.fn();

    await provider.requireLogin(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.account.id).toBe(account.id);
    expect(req.tenant).toBeDefined();
    expect(req.models).toBe(req.tenant.models);
    expect(req.sequelize).toBe(req.tenant.sequelize);
    expect(fs.existsSync(tenants.tenantPath(account.id))).toBe(true);
  });

  it('accepts a valid wl_ bearer token', async () => {
    const account = await models.Account.create({ email: 'valid-bearer@example.com' });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });
    const req = makeReq({
      session: undefined,
      headers: { authorization: `Bearer ${rawToken}` },
    });
    const res = makeRes();
    const next = jest.fn();

    await provider.requireLogin(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.account.id).toBe(account.id);
    expect(req.models).toBe(req.tenant.models);
  });

  it('rejects an unknown bearer token with 401', async () => {
    const req = makeReq({
      session: undefined,
      headers: { authorization: `Bearer ${generateApiToken()}` },
    });
    const res = makeRes();
    await provider.requireLogin(req, res, jest.fn());
    expect(res.statusCode).toBe(401);
  });

  it('sends 403 for a disabled account presenting a bearer token', async () => {
    const account = await models.Account.create({
      email: 'disabled-bearer@example.com', status: 'disabled',
    });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });
    const req = makeReq({
      session: undefined,
      headers: { authorization: `Bearer ${rawToken}` },
    });
    const res = makeRes();
    const next = jest.fn();
    await provider.requireLogin(req, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('sends 403 for a disabled account found in the session', async () => {
    const account = await models.Account.create({
      email: 'disabled-require@example.com', status: 'disabled',
    });
    const res = makeRes();
    const next = jest.fn();
    await provider.requireLogin(accountReq(account), res, next);
    expect(res.statusCode).toBe(403);
    expect(res.body).toBe('Forbidden');
    expect(next).not.toHaveBeenCalled();
  });

  it('sends 403 when resolveAccount yields a disabled account', async () => {
    const account = await models.Account.create({
      email: 'stub-disabled@example.com', status: 'disabled',
    });
    jest.spyOn(provider, 'resolveAccount').mockResolvedValueOnce(account);
    const res = makeRes();
    const next = jest.fn();
    await provider.requireLogin(makeReq(), res, next);
    expect(res.statusCode).toBe(403);
    expect(res.body).toBe('Forbidden');
    expect(next).not.toHaveBeenCalled();
  });
});

describe('GET /auth/status', () => {
  it('reports setupRequired true then false', async () => {
    let res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ setupRequired: true, legacyInstall: false });

    await models.Account.create({ email: 'status@example.com' });
    res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: false, legacyInstall: false });
  });

  it('reports legacyInstall when a legacy DB sits at the default path', async () => {
    const legacy = await createLegacyDb(legacyPath());
    await legacy.close();
    const res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: true, legacyInstall: true });
  });

  it('ignores a stray non-legacy file at the default path', async () => {
    // Phase 5: the pre-fix `start` script's sequelize-cli step left
    // exactly this on every fresh install — a watchlist.sqlite with the
    // modern schema (no Users table). A file merely existing must not
    // flip the first-run wizard into conversion mode; corrupt/garbage
    // files and copies that aren't legacy DBs must not either.
    const modern = new Sequelize({ dialect: 'sqlite', storage: legacyPath(), logging: false });
    await modern.query('CREATE TABLE Lists (id INTEGER PRIMARY KEY)');
    await modern.close();
    let res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: true, legacyInstall: false });

    fs.writeFileSync(legacyPath(), 'definitely not a sqlite database');
    res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: true, legacyInstall: false });

    fs.writeFileSync(legacyPath(), '');
    res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: true, legacyInstall: false });
  });

  it('never reports legacyInstall after an account exists', async () => {
    await models.Account.create({ email: 'status-owner@example.com' });
    fs.writeFileSync(legacyPath(), '');
    const res = makeRes();
    await callRoute(routes.get['/auth/status'], makeReq(), res);
    expect(res.body).toEqual({ setupRequired: false, legacyInstall: false });
  });
});

describe('POST /auth/migrate', () => {
  it('converts a legacy install through the route', async () => {
    const legacy = await createLegacyDb(legacyPath());
    await legacy.close();

    const res = makeRes();
    await callRoute(routes.post['/auth/migrate'], makeReq({
      body: { email: '  Owner@Example.COM ' },
    }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ email: 'owner@example.com' });

    const account = await models.Account.findOne({ where: { email: 'owner@example.com' } });
    expect(account.role).toBe('admin');
    // Phase 3: a user has no Trakt identity in the system — the legacy
    // token stayed in the legacy DB.
    expect(account.trakt_id).toBeUndefined();
    expect(account.trakt_access_token).toBeUndefined();
    const token = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(token.type).toBe('login');
    expect(token.token_hash).toBe(sha256Hex(tokenFromMail()));
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
    expect(await models.VoteCodeIndex.count({ where: { code: 'LEGACY01' } })).toBe(1);

    const tenant = await tenants.forAccount(account.id);
    expect(await tenant.models.List.count()).toBe(2);
    expect(await tenant.models.Watchable.count()).toBe(3);
    expect(await tenant.models.Episode.count()).toBe(2);
  });

  it('is locked out once an account exists', async () => {
    await models.Account.create({ email: 'already@example.com' });
    const legacy = await createLegacyDb(legacyPath());
    await legacy.close();

    const res = makeRes();
    await callRoute(routes.post['/auth/migrate'], makeReq({
      body: { email: 'owner@example.com' },
    }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ message: 'setup already completed' });
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('rejects an invalid email with 400', async () => {
    fs.writeFileSync(legacyPath(), '');
    const res = makeRes();
    await callRoute(routes.post['/auth/migrate'], makeReq({
      body: { email: 'nope' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'a valid email is required' });
  });

  it('rejects a missing legacy database with 400', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/migrate'], makeReq({
      body: { email: 'owner@example.com' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'no legacy install found' });
  });
});

describe('POST /auth/setup', () => {
  it('creates an admin account and emails the first login link', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/setup'], makeReq({
      body: { email: '  Admin@Example.COM ', displayName: '  Admin  ' },
    }), res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ email: 'admin@example.com' });
    const account = await models.Account.findOne({ where: { email: 'admin@example.com' } });
    expect(account.role).toBe('admin');
    expect(account.display_name).toBe('Admin');
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
    const row = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(row.type).toBe('login');
    expect(row.token_hash).toBe(sha256Hex(tokenFromMail()));
  });

  it('rejects a second setup with 403', async () => {
    await models.Account.create({ email: 'already@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/setup'], makeReq({
      body: { email: 'next@example.com' },
    }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ message: 'setup already completed' });
    expect(await models.Account.count()).toBe(1);
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('rejects an invalid email with 400', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/setup'], makeReq({
      body: { email: 'nope' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'a valid email is required' });
    expect(await models.Account.count()).toBe(0);
  });
});

describe('POST /auth/register', () => {
  it('creates a user account and emails a login link', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/register'], makeReq({
      body: { email: 'New.User@Example.com', displayName: 'New User' },
    }), res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ email: 'new.user@example.com' });
    const account = await models.Account.findOne({ where: { email: 'new.user@example.com' } });
    expect(account.role).toBe('user');
    expect(await models.EmailToken.count({ where: { account_id: account.id } })).toBe(1);
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
  });

  it('returns the identical response for a duplicate without another account', async () => {
    await models.Account.create({ email: 'dupe@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/register'], makeReq({
      body: { email: 'DUPE@example.com' },
    }), res);

    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ email: 'dupe@example.com' });
    expect(await models.Account.count()).toBe(1);
    expect(await models.EmailToken.count()).toBe(0);
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('rejects an invalid email with 400', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/register'], makeReq({
      body: { email: 'not valid' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'a valid email is required' });
    expect(await models.Account.count()).toBe(0);
  });
});

describe('POST /auth/link-request', () => {
  it('always returns 202 and mints a link for an existing active account', async () => {
    const account = await models.Account.create({ email: 'existing@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email: 'EXISTING@example.com' },
    }), res);

    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ ok: true });
    const row = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(row.type).toBe('login');
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
  });

  it('returns 202 without minting anything for an unknown address', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email: 'unknown@example.com' },
    }), res);
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ ok: true });
    expect(await models.EmailToken.count()).toBe(0);
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('limits link requests to three per email per hour', async () => {
    await models.Account.create({ email: 'limited@example.com' });
    for (let i = 0; i < 3; i += 1) {
      const ok = makeRes();
      // eslint-disable-next-line no-await-in-loop
      await callRoute(routes.post['/auth/link-request'], makeReq({
        body: { email: 'limited@example.com' },
      }), ok);
      expect(ok.statusCode).toBe(202);
    }
    const blocked = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email: 'LIMITED@example.com' },
    }), blocked);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.body).toEqual({
      message: 'Too many login links requested for this email, try again later.',
    });
    expect(Number(blocked.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(3);
  });

  it('does not mint a link for a disabled account', async () => {
    await models.Account.create({ email: 'disabled-link@example.com', status: 'disabled' });
    const res = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email: 'disabled-link@example.com' },
    }), res);
    expect(res.statusCode).toBe(202);
    expect(await models.EmailToken.count()).toBe(0);
  });
});

describe('GET /auth/link', () => {
  it('redirects invalid tokens to the login page', async () => {
    const res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({ query: { token: 'bogus' } }), res);
    expect(res.redirectedTo).toBe('/login?link=invalid');
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('redirects expired and used tokens to the login page', async () => {
    const account = await models.Account.create({ email: 'link-state@example.com' });
    const expiredRaw = generateApiToken();
    await models.EmailToken.create({
      account_id: account.id,
      token_hash: sha256Hex(expiredRaw),
      type: 'login',
      expires_at: new Date(Date.now() - 1000),
    });
    const usedRaw = generateApiToken();
    await models.EmailToken.create({
      account_id: account.id,
      token_hash: sha256Hex(usedRaw),
      type: 'login',
      expires_at: new Date(Date.now() + 60_000),
      used_at: new Date(),
    });

    let res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({
      query: { token: expiredRaw },
    }), res);
    expect(res.redirectedTo).toBe('/login?link=invalid');

    res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({
      query: { token: usedRaw },
    }), res);
    expect(res.redirectedTo).toBe('/login?link=invalid');
  });

  it('redeems a valid link once, verifies the email and starts a session', async () => {
    const account = await models.Account.create({ email: 'redeem@example.com' });
    await issueLink(account, 'login');
    const raw = tokenFromMail();
    const regenerate = jest.fn((cb) => cb());
    const req = makeReq({
      query: { token: raw, returnTo: '/movies' },
      session: { regenerate, accountId: undefined },
    });
    const res = makeRes();

    await callRoute(routes.get['/auth/link'], req, res);

    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(req.session.accountId).toBe(account.id);
    expect(res.redirectedTo).toBe('/movies');
    const row = await models.EmailToken.findOne({ where: { token_hash: sha256Hex(raw) } });
    expect(row.used_at).not.toBeNull();
    const updated = await models.Account.findByPk(account.id);
    expect(updated.email_verified_at).not.toBeNull();

    const replay = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({ query: { token: raw } }), replay);
    expect(replay.redirectedTo).toBe('/login?link=invalid');
  });

  it('ignores unsafe returnTo values', async () => {
    const account = await models.Account.create({ email: 'return@example.com' });
    const redeem = async (returnTo) => {
      await issueLink(account, 'login');
      const raw = tokenFromMail();
      const res = makeRes();
      await callRoute(routes.get['/auth/link'], makeReq({
        query: { token: raw, returnTo },
      }), res);
      expect(res.redirectedTo).toBe('/');
    };
    await redeem('//evil.com');
    await redeem('https://evil.com');
  });

  it('swaps the address for an email_change link and verifies it', async () => {
    const account = await models.Account.create({ email: 'before@example.com' });
    await issueLink(account, 'email_change', 'after@example.com');
    const raw = tokenFromMail();
    const res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({
      query: { token: raw, returnTo: '/movies' },
    }), res);

    expect(res.redirectedTo).toBe('/');
    const updated = await models.Account.findByPk(account.id);
    expect(updated.email).toBe('after@example.com');
    expect(updated.email_verified_at).not.toBeNull();
  });

  it('sends the sign-in notification on a login-link redemption', async () => {
    const account = await models.Account.create({ email: 'notify@example.com' });
    await issueLink(account, 'login');
    const raw = tokenFromMail();
    const res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({ query: { token: raw } }), res);

    expect(res.redirectedTo).toBe('/');
    // Phase 4 §3: the hosted early-warning email fires on every link
    // login. (The mailer itself skips the send when SMTP is unset —
    // covered by mailer.test.js.)
    expect(mailer.sendLoginNotificationEmail).toHaveBeenCalledTimes(1);
    expect(mailer.sendLoginNotificationEmail.mock.calls[0][0].id).toBe(account.id);
  });

  it('notifies the old address when an email_change link is redeemed', async () => {
    const account = await models.Account.create({ email: 'origin@example.com' });
    await issueLink(account, 'email_change', 'destination@example.com');
    const raw = tokenFromMail();
    const res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({ query: { token: raw } }), res);

    expect(res.redirectedTo).toBe('/');
    expect(mailer.sendEmailChangeNoticeEmail).toHaveBeenCalledTimes(1);
    expect(mailer.sendEmailChangeNoticeEmail.mock.calls[0][0]).toBe('origin@example.com');
    // The new-sign-in notification fires for email_change redemptions
    // too — they establish a session like any other link login.
    expect(mailer.sendLoginNotificationEmail).toHaveBeenCalledTimes(1);
  });

  it('rejects links belonging to a disabled account', async () => {
    const account = await models.Account.create({
      email: 'disabled-redeem@example.com', status: 'disabled',
    });
    await issueLink(account, 'login');
    const res = makeRes();
    await callRoute(routes.get['/auth/link'], makeReq({
      query: { token: tokenFromMail() },
    }), res);
    expect(res.redirectedTo).toBe('/login?link=invalid');
  });
});

describe('API token routes', () => {
  it('POST /tokens mints a token that is only returned once', async () => {
    const account = await models.Account.create({ email: 'token-owner@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/tokens'], accountReq(account, {
      body: { label: 'Living room' },
    }), res);

    expect(res.statusCode).toBe(201);
    expect(res.body.label).toBe('Living room');
    expect(res.body.token).toMatch(/^wl_[0-9a-f]{64}$/);
    const row = await models.ApiToken.findByPk(res.body.id);
    expect(row.account_id).toBe(account.id);
    expect(row.token_hash).toBe(sha256Hex(res.body.token));
    expect(row.token_hash).not.toBe(res.body.token);
  });

  it('GET /tokens lists live tokens without the token_hash', async () => {
    const account = await models.Account.create({ email: 'token-list@example.com' });
    const other = await models.Account.create({ email: 'token-other@example.com' });
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(generateApiToken()), label: 'live',
    });
    await models.ApiToken.create({
      account_id: account.id,
      token_hash: sha256Hex(generateApiToken()),
      label: 'revoked',
      revoked_at: new Date(),
    });
    await models.ApiToken.create({
      account_id: other.id, token_hash: sha256Hex(generateApiToken()), label: 'theirs',
    });

    const res = makeRes();
    await callRoute(routes.get['/tokens'], accountReq(account), res);
    expect(res.statusCode).toBe(200);
    const rows = res.body.map((row) => row.toJSON());
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('live');
    expect(rows[0].token_hash).toBeUndefined();
  });

  it('DELETE /tokens/:id revokes a token and a second delete is 404', async () => {
    const account = await models.Account.create({ email: 'token-delete@example.com' });
    const rawToken = generateApiToken();
    const row = await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken), label: 'tv',
    });
    const req = accountReq(account, { params: { id: String(row.id) } });

    let res = makeRes();
    await callRoute(routes.delete['/tokens/:id'], req, res);
    expect(res.statusCode).toBe(204);
    const revoked = await models.ApiToken.findByPk(row.id);
    expect(revoked.revoked_at).not.toBeNull();

    res = makeRes();
    await callRoute(routes.delete['/tokens/:id'], accountReq(account, {
      params: { id: String(row.id) },
    }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ message: 'not found' });
  });

  it('DELETE /tokens/:id cannot revoke another account\'s token', async () => {
    const account = await models.Account.create({ email: 'delete-owner@example.com' });
    const other = await models.Account.create({ email: 'delete-other@example.com' });
    const row = await models.ApiToken.create({
      account_id: other.id, token_hash: sha256Hex(generateApiToken()),
    });
    const res = makeRes();
    await callRoute(routes.delete['/tokens/:id'], accountReq(account, {
      params: { id: String(row.id) },
    }), res);
    expect(res.statusCode).toBe(404);
    expect((await models.ApiToken.findByPk(row.id)).revoked_at).toBeNull();
  });

  it('requires authentication for token routes', async () => {
    const res = makeRes();
    await callRoute(routes.get['/tokens'], makeReq({ session: undefined }), res);
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /auth/device', () => {
  it('exchanges a wl_ token for a session (TV transitional, no passport)', async () => {
    const account = await models.Account.create({ email: 'device@example.com' });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });
    const regenerate = jest.fn((cb) => cb());
    const req = makeReq({ body: { token: rawToken }, session: { regenerate } });
    const res = makeRes();

    await callRoute(routes.post['/auth/device'], req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(req.session.accountId).toBe(account.id);
    const row = await models.ApiToken.findOne({ where: { token_hash: sha256Hex(rawToken) } });
    expect(row.last_used_at).not.toBeNull();
  });

  it('rejects an unknown token with 401', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/device'], makeReq({
      body: { token: generateApiToken() },
    }), res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ ok: false });
  });

  it('rejects a disabled account with 403', async () => {
    const account = await models.Account.create({
      email: 'device-disabled@example.com', status: 'disabled',
    });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });
    const res = makeRes();
    await callRoute(routes.post['/auth/device'], makeReq({
      body: { token: rawToken },
    }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ ok: false });
  });

  it('rejects an empty body without touching the DB', async () => {
    const res = makeRes();
    await callRoute(routes.post['/auth/device'], makeReq(), res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ ok: false });
  });
});

describe('POST /auth/account/email', () => {
  it('rejects an invalid email', async () => {
    const account = await models.Account.create({ email: 'change-owner@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/account/email'], accountReq(account, {
      body: { email: 'invalid' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'a valid email is required' });
  });

  it('returns a generic ok for an address already in use (no enumeration)', async () => {
    const account = await models.Account.create({ email: 'change-owner2@example.com' });
    await models.Account.create({ email: 'taken@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/account/email'], accountReq(account, {
      body: { email: 'taken@example.com' },
    }), res);

    // Phase 4 §6: the conflict response is byte-identical to the
    // success shape — an authenticated caller cannot probe the account
    // table through this route. The link is simply never sent.
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, pendingEmail: 'taken@example.com' });
    expect(await models.EmailToken.count()).toBe(0);
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });

  it('mints an email_change link carrying the new address', async () => {
    const account = await models.Account.create({ email: 'change-owner3@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/account/email'], accountReq(account, {
      body: { email: 'Pending@Example.com' },
    }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, pendingEmail: 'pending@example.com' });
    // The link is issued fire-and-forget (phase 4 enumeration-hardening:
    // the conflict path must not be distinguishable by response
    // latency), so flush the microtask queue before inspecting the DB.
    await new Promise((resolve) => { setImmediate(resolve); });
    const row = await models.EmailToken.findOne({ where: { account_id: account.id } });
    expect(row.type).toBe('email_change');
    expect(row.payload).toBe('pending@example.com');
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
  });

  it('accepts the current address without sending a link', async () => {
    const account = await models.Account.create({ email: 'same@example.com' });
    const res = makeRes();
    await callRoute(routes.post['/auth/account/email'], accountReq(account, {
      body: { email: 'SAME@example.com' },
    }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, email: 'same@example.com' });
    expect(await models.EmailToken.count()).toBe(0);
    expect(mailer.sendLoginLinkEmail).not.toHaveBeenCalled();
  });
});

describe('enumeration: responses are byte-identical (phase 4 §3)', () => {
  it('register responds identically before and after the account exists', async () => {
    // Same input email; the only difference between the calls is that
    // an account exists by the second one. The response must not leak
    // that difference (and only one link is ever minted).
    const email = 'byte-identical@example.com';

    const before = makeRes();
    await callRoute(routes.post['/auth/register'], makeReq({
      body: { email },
    }), before);
    const firstMails = mailer.sendLoginLinkEmail.mock.calls.length;

    const after = makeRes();
    await callRoute(routes.post['/auth/register'], makeReq({
      body: { email },
    }), after);

    expect(after.statusCode).toBe(before.statusCode);
    expect(JSON.stringify(after.body)).toBe(JSON.stringify(before.body));
    // Only the first registration minted a link — the duplicate was a
    // silent no-op, indistinguishable from the outside.
    expect(mailer.sendLoginLinkEmail.mock.calls.length).toBe(firstMails);
    expect(await models.Account.count()).toBe(1);
  });

  it('link-request responds identically whether or not the address exists', async () => {
    const email = 'same-shape@example.com';

    const missing = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email },
    }), missing);
    expect(await models.EmailToken.count()).toBe(0);

    await models.Account.create({ email });
    const existing = makeRes();
    await callRoute(routes.post['/auth/link-request'], makeReq({
      body: { email },
    }), existing);

    expect(existing.statusCode).toBe(missing.statusCode);
    expect(JSON.stringify(existing.body)).toBe(JSON.stringify(missing.body));
    // The mail went out, but only to the real account holder — the
    // response shape never said which happened.
    expect(mailer.sendLoginLinkEmail).toHaveBeenCalledTimes(1);
  });

  it('setup rejects invalid emails without leaking account state', async () => {
    // While zero accounts exist the response is about the request
    // validity, never about which accounts do.
    const res = makeRes();
    await callRoute(routes.post['/auth/setup'], makeReq({
      body: { email: 'nope' },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'a valid email is required' });
  });
});

describe('sweepExpiredEmailTokens (phase 4 §3)', () => {
  it('destroys expired rows and keeps live ones', async () => {
    const account = await models.Account.create({ email: 'sweep@example.com' });
    await models.EmailToken.create({
      account_id: account.id,
      token_hash: sha256Hex('expired-token'),
      type: 'login',
      expires_at: new Date(Date.now() - 60_000),
    });
    await models.EmailToken.create({
      account_id: account.id,
      token_hash: sha256Hex('live-token'),
      type: 'login',
      expires_at: new Date(Date.now() + 60_000),
    });

    await sweepExpiredEmailTokens({ force: true });

    const remaining = await models.EmailToken.findAll({
      where: { account_id: account.id },
    });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].token_hash).toBe(sha256Hex('live-token'));
  });

  it('issueLink triggers the gated sweep once the interval has elapsed', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    const account = await models.Account.create({ email: 'lazy-sweep@example.com' });
    // Prime the gate: a forced sweep now resets lastEmailTokenSweepAt
    // to the (faked) current time.
    await sweepExpiredEmailTokens({ force: true });
    // A stale row created AFTER the gate was primed — the forced sweep
    // above did not touch it.
    await models.EmailToken.create({
      account_id: account.id,
      token_hash: sha256Hex('stale-token'),
      type: 'login',
      expires_at: new Date(Date.now() - 60_000),
    });

    // The gate is still closed: issueLink keeps the stale row.
    await issueLink(account, 'login');
    expect(
      await models.EmailToken.count({ where: { token_hash: sha256Hex('stale-token') } }),
    ).toBe(1);

    // Once the interval elapses, the next issueLink sweeps it lazily —
    // no timer, just the hot path doing its own housekeeping.
    jest.setSystemTime(new Date('2026-11-27T12:20:00Z'));
    await issueLink(account, 'login');
    expect(
      await models.EmailToken.count({ where: { token_hash: sha256Hex('stale-token') } }),
    ).toBe(0);
    // The freshly issued link is untouched by the sweep.
    expect(
      await models.EmailToken.count({ where: { token_hash: sha256Hex(tokenFromMail()) } }),
    ).toBe(1);
  });
});

describe('auth rate limits (phase 4 §1)', () => {
  it('rate limits the /auth/device token exchange after the IP budget', async () => {
    const account = await models.Account.create({ email: 'device-limited@example.com' });
    const rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id, token_hash: sha256Hex(rawToken),
    });

    const sharedIp = '10.1.2.3';
    let blocked;
    for (let i = 0; i < 11; i += 1) {
      const out = makeRes();
      // eslint-disable-next-line no-await-in-loop
      await callRoute(routes.post['/auth/device'], makeReq({
        ip: sharedIp,
        body: { token: rawToken },
      }), out);
      if (out.statusCode === 429) {
        blocked = out;
        break;
      }
    }
    expect(blocked).toBeDefined();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });
});

describe('requireLogin per-account budget (phase 4 §1)', () => {
  it('consumes the per-account limiter after account resolution', async () => {
    const account = await models.Account.create({ email: 'budget@example.com' });
    const realLimiter = provider.apiLimiter;
    const consume = jest.fn(() => ({ allowed: true, key: 'account:1' }));
    provider.apiLimiter = { consume };
    try {
      const req = accountReq(account);
      await callRoute(routes.get['/tokens'], req, makeRes());
      expect(consume).toHaveBeenCalledTimes(1);
      expect(consume.mock.calls[0][0].account.id).toBe(account.id);
    } finally {
      provider.apiLimiter = realLimiter;
    }
  });

  it('rejects with 429 + Retry-After when the account budget trips', async () => {
    const account = await models.Account.create({ email: 'budget-trip@example.com' });
    const realLimiter = provider.apiLimiter;
    provider.apiLimiter = {
      consume: jest.fn(() => ({ allowed: false, retryAfterSec: 60, key: `account:${account.id}` })),
    };
    try {
      const res = makeRes();
      await callRoute(routes.get['/tokens'], accountReq(account), res);
      expect(res.statusCode).toBe(429);
      expect(res.headers['Retry-After']).toBe('60');
      expect(res.body).toEqual({ message: POLICIES.API_ACCOUNT.message });
    } finally {
      provider.apiLimiter = realLimiter;
    }
  });
});
