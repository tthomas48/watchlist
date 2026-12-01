// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
const fs = require('fs');
const path = require('path');
const mountAdminRoutes = require('./admin');
const AuthProvider = require('../auth/auth_provider');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');

// Meta migrations run per file; allow generous time under load.
jest.setTimeout(60000);

let fixture;
let models;
let tenants;
let provider;
let routes;
let savedDataDir;

function accountReq(account, overrides = {}) {
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    ip: `198.18.0.${Math.floor(Math.random() * 250)}`,
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
      accountId: account.id,
    },
    ...overrides,
  };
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
    set(name, value) { res.headers[name] = value; return res; },
  };
  return res;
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

beforeAll(async () => {
  savedDataDir = process.env.DATA_DIR;
  fixture = await setupMetaDb();
  ({ models } = fixture.meta);
  process.env.DATA_DIR = fixture.dataDir;
  tenants = configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  provider = new AuthProvider();
  provider.configure();
  const routesByMethod = { get: {}, post: {} };
  const router = {
    get: jest.fn((p, ...handlers) => { routesByMethod.get[p] = handlers; }),
    post: jest.fn((p, ...handlers) => { routesByMethod.post[p] = handlers; }),
  };
  routes = routesByMethod;
  mountAdminRoutes(router, { authProvider: provider });
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

describe('admin routes (phase 4 §5)', () => {
  let admin;
  let user;
  let tenantModels;

  beforeEach(async () => {
    await models.Account.destroy({ where: {} });
    admin = await models.Account.create({ email: 'admin@example.com', role: 'admin' });
    user = await models.Account.create({ email: 'user@example.com' });
    const handle = await tenants.forAccount(user.id);
    tenantModels = handle.models;
    const list = await tenantModels.List.create({ name: 'User list', position: 1 });
    await tenantModels.Watchable.bulkCreate([
      { title: 'A', list_id: list.id, media_type: 'movie' },
      { title: 'B', list_id: list.id, media_type: 'movie' },
    ]);
  });

  it('lists accounts with per-tenant counts', async () => {
    // An account that never logged in has no tenant file — zeros, and
    // the listing must not force-create its DB.
    const neverLoggedIn = await models.Account.create({ email: 'ghost@example.com' });

    const res = makeRes();
    await callRoute(routes.get['/admin/accounts'], accountReq(admin), res);

    expect(res.statusCode).toBe(200);
    const byId = new Map(res.body.map((row) => [row.id, row]));
    expect(byId.get(user.id)).toMatchObject({
      email: 'user@example.com',
      role: 'user',
      status: 'active',
      lists: 1,
      watchables: 2,
    });
    expect(byId.get(neverLoggedIn.id)).toMatchObject({ lists: 0, watchables: 0 });
    expect(byId.get(admin.id)).toMatchObject({ role: 'admin' });
    // Listing must not force-create the tenant DB of a never-logged-in
    // account.
    expect(fs.existsSync(tenants.tenantPath(neverLoggedIn.id))).toBe(false);
  });

  it('rejects non-admins with 403', async () => {
    const res = makeRes();
    await callRoute(routes.get['/admin/accounts'], accountReq(user), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ message: 'admin only' });
  });

  it('disable locks the account out of authenticated routes immediately', async () => {
    const disableRes = makeRes();
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: String(user.id) } }),
      disableRes,
    );
    expect(disableRes.statusCode).toBe(200);
    expect(disableRes.body.status).toBe('disabled');

    // Existing session + a live API-token path both die at once.
    const authRes = makeRes();
    await provider.requireLogin(accountReq(user), authRes, jest.fn());
    expect(authRes.statusCode).toBe(403);
  });

  it('refuses to let an admin disable their own account', async () => {
    const res = makeRes();
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: String(admin.id) } }),
      res,
    );
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'you cannot disable your own account' });
    expect((await models.Account.findByPk(admin.id)).status).toBe('active');
  });

  it('a mutual admin-disable race cannot leave the instance admin-less', async () => {
    const otherAdmin = await models.Account.create({
      email: 'other-admin@example.com', role: 'admin',
    });

    // Two admins racing each other's disable: a pre-check would pass on
    // both sides, so the guard runs after the flip and reverts the
    // request's own target when it would leave zero active admins.
    await Promise.allSettled([
      callRoute(
        routes.post['/admin/accounts/:id/disable'],
        accountReq(admin, { params: { id: String(otherAdmin.id) } }),
        makeRes(),
      ),
      callRoute(
        routes.post['/admin/accounts/:id/disable'],
        accountReq(otherAdmin, { params: { id: String(admin.id) } }),
        makeRes(),
      ),
    ]);

    const activeAdmins = await models.Account.count({
      where: { role: 'admin', status: 'active' },
    });
    expect(activeAdmins).toBeGreaterThanOrEqual(1);
  });

  it('enable restores access', async () => {
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: String(user.id) } }),
      makeRes(),
    );
    const enableRes = makeRes();
    await callRoute(
      routes.post['/admin/accounts/:id/enable'],
      accountReq(admin, { params: { id: String(user.id) } }),
      enableRes,
    );
    expect(enableRes.statusCode).toBe(200);
    expect(enableRes.body.status).toBe('active');

    const authRes = makeRes();
    const next = jest.fn();
    await provider.requireLogin(accountReq(user), authRes, next);
    expect(authRes.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('404s on unknown accounts', async () => {
    const res = makeRes();
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: '999999' } }),
      res,
    );
    expect(res.statusCode).toBe(404);
  });

  it('disable is idempotent', async () => {
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: String(user.id) } }),
      makeRes(),
    );
    const again = makeRes();
    await callRoute(
      routes.post['/admin/accounts/:id/disable'],
      accountReq(admin, { params: { id: String(user.id) } }),
      again,
    );
    expect(again.statusCode).toBe(200);
    expect(again.body.status).toBe('disabled');
  });
});
