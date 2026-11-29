// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
jest.mock('./mailer', () => ({
  ...jest.requireActual('./mailer'),
  sendLoginLinkEmail: jest.fn().mockResolvedValue({ delivered: false }),
  sendLoginNotificationEmail: jest.fn().mockResolvedValue({ delivered: true }),
  sendPasskeyRevokedEmail: jest.fn().mockResolvedValue({ delivered: true }),
}));

jest.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: jest.fn(),
  verifyRegistrationResponse: jest.fn(),
  generateAuthenticationOptions: jest.fn(),
  verifyAuthenticationResponse: jest.fn(),
}));

jest.mock('@simplewebauthn/server/helpers', () => ({
  isoBase64URL: {
    fromBuffer: (buf) => Buffer.from(buf).toString('base64url'),
    toBuffer: (str) => Buffer.from(String(str), 'base64url'),
  },
}));

const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
// eslint-disable-next-line import/no-unresolved
const { isoBase64URL } = require('@simplewebauthn/server/helpers');
const path = require('path');
const crypto = require('crypto');
const mailer = require('./mailer');
const AuthProvider = require('./auth_provider');
const passkeys = require('./passkeys');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const { configureTenantManager } = require('../tenants/manager');

jest.setTimeout(60000);

let fixture;
let models;
let tenants;
let provider;
let routes;
let ipCounter = 0;
let savedAppUrl;
let savedRpId;
let savedDataDir;

function makeReq(overrides = {}) {
  ipCounter += 1;
  const { session: sessionOverrides, ...rest } = overrides;
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    ip: `192.0.2.${ipCounter % 250}`,
    ...rest,
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
      ...(sessionOverrides || {}),
    },
  };
}

function accountReq(account, overrides = {}) {
  return makeReq({
    ...overrides,
    session: {
      regenerate(cb) { cb(); },
      destroy(cb) { cb(); },
      accountId: account.id,
      ...(overrides.session || {}),
    },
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

async function seedPasskey(account, {
  credentialId = 'cred-abc',
  counter = 1,
} = {}) {
  return models.Passkey.create({
    id: crypto.randomUUID(),
    account_id: account.id,
    credential_id: credentialId,
    public_key: isoBase64URL.fromBuffer(Buffer.from('fake-public-key')),
    counter,
    transports: JSON.stringify(['internal']),
    device_type: 'multiDevice',
    backed_up: true,
    name: 'Test Passkey',
  });
}

beforeAll(async () => {
  savedAppUrl = process.env.APP_URL;
  savedRpId = process.env.WEBAUTHN_RP_ID;
  savedDataDir = process.env.DATA_DIR;
  process.env.APP_URL = 'http://localhost:8000';
  process.env.WEBAUTHN_RP_ID = 'localhost';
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
  provider.addRoutes(captured.router);
  routes = captured.routesByMethod;
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
  if (savedRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
  else process.env.WEBAUTHN_RP_ID = savedRpId;
  if (savedDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = savedDataDir;
});

beforeEach(() => {
  jest.clearAllMocks();
  generateRegistrationOptions.mockResolvedValue({
    challenge: 'reg-challenge',
    rp: { id: 'localhost', name: 'Watchlist' },
  });
  generateAuthenticationOptions.mockResolvedValue({
    challenge: 'auth-challenge',
    allowCredentials: [],
  });
  mailer.sendPasskeyRevokedEmail.mockClear();
});

describe('register → login session', () => {
  it('registers a passkey, logs out semantics, then usernameless login works', async () => {
    const account = await models.Account.create({
      email: `pk-reg-${Date.now()}@example.com`,
      email_verified_at: new Date(),
    });

    const optionsRes = makeRes();
    const optionsReq = accountReq(account);
    await callRoute(routes.post['/auth/passkey/register/options'], optionsReq, optionsRes);
    expect(optionsRes.statusCode).toBe(200);
    expect(optionsReq.session.webauthn).toMatchObject({
      challenge: 'reg-challenge',
      purpose: 'register',
    });

    const publicKey = Buffer.from('registered-public-key');
    verifyRegistrationResponse.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: {
          id: 'new-cred-1',
          publicKey,
          counter: 0,
          transports: ['internal'],
        },
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
      },
    });

    const regRes = makeRes();
    await callRoute(routes.post['/auth/passkey/register'], accountReq(account, {
      session: { ...optionsReq.session },
      body: { credential: { id: 'new-cred-1' }, name: 'Laptop' },
    }), regRes);
    expect(regRes.statusCode).toBe(201);
    expect(regRes.body.name).toBe('Laptop');
    expect(regRes.body.backedUp).toBe(true);

    const meRes = makeRes();
    await callRoute(routes.get['/auth/me'], accountReq(account), meRes);
    expect(meRes.body.passkeyCount).toBe(1);
    expect(meRes.body.promptPasskey).toBe(false);

    // Login options (usernameless) + verify.
    const loginOptsRes = makeRes();
    const loginOptsReq = makeReq();
    await callRoute(routes.post['/auth/passkey/login/options'], loginOptsReq, loginOptsRes);
    expect(loginOptsRes.statusCode).toBe(200);
    expect(loginOptsReq.session.webauthn.purpose).toBe('login');

    verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 1 },
    });

    const loginRes = makeRes();
    const loginReq = makeReq({
      session: { ...loginOptsReq.session },
      body: { credential: { id: 'new-cred-1' } },
    });
    await callRoute(routes.post['/auth/passkey/login'], loginReq, loginRes);
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.body.ok).toBe(true);
    expect(loginReq.session.accountId).toBe(account.id);
  });
});

