// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
jest.mock('../atproto/oauth', () => ({
  atprotoEnabled: jest.fn(),
  appBaseUrl: jest.fn(() => 'https://watchlist.test'),
  atprotoScope: jest.fn(() => 'atproto transition:generic'),
  clientMetadata: jest.fn(() => ({ client_id: 'https://watchlist.test/api/auth/atproto/client-metadata.json' })),
  getClient: jest.fn(),
  startAuthorization: jest.fn(),
  handleCallback: jest.fn(),
  consumePendingSession: jest.fn(() => null),
  resolveDidIdentity: jest.fn(async () => ({ handle: null, pdsUrl: null })),
}));

const path = require('path');
const AuthProvider = require('../auth/auth_provider');
const mountAtprotoRoutes = require('./atproto');
const atproto = require('../atproto/oauth');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');

jest.setTimeout(60000);

let fixture;
let models;
let provider;
let routes;
let ipCounter = 0;
let savedDataDir;

function makeReq(overrides = {}) {
  ipCounter += 1;
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    url: '/auth/atproto/callback',
    ip: `198.51.100.${ipCounter % 250}`,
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
      if (err) { reject(err); return; }
      index += 1;
      if (index >= chain.length) { resolve(); return; }
      run();
    };
    run();
  });
  await Promise.race([pipeline, res.finished]);
}

async function createAccount(overrides = {}) {
  return models.Account.create({
    email: `u${Math.random().toString(16).slice(2)}@example.com`,
    status: 'active',
    role: 'user',
    ...overrides,
  });
}

beforeAll(async () => {
  savedDataDir = process.env.DATA_DIR;
  process.env.SESSION_SECRET = 'test-session-secret';
  fixture = await setupMetaDb();
  process.env.DATA_DIR = fixture.dataDir;
  ({ models } = fixture.meta);
  configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  provider = new AuthProvider();
  provider.configure();
  const captured = makeRouter();
  mountAtprotoRoutes(captured.router, { authProvider: provider });
  routes = captured.routesByMethod;
});

beforeEach(async () => {
  jest.clearAllMocks();
  await models.AtprotoIdentity.destroy({ where: {} });
  await models.AppConfig.destroy({ where: { key: 'atproto.claimed_account_id' } });
});

