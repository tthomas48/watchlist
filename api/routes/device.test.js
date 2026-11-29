// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
jest.mock('../auth/mailer', () => ({
  ...jest.requireActual('../auth/mailer'),
  sendLoginLinkEmail: jest.fn().mockResolvedValue({ delivered: false }),
  sendLoginNotificationEmail: jest.fn().mockResolvedValue({ delivered: true }),
  sendDeviceLoginEmail: jest.fn().mockResolvedValue({ delivered: false }),
  sendDeviceApprovedNoticeEmail: jest.fn().mockResolvedValue({ delivered: true }),
}));

const path = require('path');
const QRCode = require('qrcode');
const mailer = require('../auth/mailer');
const AuthProvider = require('../auth/auth_provider');
const mountDeviceRoutes = require('./device');
const { sha256Hex, generateApiToken } = require('../auth/account_tokens');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');
const { DEVICE_LOGIN_TTL_MS } = require('../device_login');
const { POLICIES } = require('../rate_limit');

jest.setTimeout(60000);

let fixture;
let models;
let tenants;
let provider;
let authRoutes;
let deviceRoutes;
let ipCounter = 0;
let savedDataDir;
let savedAppUrl;

function makeReq(overrides = {}) {
  ipCounter += 1;
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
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

function deviceTokenFromMail() {
  const { calls } = mailer.sendDeviceLoginEmail.mock;
  const url = calls[calls.length - 1][1];
  return new URL(url);
}

beforeAll(async () => {
  savedDataDir = process.env.DATA_DIR;
  savedAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'http://watchlist.test';
  fixture = await setupMetaDb();
  process.env.DATA_DIR = fixture.dataDir;
  ({ models } = fixture.meta);
  tenants = configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  provider = new AuthProvider();
  provider.configure();
  const authCaptured = makeRouter();
  provider.addRoutes(authCaptured.router);
  authRoutes = authCaptured.routesByMethod;
  const deviceCaptured = makeRouter();
  mountDeviceRoutes(deviceCaptured.router, { authProvider: provider });
  deviceRoutes = deviceCaptured.routesByMethod;
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
});

beforeEach(() => {
  mailer.sendDeviceLoginEmail.mockClear();
  mailer.sendDeviceApprovedNoticeEmail.mockClear();
  mailer.sendLoginNotificationEmail.mockClear();
});

describe('POST /device/login-start (flow A)', () => {
  it('creates a pending device login with activation + QR URLs', async () => {
    const res = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Living Room Roku', clientType: 'roku' },
    }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.deviceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(res.body.userCode).toHaveLength(8);
    expect(res.body.activationUrl).toBe(
      `http://watchlist.test/activate/${res.body.userCode}`,
    );
    expect(res.body.qrUrl).toBe(`/api/device/${res.body.userCode}/qrcode.png`);
    expect(res.body.pollIntervalSec).toBe(5);
    const row = await models.DeviceLogin.findByPk(res.body.deviceId);
    expect(row.status).toBe('pending');
    expect(row.device_name).toBe('Living Room Roku');
    expect(row.client_type).toBe('roku');
  });
});

describe('flow A end-to-end', () => {
  it('start → approve → poll returns token that authenticates', async () => {
    const account = await models.Account.create({
      email: `flow-a-${Date.now()}@example.com`,
      email_verified_at: new Date(),
    });
    await tenants.forAccount(account.id);

    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Den TV', clientType: 'androidtv' },
    }), startRes);
    const { deviceId, userCode } = startRes.body;

    const approveRes = makeRes();
    await callRoute(deviceRoutes.post['/device/:userCode/approve'], accountReq(account, {
      params: { userCode },
    }), approveRes);
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body).toEqual({ ok: true, status: 'approved' });

    const pollRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId, userCode },
    }), pollRes);
    expect(pollRes.statusCode).toBe(200);
    expect(pollRes.body.status).toBe('approved');
    expect(pollRes.body.token).toMatch(/^wl_/);
    expect(pollRes.body.accountId).toBe(account.id);

    // Second poll is terminal (single-use redemption).
    const poll2 = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId, userCode },
    }), poll2);
    expect(poll2.statusCode).toBe(410);

    // Bearer authenticates requireLogin.
    const meRes = makeRes();
    await callRoute(authRoutes.get['/auth/me'], makeReq({
      headers: { authorization: `Bearer ${pollRes.body.token}` },
    }), meRes);
    expect(meRes.statusCode).toBe(200);
    expect(meRes.body.id).toBe(account.id);
  });
});