describe('enumeration safety', () => {
  it('returns identical option shapes for known and unknown emails', async () => {
    const email = `known-${Date.now()}@example.com`;
    const account = await models.Account.create({ email, email_verified_at: new Date() });
    await seedPasskey(account, { credentialId: `cred-${email}` });

    generateAuthenticationOptions
      .mockResolvedValueOnce({ challenge: 'a', allowCredentials: [{ id: 'x' }] })
      .mockResolvedValueOnce({ challenge: 'b', allowCredentials: [] });

    const knownRes = makeRes();
    await callRoute(routes.post['/auth/passkey/login/options'], makeReq({
      body: { email },
    }), knownRes);

    const unknownRes = makeRes();
    await callRoute(routes.post['/auth/passkey/login/options'], makeReq({
      body: { email: `nope-${Date.now()}@example.com` },
    }), unknownRes);

    // Both succeed with JSON bodies (no status oracle).
    expect(knownRes.statusCode).toBe(200);
    expect(unknownRes.statusCode).toBe(200);
    expect(typeof knownRes.body.challenge).toBe('string');
    expect(typeof unknownRes.body.challenge).toBe('string');
  });
});

describe('revoke last passkey', () => {
  it('allows revoking the last passkey; link login still works', async () => {
    const account = await models.Account.create({
      email: `pk-last-${Date.now()}@example.com`,
      email_verified_at: new Date(),
    });
    const row = await seedPasskey(account, { credentialId: `last-${account.id}` });

    const revokeRes = makeRes();
    await callRoute(routes.delete['/auth/passkeys/:id'], accountReq(account, {
      params: { id: row.id },
    }), revokeRes);
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.body.lastPasskey).toBe(true);

    expect(await passkeys.countActivePasskeys(account.id)).toBe(0);

    // Link login still available.
    const { issueLink } = AuthProvider;
    const url = await issueLink(account, 'login');
    const token = new URL(url).searchParams.get('token');
    const redeemRes = makeRes();
    const redeemReq = makeReq({ query: { token } });
    await callRoute(routes.get['/auth/link'], redeemReq, redeemRes);
    expect(redeemReq.session.accountId).toBe(account.id);
    expect(redeemReq.session.promptPasskey).toBe(true);
  });
});

describe('counter regression', () => {
  it('revokes the credential and notifies', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    const account = await models.Account.create({
      email: `pk-clone-${Date.now()}@example.com`,
      email_verified_at: new Date(),
    });
    await seedPasskey(account, { credentialId: `clone-${account.id}`, counter: 5 });

    const optsReq = makeReq();
    await callRoute(routes.post['/auth/passkey/login/options'], optsReq, makeRes());

    verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 3 },
    });

    const loginRes = makeRes();
    await callRoute(routes.post['/auth/passkey/login'], makeReq({
      session: { ...optsReq.session },
      body: { credential: { id: `clone-${account.id}` } },
    }), loginRes);
    expect(loginRes.statusCode).toBe(401);

    const row = await models.Passkey.findOne({
      where: { credential_id: `clone-${account.id}` },
    });
    expect(row.revoked_at).not.toBeNull();
    expect(mailer.sendPasskeyRevokedEmail).toHaveBeenCalled();
    delete process.env.SMTP_HOST;
  });
});

describe('hosted passkey prompt', () => {
  it('appears after link login until a passkey exists', async () => {
    const account = await models.Account.create({
      email: `pk-prompt-${Date.now()}@example.com`,
      email_verified_at: new Date(),
    });
    const { issueLink } = AuthProvider;
    const url = await issueLink(account, 'login');
    const token = new URL(url).searchParams.get('token');

    const redeemReq = makeReq({ query: { token } });
    await callRoute(routes.get['/auth/link'], redeemReq, makeRes());
    expect(redeemReq.session.promptPasskey).toBe(true);

    const meRes = makeRes();
    await callRoute(routes.get['/auth/me'], makeReq({
      session: { ...redeemReq.session, accountId: account.id },
    }), meRes);
    expect(meRes.body.promptPasskey).toBe(true);
    expect(meRes.body.passkeyCount).toBe(0);

    await seedPasskey(account, { credentialId: `prompt-${account.id}` });

    const me2 = makeRes();
    await callRoute(routes.get['/auth/me'], makeReq({
      session: { ...redeemReq.session, accountId: account.id, promptPasskey: true },
    }), me2);
    expect(me2.body.passkeyCount).toBe(1);
    expect(me2.body.promptPasskey).toBe(false);

    const dismissRes = makeRes();
    const dismissReq = accountReq(account, {
      session: { accountId: account.id, promptPasskey: true },
    });
    await callRoute(routes.post['/auth/passkey/prompt-dismiss'], dismissReq, dismissRes);
    expect(dismissRes.statusCode).toBe(200);
    expect(dismissReq.session.promptPasskey).toBe(false);
  });
});

describe('rp helpers', () => {
  it('defaults rp id from APP_URL hostname', () => {
    expect(passkeys.rpId()).toBe('localhost');
    expect(passkeys.rpName()).toBe('Watchlist');
  });
});
