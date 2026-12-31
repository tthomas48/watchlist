const crypto = require('crypto');
const debug = require('debug')('watchlist:passkeys');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
// Subpath export is valid; eslint's resolver doesn't see package "exports".
// eslint-disable-next-line import/no-unresolved
const { isoBase64URL } = require('@simplewebauthn/server/helpers');
const { metaDb } = require('../meta_db');
const mailer = require('./mailer');
const { getAppName } = require('../app_name');

const CHALLENGE_TTL_MS = 120 * 1000;

/**
 * @param {string|null} raw
 * @returns {string[]|undefined}
 */
function parseTransports(raw) {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Relying-party id: WEBAUTHN_RP_ID, else hostname of APP_URL / OAUTH_HOST.
 * @returns {string}
 */
function rpId() {
  if (process.env.WEBAUTHN_RP_ID) {
    return String(process.env.WEBAUTHN_RP_ID).trim();
  }
  try {
    const base = process.env.APP_URL
      || process.env.OAUTH_HOST
      || `http://localhost:${process.env.PORT || 8000}`;
    return new URL(base).hostname;
  } catch {
    return 'localhost';
  }
}

/**
 * @returns {string}
 */
function rpName() {
  const configured = process.env.WEBAUTHN_RP_NAME || getAppName();
  return String(configured || 'Watchlist').trim() || 'Watchlist';
}

/**
 * Expected WebAuthn origin (scheme + host[+port], no trailing slash).
 * @returns {string}
 */
function expectedOrigin() {
  const raw = process.env.APP_URL
    || process.env.OAUTH_HOST
    || `http://localhost:${process.env.PORT || 8000}`;
  return raw.replace(/\/$/, '');
}

/**
 * @param {import('express').Request} req
 * @param {'register'|'login'} purpose
 * @param {string} challenge
 */
function storeChallenge(req, purpose, challenge) {
  req.session.webauthn = {
    challenge,
    purpose,
    exp: Date.now() + CHALLENGE_TTL_MS,
  };
}

/**
 * @param {import('express').Request} req
 * @param {'register'|'login'} purpose
 * @returns {string|null}
 */
function takeChallenge(req, purpose) {
  const slot = req.session?.webauthn;
  req.session.webauthn = undefined;
  if (!slot || slot.purpose !== purpose) {
    return null;
  }
  if (Date.now() > slot.exp) {
    return null;
  }
  return slot.challenge || null;
}

/**
 * @param {object} row Passkey
 * @returns {{ id: string, transports?: string[] }}
 */
function toCredentialDescriptor(row) {
  const descriptor = { id: row.credential_id };
  const transports = parseTransports(row.transports);
  if (transports) {
    descriptor.transports = transports;
  }
  return descriptor;
}

/**
 * @param {object} row
 */
function serializePasskey(row) {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastUsedAt: row.last_used_at,
    deviceType: row.device_type,
    backedUp: Boolean(row.backed_up),
  };
}

/**
 * Active (non-revoked) passkeys for an account.
 * @param {number} accountId
 */
async function listActivePasskeys(accountId) {
  return metaDb().models.Passkey.findAll({
    where: { account_id: accountId, revoked_at: null },
    order: [['createdAt', 'DESC']],
  });
}

/**
 * @param {number} accountId
 * @returns {Promise<number>}
 */
async function countActivePasskeys(accountId) {
  return metaDb().models.Passkey.count({
    where: { account_id: accountId, revoked_at: null },
  });
}

/**
 * @param {object} account
 * @param {import('express').Request} req
 */
async function registrationOptions(account, req) {
  const existing = await listActivePasskeys(account.id);
  const options = await generateRegistrationOptions({
    rpName: rpName(),
    rpID: rpId(),
    userName: account.email,
    userDisplayName: account.display_name || account.email,
    // Uint8Array user handle — stable per account for resident keys.
    userID: Uint8Array.from(Buffer.from(`wl-account-${account.id}`)),
    attestationType: 'none',
    excludeCredentials: existing.map(toCredentialDescriptor),
    authenticatorSelection: {
      residentKey: 'required',
      userVerification: 'preferred',
    },
  });
  storeChallenge(req, 'register', options.challenge);
  return options;
}

/**
 * @param {object} account
 * @param {import('express').Request} req
 * @param {{ name?: string, credential: object }} body
 */
