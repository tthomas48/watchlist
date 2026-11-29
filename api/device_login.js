const crypto = require('crypto');
const { Op } = require('sequelize');
const debug = require('debug')('watchlist:device');
const { metaDb } = require('./meta_db');
const { generateSessionCode } = require('./session_codes');
const {
  sha256Hex,
  generateApiToken,
  generateLinkToken,
} = require('./auth/account_tokens');
const mailer = require('./auth/mailer');

const DEVICE_LOGIN_TTL_MS = 15 * 60 * 1000;
const POLL_INTERVAL_SEC = 5;
const USER_CODE_LENGTH = 8;
const DEVICE_NAME_MAX = 64;
const CLIENT_TYPES = new Set(['androidtv', 'roku', 'appletv', 'web', 'other']);

const STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  DENIED: 'denied',
  EXPIRED: 'expired',
};

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeDeviceName(raw) {
  return String(raw || '').trim().slice(0, DEVICE_NAME_MAX) || 'Device';
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeClientType(raw) {
  const value = String(raw || '').trim().toLowerCase();
  return CLIENT_TYPES.has(value) ? value : 'other';
}

/**
 * @param {string} userCode
 * @returns {string}
 */
function activationUrlFor(userCode) {
  return `${mailer.appUrl()}/activate/${userCode}`;
}

/**
 * @param {string} userCode
 * @returns {string}
 */
function qrUrlFor(userCode) {
  return `/api/device/${userCode}/qrcode.png`;
}

/**
 * Poll payload shared by login-start and login-request.
 * @param {object} row DeviceLogin
 * @param {{ includeActivation?: boolean }} [opts]
 */
function pollPayload(row, { includeActivation = false } = {}) {
  const payload = {
    deviceId: row.id,
    userCode: row.user_code,
    pollIntervalSec: POLL_INTERVAL_SEC,
    expiresAt: row.expires_at,
  };
  if (includeActivation) {
    payload.activationUrl = activationUrlFor(row.user_code);
    payload.qrUrl = qrUrlFor(row.user_code);
  }
  return payload;
}

/**
 * Lazy expire pending rows past expires_at (VoteCodeIndex pattern).
 * @param {object} row
 * @returns {Promise<object>}
 */
async function ensureFresh(row) {
  if (
    row
    && row.status === STATUS.PENDING
    && new Date(row.expires_at) < new Date()
  ) {
    await row.update({ status: STATUS.EXPIRED });
  }
  return row;
}

/**
 * Allocate a unique 8-char user_code (retry on collision).
 * @returns {Promise<string>}
 */
async function allocateUserCode() {
  const { DeviceLogin } = metaDb().models;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const userCode = generateSessionCode(USER_CODE_LENGTH);
    // eslint-disable-next-line no-await-in-loop
    const existing = await DeviceLogin.findOne({ where: { user_code: userCode } });
    if (!existing) {
      return userCode;
    }
  }
  throw new Error('could not allocate a unique device user code');
}

/**
 * Flow A: start a code+QR activation.
 * @param {{ deviceName?: string, clientType?: string }} body
 */
async function startDeviceLogin(body) {
  const { DeviceLogin } = metaDb().models;
  const userCode = await allocateUserCode();
  const row = await DeviceLogin.create({
    id: crypto.randomUUID(),
    user_code: userCode,
    device_name: normalizeDeviceName(body?.deviceName),
    client_type: normalizeClientType(body?.clientType),
    status: STATUS.PENDING,
    expires_at: new Date(Date.now() + DEVICE_LOGIN_TTL_MS),
  });
  return pollPayload(row, { includeActivation: true });
}

/**
 * Flow B: email magic-link activation. Always returns a poll payload when
 * the email is well-formed; callers still respond 202 even when it is not
 * (no enumeration).
 * @param {{ email: string, deviceName?: string, clientType?: string }} opts
 * @returns {Promise<object|null>} poll payload, or null when email invalid
 */
async function requestDeviceLogin({ email, deviceName, clientType }) {
  const { DeviceLogin, EmailToken } = metaDb().models;
  const userCode = await allocateUserCode();
  const row = await DeviceLogin.create({
    id: crypto.randomUUID(),
    user_code: userCode,
    device_name: normalizeDeviceName(deviceName),
    client_type: normalizeClientType(clientType),
    status: STATUS.PENDING,
    email_requested: email,
    expires_at: new Date(Date.now() + DEVICE_LOGIN_TTL_MS),
  });

  const token = generateLinkToken();
  const linkRow = await EmailToken.create({
    account_id: null,
    token_hash: sha256Hex(token),
    type: 'device',
    expires_at: new Date(Date.now() + DEVICE_LOGIN_TTL_MS),
    payload: email,
  });
  await row.update({ link_token_id: linkRow.id });

  const next = `/activate/${userCode}`;
  const linkUrl = `${mailer.appUrl()}/api/auth/link?token=${token}&next=${encodeURIComponent(next)}`;
  mailer.sendDeviceLoginEmail({ email, deviceName: row.device_name }, linkUrl).catch((e) => {
    debug(`device mail send failed for ${email}: ${e.message}`);
  });

  return pollPayload(row);
}