afterAll(async () => {
  if (fixture) await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

describe('atproto routes', () => {
  test('status returns disabled when feature is off', async () => {
    atproto.atprotoEnabled.mockReturnValue(false);
    const req = makeReq();
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/status'], req, res);
    expect(res.body).toEqual({
      enabled: false, linked: false, identity: null, pendingClaim: null,
    });
  });

  test('status returns linked identity when present', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoIdentity.create({
      account_id: account.id,
      did: 'did:plc:abc123',
      handle: 'alice.bsky.social',
      pds_url: 'https://pds.example',
      scopes: 'atproto transition:generic',
      claimed_at: new Date(),
      last_verified_at: new Date(),
    });
    const req = accountReq(account);
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/status'], req, res);
    expect(res.body.enabled).toBe(true);
    expect(res.body.linked).toBe(true);
    expect(res.body.identity.did).toBe('did:plc:abc123');
    expect(res.body.identity.handle).toBe('alice.bsky.social');
  });

  test('status returns not linked when no session', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const req = makeReq();
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/status'], req, res);
    expect(res.body).toEqual({
      enabled: true, linked: false, identity: null, pendingClaim: null,
    });
  });

  test('start requires handle', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const req = makeReq({ body: {} });
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/start'], req, res);
    expect(res.statusCode).toBe(400);
  });

  test('start works unauthenticated for login and passes mode/returnTo', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.startAuthorization.mockResolvedValue({ url: 'https://pds.example/oauth/authorize?x=1' });
    const req = makeReq({ body: { handle: 'alice.bsky.social', returnTo: '/vote/abc' } });
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/start'], req, res);
    expect(res.body).toEqual({ authorizationUrl: 'https://pds.example/oauth/authorize?x=1' });
    expect(atproto.startAuthorization).toHaveBeenCalledWith('alice.bsky.social', {
      accountId: null,
      mode: 'login',
      returnTo: '/vote/abc',
    });
  });

  test('start uses link mode when session exists', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.startAuthorization.mockResolvedValue({ url: 'https://pds.example/oauth/authorize?x=1' });
    const account = await createAccount();
    const req = accountReq(account, { body: { handle: 'alice.bsky.social' } });
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/start'], req, res);
    expect(atproto.startAuthorization).toHaveBeenCalledWith('alice.bsky.social', {
      accountId: account.id,
      mode: 'link',
      returnTo: null,
    });
  });

  test('client metadata is hidden when disabled', async () => {
    atproto.atprotoEnabled.mockReturnValue(false);
    const req = makeReq();
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/client-metadata.json'], req, res);
    expect(res.statusCode).toBe(404);
  });

  test('callback login mode creates account and session for new DID', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.resolveDidIdentity.mockResolvedValue({ handle: 'alice.bsky.social', pdsUrl: 'https://pds.example' });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:newdid', handle: 'alice.bsky.social' },
      state: { mode: 'login', returnTo: '/lists' },
      did: 'did:plc:newdid',
    });
    atproto.consumePendingSession.mockReturnValue({ accessJwt: 'secret-session' });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('/lists');
    const identity = await models.AtprotoIdentity.findOne({ where: { did: 'did:plc:newdid' } });
    expect(identity).not.toBeNull();
    const account = await models.Account.findByPk(identity.account_id);
    expect(account).not.toBeNull();
    expect(req.session.accountId).toBe(account.id);
  });

  test('callback login mode logs into existing linked DID account', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoIdentity.create({
      account_id: account.id,
      did: 'did:plc:abc123',
      handle: 'alice.bsky.social',
    });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { mode: 'login', returnTo: '/' },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('/');
    expect(req.session.accountId).toBe(account.id);
  });

  test('callback link mode rejects DID linked to a different account', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const owner = await createAccount();
    const other = await createAccount();
    await models.AtprotoIdentity.create({ account_id: owner.id, did: 'did:plc:abc123' });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { mode: 'link', accountId: other.id },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.statusCode).toBe(409);
  });

  test('callback link mode honors a safe returnTo', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoIdentity.create({ account_id: account.id, did: 'did:plc:abc123' });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { mode: 'link', accountId: account.id, returnTo: '/activate/ABCD1234' },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('/activate/ABCD1234');
  });

  test('callback link mode without returnTo lands on the linked banner', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoIdentity.create({ account_id: account.id, did: 'did:plc:abc123' });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { mode: 'link', accountId: account.id },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('https://watchlist.test/?atproto=linked');
  });

  test('callback login mode rejects an off-origin returnTo', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { mode: 'login', returnTo: '/\\evil.com' },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('/');
  });
});

describe('isSafeReturnTo', () => {
  // eslint-disable-next-line no-underscore-dangle -- test-only export
  const { isSafeReturnTo } = mountAtprotoRoutes._test;

  test('accepts same-origin paths', () => {
    expect(isSafeReturnTo('/')).toBe(true);
    expect(isSafeReturnTo('/activate/ABCD1234')).toBe(true);
    expect(isSafeReturnTo('/vote/abc?join=1')).toBe(true);
  });

  test('rejects protocol-relative and absolute off-origin values', () => {
    expect(isSafeReturnTo('//evil.com')).toBe(false);
    expect(isSafeReturnTo('https://evil.com')).toBe(false);
    expect(isSafeReturnTo('activate/ABCD1234')).toBe(false);
    expect(isSafeReturnTo(null)).toBe(false);
    expect(isSafeReturnTo('')).toBe(false);
  });

  test('rejects backslash and control-character bypasses', () => {
    // WHATWG URL parsing treats '\' like '/' in special schemes and strips
    // tab/newline, so these all resolve to '//' + host.
    expect(isSafeReturnTo('/\\evil.com')).toBe(false);
    expect(isSafeReturnTo('/\t/evil.com')).toBe(false);
    expect(isSafeReturnTo('/\n/evil.com')).toBe(false);
    expect(isSafeReturnTo('/activate/AB\u00001234')).toBe(false);
    expect(isSafeReturnTo('/watchable/1\\2')).toBe(false);
  });
});