describe('flow B end-to-end', () => {
  it('request → link creates account → approve → poll token', async () => {
    const email = `flow-b-new-${Date.now()}@example.com`;
    const reqRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-request'], makeReq({
      body: { email, deviceName: 'Bedroom Shield', clientType: 'androidtv' },
    }), reqRes);
    expect(reqRes.statusCode).toBe(202);
    expect(mailer.sendDeviceLoginEmail).toHaveBeenCalledTimes(1);
    const { deviceId, userCode } = reqRes.body;

    const linkUrl = deviceTokenFromMail();
    expect(linkUrl.searchParams.get('next')).toBe(`/activate/${userCode}`);
    const raw = linkUrl.searchParams.get('token');

    expect(await models.Account.findOne({ where: { email } })).toBeNull();

    const redeemRes = makeRes();
    await callRoute(authRoutes.get['/auth/link'], makeReq({
      query: { token: raw, next: `/activate/${userCode}` },
    }), redeemRes);
    expect(redeemRes.redirectedTo).toBe(`/activate/${userCode}`);

    const account = await models.Account.findOne({ where: { email } });
    expect(account).not.toBeNull();
    expect(account.email_verified_at).not.toBeNull();
    expect(account.role).toBe('user');

    const approveRes = makeRes();
    await callRoute(deviceRoutes.post['/device/:userCode/approve'], accountReq(account, {
      params: { userCode },
    }), approveRes);
    expect(approveRes.statusCode).toBe(200);

    const pollRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId, userCode },
    }), pollRes);
    expect(pollRes.body.token).toMatch(/^wl_/);
    expect(pollRes.body.accountId).toBe(account.id);
  });

  it('existing email does not create a duplicate account', async () => {
    const email = `flow-b-existing-${Date.now()}@example.com`;
    const account = await models.Account.create({
      email,
      email_verified_at: new Date(),
      display_name: 'Existing',
    });

    const reqRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-request'], makeReq({
      body: { email, deviceName: 'Kitchen', clientType: 'roku' },
    }), reqRes);
    const { userCode } = reqRes.body;
    const raw = deviceTokenFromMail().searchParams.get('token');

    const redeemRes = makeRes();
    await callRoute(authRoutes.get['/auth/link'], makeReq({
      query: { token: raw, next: `/activate/${userCode}` },
    }), redeemRes);
    expect(redeemRes.redirectedTo).toBe(`/activate/${userCode}`);

    const count = await models.Account.count({ where: { email } });
    expect(count).toBe(1);
    const refreshed = await models.Account.findByPk(account.id);
    expect(refreshed.display_name).toBe('Existing');
  });

  it('always returns 202 for malformed email without sending mail', async () => {
    const res = makeRes();
    await callRoute(deviceRoutes.post['/device/login-request'], makeReq({
      body: { email: 'not-an-email', deviceName: 'X' },
    }), res);
    expect(res.statusCode).toBe(202);
    expect(res.body.deviceId).toBeTruthy();
    expect(mailer.sendDeviceLoginEmail).not.toHaveBeenCalled();
  });
});

describe('deny / expiry / wrong pair', () => {
  it('deny → poll returns 410 denied', async () => {
    const account = await models.Account.create({
      email: `deny-${Date.now()}@example.com`,
    });
    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Nope', clientType: 'web' },
    }), startRes);
    const { deviceId, userCode } = startRes.body;

    const denyRes = makeRes();
    await callRoute(deviceRoutes.post['/device/:userCode/deny'], accountReq(account, {
      params: { userCode },
    }), denyRes);
    expect(denyRes.body.status).toBe('denied');

    const pollRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId, userCode },
    }), pollRes);
    expect(pollRes.statusCode).toBe(410);
    expect(pollRes.body.status).toBe('denied');
  });

  it('expired pending → poll returns 410', async () => {
    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Old', clientType: 'other' },
    }), startRes);
    const { deviceId, userCode } = startRes.body;
    await models.DeviceLogin.update(
      { expires_at: new Date(Date.now() - 1000) },
      { where: { id: deviceId } },
    );

    const pollRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId, userCode },
    }), pollRes);
    expect(pollRes.statusCode).toBe(410);
    expect(pollRes.body.status).toBe('expired');
  });

  it('wrong deviceId/userCode pair → 404', async () => {
    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Pair', clientType: 'web' },
    }), startRes);

    const pollRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-poll'], makeReq({
      body: { deviceId: startRes.body.deviceId, userCode: 'ZZZZZZZZ' },
    }), pollRes);
    expect(pollRes.statusCode).toBe(404);
  });
});

