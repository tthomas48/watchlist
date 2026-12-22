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
let tenants;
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
  tenants = configureTenantManager({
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
  await models.AtprotoOAuthClaim.destroy({ where: {} });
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
    const account = await createAccount();
    const req = accountReq(account);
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
    expect(res.body.identity).not.toHaveProperty('encrypted_session');
  });

  test('disconnect clears session and revokes link', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoIdentity.create({
      account_id: account.id,
      did: 'did:plc:abc123',
      handle: 'alice.bsky.social',
      encrypted_session: 'v1:secret',
    });
    const req = accountReq(account);
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/disconnect'], req, res);
    expect(res.body).toEqual({ ok: true, disconnected: true });
    const row = await models.AtprotoIdentity.findOne({ where: { account_id: account.id } });
    expect(row.encrypted_session).toBeNull();
    expect(row.revoked_at).not.toBeNull();
  });

  test('start requires handle', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    const req = accountReq(account, { body: {} });
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/start'], req, res);
    expect(res.statusCode).toBe(400);
  });

  test('start returns authorization URL', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.startAuthorization.mockResolvedValue({ url: 'https://pds.example/oauth/authorize?x=1' });
    const account = await createAccount();
    const req = accountReq(account, { body: { handle: 'alice.bsky.social' } });
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/start'], req, res);
    expect(res.body).toEqual({ authorizationUrl: 'https://pds.example/oauth/authorize?x=1' });
    expect(atproto.startAuthorization).toHaveBeenCalledWith('alice.bsky.social', { accountId: account.id });
  });

  test('client metadata is hidden when disabled', async () => {
    atproto.atprotoEnabled.mockReturnValue(false);
    const req = makeReq();
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/client-metadata.json'], req, res);
    expect(res.statusCode).toBe(404);
  });

  test('callback rejects invalid state', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.handleCallback.mockResolvedValue({ session: {}, state: {}, did: 'did:plc:abc123' });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.statusCode).toBe(400);
  });

  test('callback rejects DID linked to a different account', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const owner = await createAccount();
    const other = await createAccount();
    await models.AtprotoIdentity.create({ account_id: owner.id, did: 'did:plc:abc123' });
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123' },
      state: { accountId: other.id },
      did: 'did:plc:abc123',
    });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.statusCode).toBe(409);
  });

  test('callback creates pending claim for new link and redirects to confirm', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    atproto.resolveDidIdentity.mockResolvedValue({ handle: 'alice.bsky.social', pdsUrl: 'https://pds.example' });
    const account = await createAccount();
    atproto.handleCallback.mockResolvedValue({
      session: { did: 'did:plc:abc123', handle: 'alice.bsky.social' },
      state: { accountId: account.id },
      did: 'did:plc:abc123',
    });
    atproto.consumePendingSession.mockReturnValue({ accessJwt: 'secret-session' });
    const req = makeReq({ url: '/auth/atproto/callback?code=x&state=y' });
    const res = makeRes();
    await callRoute(routes.get['/auth/atproto/callback'], req, res);
    expect(res.redirectedTo).toBe('https://watchlist.test/?atproto=confirm');
    const row = await models.AtprotoIdentity.findOne({ where: { account_id: account.id } });
    expect(row).toBeNull();
    const claim = await models.AtprotoOAuthClaim.findOne({ where: { account_id: account.id } });
    expect(claim.did).toBe('did:plc:abc123');
    expect(claim.handle).toBe('alice.bsky.social');
    expect(claim.encrypted_session).toMatch(/^v1:/);
  });

  test('claim confirm links identity', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoOAuthClaim.create({
      account_id: account.id,
      did: 'did:plc:abc123',
      handle: 'alice.bsky.social',
      pds_url: 'https://pds.example',
      encrypted_session: 'v1:encrypted',
      scopes: 'atproto transition:generic',
      expires_at: new Date(Date.now() + 60000),
    });
    const req = accountReq(account);
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/claim/confirm'], req, res);
    expect(res.body.ok).toBe(true);
    expect(res.body.identity.did).toBe('did:plc:abc123');
    const row = await models.AtprotoIdentity.findOne({ where: { account_id: account.id } });
    expect(row.did).toBe('did:plc:abc123');
    expect(row.encrypted_session).toBe('v1:encrypted');
    const claim = await models.AtprotoOAuthClaim.findOne({ where: { account_id: account.id } });
    expect(claim).toBeNull();
  });

  test('claim cancel removes pending claim', async () => {
    atproto.atprotoEnabled.mockReturnValue(true);
    const account = await createAccount();
    await models.AtprotoOAuthClaim.create({
      account_id: account.id,
      did: 'did:plc:abc123',
      expires_at: new Date(Date.now() + 60000),
    });
    const req = accountReq(account);
    const res = makeRes();
    await callRoute(routes.post['/auth/atproto/claim/cancel'], req, res);
    expect(res.body).toEqual({ ok: true, cancelled: true });
    const claim = await models.AtprotoOAuthClaim.findOne({ where: { account_id: account.id } });
    expect(claim).toBeNull();
  });
});