async function verifyRegistration(account, req, body) {
  const expectedChallenge = takeChallenge(req, 'register');
  if (!expectedChallenge) {
    const err = new Error('registration challenge missing or expired');
    err.status = 400;
    throw err;
  }
  const credential = body?.credential;
  if (!credential) {
    const err = new Error('credential is required');
    err.status = 400;
    throw err;
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpId(),
      requireUserVerification: false,
    });
  } catch (e) {
    debug(`registration verify failed: ${e.message}`);
    const err = new Error('passkey registration failed');
    err.status = 400;
    throw err;
  }

  const { verified, registrationInfo } = verification;
  if (!verified || !registrationInfo) {
    const err = new Error('passkey registration failed');
    err.status = 400;
    throw err;
  }

  const {
    credential: cred,
    credentialDeviceType,
    credentialBackedUp,
  } = registrationInfo;

  const name = String(body?.name || '').trim().slice(0, 64)
    || `Passkey ${new Date().toISOString().slice(0, 10)}`;

  const row = await metaDb().models.Passkey.create({
    id: crypto.randomUUID(),
    account_id: account.id,
    credential_id: cred.id,
    public_key: isoBase64URL.fromBuffer(cred.publicKey),
    counter: cred.counter,
    transports: cred.transports ? JSON.stringify(cred.transports) : null,
    device_type: credentialDeviceType || null,
    backed_up: Boolean(credentialBackedUp),
    name,
  });
  return serializePasskey(row);
}

/**
 * Public login options. Omitting email → discoverable/usernameless.
 * Providing email → allowCredentials for that account (enumeration-safe:
 * empty allowCredentials when unknown).
 * @param {import('express').Request} req
 * @param {string|null} email
 */
async function loginOptions(req, email) {
  let allowCredentials;
  if (email) {
    const account = await metaDb().models.Account.findOne({ where: { email } });
    if (account && account.status === 'active') {
      const existing = await listActivePasskeys(account.id);
      allowCredentials = existing.map(toCredentialDescriptor);
    } else {
      // Identical shape — no oracle for "does this email have passkeys".
      allowCredentials = [];
    }
  }

  const options = await generateAuthenticationOptions({
    rpID: rpId(),
    userVerification: 'preferred',
    allowCredentials,
  });
  storeChallenge(req, 'login', options.challenge);
  return options;
}

/**
 * @param {import('express').Request} req
 * @param {object} credential browser assertion
 * @returns {Promise<object>} Account row
 */
async function verifyLogin(req, credential) {
  const expectedChallenge = takeChallenge(req, 'login');
  if (!expectedChallenge) {
    const err = new Error('login challenge missing or expired');
    err.status = 400;
    throw err;
  }
  if (!credential?.id) {
    const err = new Error('credential is required');
    err.status = 400;
    throw err;
  }

  const row = await metaDb().models.Passkey.findOne({
    where: { credential_id: credential.id, revoked_at: null },
  });
  if (!row) {
    const err = new Error('passkey not recognized');
    err.status = 401;
    throw err;
  }

  const account = await metaDb().models.Account.findByPk(row.account_id);
  if (!account || account.status === 'disabled') {
    const err = new Error('passkey not recognized');
    err.status = 401;
    throw err;
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpId(),
      credential: {
        id: row.credential_id,
        publicKey: isoBase64URL.toBuffer(row.public_key),
        counter: Number(row.counter),
        transports: parseTransports(row.transports),
      },
      requireUserVerification: false,
    });
  } catch (e) {
    debug(`login verify failed: ${e.message}`);
    const err = new Error('passkey login failed');
    err.status = 401;
    throw err;
  }

  const { verified, authenticationInfo } = verification;
  if (!verified || !authenticationInfo) {
    const err = new Error('passkey login failed');
    err.status = 401;
    throw err;
  }

  // Counter regression → possible cloned authenticator: revoke + notify.
  if (authenticationInfo.newCounter <= Number(row.counter)
      && Number(row.counter) > 0) {
    await row.update({ revoked_at: new Date() });
    mailer.sendPasskeyRevokedEmail(account, row.name).catch((e) => {
      debug(`passkey-revoked notice failed: ${e.message}`);
    });
    const err = new Error('passkey revoked due to counter anomaly');
    err.status = 401;
    throw err;
  }

  await row.update({
    counter: authenticationInfo.newCounter,
    last_used_at: new Date(),
  });
  return account;
}

/**
 * Soft-revoke a passkey owned by the account.
 * @param {object} account
 * @param {string} passkeyId
 * @returns {Promise<{ ok: boolean, lastPasskey?: boolean }>}
 */
async function revokePasskey(account, passkeyId) {
  const row = await metaDb().models.Passkey.findOne({
    where: {
      id: passkeyId,
      account_id: account.id,
      revoked_at: null,
    },
  });
  if (!row) {
    return { ok: false };
  }
  await row.update({ revoked_at: new Date() });
  const remaining = await countActivePasskeys(account.id);
  return { ok: true, lastPasskey: remaining === 0 };
}

module.exports = {
  CHALLENGE_TTL_MS,
  rpId,
  rpName,
  expectedOrigin,
  registrationOptions,
  verifyRegistration,
  loginOptions,
  verifyLogin,
  listActivePasskeys,
  countActivePasskeys,
  revokePasskey,
  serializePasskey,
};