/**
 * @param {string} deviceId
 * @param {string} userCode
 */
async function findMatchingDeviceLogin(deviceId, userCode) {
  if (!deviceId || !userCode) {
    return null;
  }
  const row = await metaDb().models.DeviceLogin.findOne({
    where: { id: String(deviceId), user_code: String(userCode).toUpperCase() },
  });
  return ensureFresh(row);
}

/**
 * Poll for approval. On first successful poll after approve, mint the
 * wl_ token (plaintext returned once; subsequent polls → terminal).
 * @param {{ deviceId: string, userCode: string }} body
 * @returns {Promise<{ kind: 'pending'|'approved'|'terminal', status?: string, payload?: object, httpStatus?: number }>}
 */
async function pollDeviceLogin(body) {
  const row = await findMatchingDeviceLogin(body?.deviceId, body?.userCode);
  if (!row) {
    return { kind: 'terminal', httpStatus: 404, status: 'not_found' };
  }
  if (row.status === STATUS.PENDING) {
    return { kind: 'pending', status: STATUS.PENDING };
  }
  if (row.status === STATUS.DENIED || row.status === STATUS.EXPIRED) {
    return { kind: 'terminal', httpStatus: 410, status: row.status };
  }
  if (row.status === STATUS.APPROVED) {
    if (row.api_token_id) {
      // Token already redeemed by an earlier poll.
      return { kind: 'terminal', httpStatus: 410, status: STATUS.APPROVED };
    }
    const account = await metaDb().models.Account.findByPk(row.account_id);
    if (!account || account.status === 'disabled') {
      return { kind: 'terminal', httpStatus: 410, status: STATUS.EXPIRED };
    }
    const token = generateApiToken();
    const tokenRow = await metaDb().models.ApiToken.create({
      account_id: account.id,
      token_hash: sha256Hex(token),
      label: row.device_name,
    });
    await row.update({ api_token_id: tokenRow.id });
    return {
      kind: 'approved',
      status: STATUS.APPROVED,
      payload: {
        status: STATUS.APPROVED,
        token,
        accountId: account.id,
        displayName: account.display_name || account.email,
      },
    };
  }
  return { kind: 'terminal', httpStatus: 410, status: row.status };
}

/**
 * @param {string} userCode
 */
async function findByUserCode(userCode) {
  if (!userCode) {
    return null;
  }
  const row = await metaDb().models.DeviceLogin.findOne({
    where: { user_code: String(userCode).toUpperCase() },
  });
  return ensureFresh(row);
}

/**
 * Authenticated approve: bind the pending row to the session account.
 * Token is minted on the first successful poll (not here).
 * @param {object} row
 * @param {object} account
 */
async function approveDeviceLogin(row, account) {
  await ensureFresh(row);
  if (!row || row.status !== STATUS.PENDING) {
    return { ok: false, reason: row?.status || 'missing' };
  }
  await row.update({
    status: STATUS.APPROVED,
    account_id: account.id,
    approved_at: new Date(),
  });
  mailer.sendDeviceApprovedNoticeEmail(account, row.device_name).catch((e) => {
    debug(`device-approved notice failed: ${e.message}`);
  });
  return { ok: true };
}

/**
 * @param {object} row
 */
async function denyDeviceLogin(row) {
  await ensureFresh(row);
  if (!row || row.status !== STATUS.PENDING) {
    return { ok: false, reason: row?.status || 'missing' };
  }
  await row.update({ status: STATUS.DENIED });
  return { ok: true };
}

/**
 * After a type=device email link is redeemed: attach the account to the
 * pending DeviceLogin (if still pending) so the activate page knows who
 * owns the flow. Approval is still an explicit click.
 * @param {object} emailTokenRow
 * @param {object} account
 */
async function attachAccountFromDeviceLink(emailTokenRow, account) {
  if (!emailTokenRow?.id) {
    return;
  }
  const row = await metaDb().models.DeviceLogin.findOne({
    where: {
      link_token_id: emailTokenRow.id,
      status: STATUS.PENDING,
      expires_at: { [Op.gt]: new Date() },
    },
  });
  if (!row) {
    return;
  }
  await row.update({ account_id: account.id });
}

/**
 * Serialize a pending device login for the activate page.
 * @param {object} row
 */
function serializeDeviceLogin(row) {
  return {
    userCode: row.user_code,
    deviceName: row.device_name,
    clientType: row.client_type,
    status: row.status,
    expiresAt: row.expires_at,
  };
}

module.exports = {
  DEVICE_LOGIN_TTL_MS,
  POLL_INTERVAL_SEC,
  STATUS,
  normalizeDeviceName,
  normalizeClientType,
  activationUrlFor,
  startDeviceLogin,
  requestDeviceLogin,
  pollDeviceLogin,
  findByUserCode,
  approveDeviceLogin,
  denyDeviceLogin,
  attachAccountFromDeviceLink,
  serializeDeviceLogin,
};