describe('QR endpoint', () => {
  it('returns image/png that decodes to the activation URL', async () => {
    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'QR', clientType: 'appletv' },
    }), startRes);
    const { userCode } = startRes.body;

    const qrRes = makeRes();
    await callRoute(deviceRoutes.get['/device/:userCode/qrcode.png'], makeReq({
      params: { userCode },
    }), qrRes);
    expect(qrRes.statusCode).toBe(200);
    expect(qrRes.headers['Content-Type']).toBe('image/png');
    expect(Buffer.isBuffer(qrRes.body) || qrRes.body instanceof Uint8Array).toBe(true);

    // Round-trip: regenerate expected PNG content from the same URL and
    // confirm the response is a non-empty PNG (signature + size).
    const expectedUrl = `http://watchlist.test/activate/${userCode}`;
    const expected = await QRCode.toBuffer(expectedUrl, { type: 'png', width: 320, margin: 2 });
    expect(Buffer.from(qrRes.body).equals(expected)).toBe(true);
  });
});

describe('DELETE /tokens/current', () => {
  it('revokes the bearer and blocks the next request', async () => {
    const account = await models.Account.create({
      email: `revoke-current-${Date.now()}@example.com`,
    });
    const raw = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id,
      token_hash: sha256Hex(raw),
      label: 'tv',
    });

    const revokeRes = makeRes();
    await callRoute(authRoutes.delete['/tokens/current'], makeReq({
      headers: { authorization: `Bearer ${raw}` },
      session: {
        regenerate(cb) { cb(); },
        destroy(cb) { cb(); },
      },
    }), revokeRes);
    expect(revokeRes.statusCode).toBe(204);

    const meRes = makeRes();
    await callRoute(authRoutes.get['/auth/me'], makeReq({
      headers: { authorization: `Bearer ${raw}` },
    }), meRes);
    expect(meRes.statusCode).toBe(401);
  });
});

describe('rate limits', () => {
  it('login-request per-email trips after the DEVICE_REQUEST_EMAIL budget', async () => {
    const email = `rate-email-${Date.now()}@example.com`;
    const { max } = POLICIES.DEVICE_REQUEST_EMAIL;
    for (let i = 0; i < max; i += 1) {
      const res = makeRes();
      // eslint-disable-next-line no-await-in-loop
      await callRoute(deviceRoutes.post['/device/login-request'], makeReq({
        body: { email, deviceName: `D${i}` },
        ip: `203.0.113.${i + 1}`,
      }), res);
      expect(res.statusCode).toBe(202);
    }
    const limited = makeRes();
    await callRoute(deviceRoutes.post['/device/login-request'], makeReq({
      body: { email, deviceName: 'Over' },
      ip: '203.0.113.200',
    }), limited);
    expect(limited.statusCode).toBe(429);
  });
});

describe('GET /device/:userCode', () => {
  it('returns pending device details for an authenticated account', async () => {
    const account = await models.Account.create({
      email: `get-device-${Date.now()}@example.com`,
    });
    const startRes = makeRes();
    await callRoute(deviceRoutes.post['/device/login-start'], makeReq({
      body: { deviceName: 'Detail TV', clientType: 'roku' },
    }), startRes);

    const getRes = makeRes();
    await callRoute(deviceRoutes.get['/device/:userCode'], accountReq(account, {
      params: { userCode: startRes.body.userCode },
    }), getRes);
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).toMatchObject({
      userCode: startRes.body.userCode,
      deviceName: 'Detail TV',
      clientType: 'roku',
      status: 'pending',
    });
  });
});

describe('DEVICE_LOGIN_TTL_MS', () => {
  it('is 15 minutes', () => {
    expect(DEVICE_LOGIN_TTL_MS).toBe(15 * 60 * 1000);
  });
});
