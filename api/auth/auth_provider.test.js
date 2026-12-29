// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
const path = require('path');
const AuthProvider = require('./auth_provider');
const { sha256Hex, generateApiToken } = require('./account_tokens');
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
    ip: `10.0.0.${ipCounter % 250}`,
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
  provider.addRoutes(captured.router);
  routes = captured.routesByMethod;
});

beforeEach(async () => {
  await models.ApiToken.destroy({ where: {} });
  await models.Account.destroy({ where: {} });
});

afterAll(async () => {
  if (fixture) await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

describe('AuthProvider (Atmosphere-only)', () => {
  test('status returns setupRequired false and hasAccounts flag', async () => {
    const req = makeReq();
    const res = makeRes();
    await callRoute(routes.get['/auth/status'], req, res);
    expect(res.body.setupRequired).toBe(false);
    expect(res.body.hasAccounts).toBe(false);
    expect(res.body.appName).toBe('Watchlist');
    await createAccount();
    const req2 = makeReq();
    const res2 = makeRes();
    await callRoute(routes.get['/auth/status'], req2, res2);
    expect(res2.body.hasAccounts).toBe(true);
  });

  test('status uses configured APP_NAME', async () => {
    const prev = process.env.APP_NAME;
    process.env.APP_NAME = 'My Movies';
    try {
      const req = makeReq();
      const res = makeRes();
      await callRoute(routes.get['/auth/status'], req, res);
      expect(res.body.appName).toBe('My Movies');
    } finally {
      if (prev === undefined) delete process.env.APP_NAME;
      else process.env.APP_NAME = prev;
    }
  });

  test('requireLogin rejects when not authenticated', async () => {
    const req = makeReq();
    const res = makeRes();
    let nextCalled = false;
    await provider.requireLogin(req, res, () => { nextCalled = true; });
    expect(res.statusCode).toBe(401);
    expect(nextCalled).toBe(false);
  });

  test('requireLogin accepts valid session account', async () => {
    const account = await createAccount();
    const req = accountReq(account);
    const res = makeRes();
    let nextCalled = false;
    await provider.requireLogin(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.account.id).toBe(account.id);
    expect(req.tenant).toBeTruthy();
  });

  test('requireLogin accepts valid bearer token', async () => {
    const account = await createAccount();
    const token = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id,
      token_hash: sha256Hex(token),
      label: 'test',
    });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    let nextCalled = false;
    await provider.requireLogin(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(req.account.id).toBe(account.id);
  });

  test('GET /auth/me returns account info', async () => {
    const account = await createAccount({ display_name: 'Alice' });
    const req = accountReq(account);
    const res = makeRes();
    await callRoute(routes.get['/auth/me'], req, res);
    expect(res.body.id).toBe(account.id);
    expect(res.body.displayName).toBe('Alice');
  });

  test('POST /auth/logout destroys session', async () => {
    let destroyed = false;
    const req = makeReq({
      session: {
        regenerate(cb) { cb(); },
        destroy(cb) { destroyed = true; cb(); },
      },
    });
    const res = makeRes();
    await callRoute(routes.post['/auth/logout'], req, res);
    expect(destroyed).toBe(true);
    expect(res.body.ok).toBe(true);
  });

  test('token CRUD works', async () => {
    const account = await createAccount();
    const createReq = accountReq(account, { body: { label: 'TV' } });
    const createRes = makeRes();
    await callRoute(routes.post['/tokens'], createReq, createRes);
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body.token).toMatch(/^wl_/);
    expect(createRes.body.label).toBe('TV');

    const listReq = accountReq(account);
    const listRes = makeRes();
    await callRoute(routes.get['/tokens'], listReq, listRes);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].token_hash).toBeUndefined();

    const delReq = accountReq(account, { params: { id: String(createRes.body.id) } });
    const delRes = makeRes();
    await callRoute(routes.delete['/tokens/:id'], delReq, delRes);
    expect(delRes.statusCode).toBe(204);
  });
});
