// global test, expect, describe, it, jest, beforeAll, afterAll
const fs = require('fs');
const path = require('path');
const stream = require('stream');
const { Sequelize } = require('sequelize');
const AdmZip = require('adm-zip');
const mountExportRoutes = require('./export');
const AuthProvider = require('../auth/auth_provider');
const { buildTenantModels } = require('../../models/tenant');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');

// Meta migrations run per file; allow generous time under load.
jest.setTimeout(60000);

let fixture;
let models;
let tenants;
let account;
let tenantHandle;
let provider;
let routes;
let savedDataDir;

function accountReq(overrides = {}) {
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    ip: `203.0.113.${Math.floor(Math.random() * 250)}`,
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
      accountId: account.id,
    },
    ...overrides,
  };
}

/**
 * A fake Express response that is also a real Writable, so archiver
 * can pipe into it and the test can collect the produced bytes.
 */
function makeStreamRes() {
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const chunks = [];
  const res = new stream.Writable({
    write(chunk, encoding, cb) { chunks.push(chunk); cb(); },
  });
  res.headers = {};
  res.statusCode = 200;
  res.chunks = chunks;
  res.finishedPromise = finished;
  // Express's res.set accepts either (name, value) or a header map.
  res.set = (nameOrMap, value) => {
    if (typeof nameOrMap === 'string') {
      res.headers[nameOrMap] = value;
    } else {
      Object.assign(res.headers, nameOrMap);
    }
    return res;
  };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; finish(); return res; };
  res.send = (body) => { res.body = body; finish(); return res; };
  res.on('finish', () => finish());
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
  await Promise.race([pipeline, res.finishedPromise]);
}

function writeFileTo(dir, name, contents) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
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
  account = await models.Account.create({ email: 'exporter@example.com' });
  tenantHandle = await tenants.forAccount(account.id);
  const list = await tenantHandle.models.List.create({ name: 'Export list', position: 1 });
  // Written right before export: with WAL on, these live in the -wal
  // file until a checkpoint folds them into the main DB — so a
  // successful export (zip contains only the main file, all rows) is
  // itself proof the checkpoint ran.
  await tenantHandle.models.Watchable.bulkCreate([
    { title: 'One', list_id: list.id, media_type: 'movie' },
    { title: 'Two', list_id: list.id, media_type: 'show' },
  ]);
  const tenantDir = path.join(fixture.dataDir, 'tenants', String(account.id));
  writeFileTo(path.join(tenantDir, 'img', 'local'), '1.jpg', 'local-poster-bytes');
  writeFileTo(path.join(tenantDir, 'img', 'people'), '2.jpg', 'avatar-bytes');

  provider = new AuthProvider();
  provider.configure();
  const routesByMethod = { get: {} };
  const router = {
    get: jest.fn((p, ...handlers) => { routesByMethod.get[p] = handlers; }),
    post: jest.fn(),
  };
  routes = routesByMethod;
  mountExportRoutes(router, { authProvider: provider });
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

describe('GET /export (phase 4 §4)', () => {
  it('streams a zip whose sqlite loads with all rows, plus images', async () => {
    const res = makeStreamRes();
    await callRoute(routes.get['/export'], accountReq(), res);
    await res.finishedPromise;

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/zip');
    expect(res.headers['Content-Disposition'])
      .toMatch(/^attachment; filename="watchlist-export-\d{8}\.zip"$/);

    const zip = new AdmZip(Buffer.concat(res.chunks));
    const names = zip.getEntries().map((e) => e.entryName);
    expect(names).toContain('watchlist.sqlite');
    expect(names).toContain('img/local/1.jpg');
    expect(names).toContain('img/people/2.jpg');
    expect(zip.readAsText('img/local/1.jpg')).toBe('local-poster-bytes');
    expect(zip.readAsText('img/people/2.jpg')).toBe('avatar-bytes');

    // The extracted sqlite must load as a tenant DB with every row —
    // the "checkpoint actually truncates" proof (§7).
    const extractDir = fs.mkdtempSync(path.join(fixture.dataDir, 'extract-'));
    zip.extractEntryTo('watchlist.sqlite', extractDir, false, true);
    const opened = new Sequelize({
      dialect: 'sqlite',
      storage: path.join(extractDir, 'watchlist.sqlite'),
      logging: false,
    });
    const tenantModels = buildTenantModels(opened);
    expect(await tenantModels.List.count()).toBe(1);
    expect(await tenantModels.Watchable.count()).toBe(2);
    await opened.close();
    fs.rmSync(extractDir, { recursive: true, force: true });

    // TRUNCATE leaves the -wal file empty (or absent) after the export.
    const walPath = `${tenants.tenantPath(account.id)}-wal`;
    const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    expect(walSize).toBe(0);
  });

  it('allows one export per hour and 429s the next with Retry-After', async () => {
    // A fresh account: the shared limiter instance is keyed per account,
    // and the seeded account above already spent its budget.
    const limited = await models.Account.create({ email: 'limited-export@example.com' });
    const limitedReq = (overrides = {}) => ({
      headers: {},
      body: {},
      query: {},
      params: {},
      ip: '203.0.113.50',
      session: {
        regenerate(cb) { cb(); },
        destroy(cb) { cb(); },
        accountId: limited.id,
      },
      ...overrides,
    });

    const first = makeStreamRes();
    await callRoute(routes.get['/export'], limitedReq(), first);
    await first.finishedPromise;
    expect(first.statusCode).toBe(200);

    const second = makeStreamRes();
    await callRoute(routes.get['/export'], limitedReq({ ip: '203.0.113.51' }), second);
    expect(second.statusCode).toBe(429);
    expect(Number(second.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(second.body).toEqual({ message: 'Data export can be requested once per hour.' });
  });

  it('requires authentication', async () => {
    const res = makeStreamRes();
    await callRoute(routes.get['/export'], {
      headers: {},
      body: {},
      query: {},
      params: {},
      ip: '203.0.113.99',
      session: { regenerate(cb) { cb(); } },
    }, res);
    expect(res.statusCode).toBe(401);
  });

  it('rejects a disabled account with 403', async () => {
    const disabled = await models.Account.create({ email: 'disabled-export@example.com' });
    await models.Account.update({ status: 'disabled' }, { where: { id: disabled.id } });
    const res = makeStreamRes();
    await callRoute(routes.get['/export'], {
      headers: {},
      body: {},
      query: {},
      params: {},
      ip: '203.0.113.60',
      session: {
        regenerate(cb) { cb(); },
        destroy(cb) { cb(); },
        accountId: disabled.id,
      },
    }, res);
    expect(res.statusCode).toBe(403);
  });
});
