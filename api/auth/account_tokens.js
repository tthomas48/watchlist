const crypto = require('crypto');

/** @param {string} value @returns {string} hex sha256 */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/** @returns {string} a fresh API bearer token (`wl_…`) */
function generateApiToken() {
  return `wl_${crypto.randomBytes(32).toString('hex')}`;
}

/** @returns {string} a fresh single-use email link token */
function generateLinkToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Resolve an `wl_` bearer token to an active account (control plane).
 * @param {string} rawToken
 * @returns {Promise<{ account: object, tokenRow: object }|null>}
 */
async function findAccountByApiToken(rawToken) {
  // Lazy require: account_tokens is imported by the trakt provider, which
  // the meta_db module graph also reaches.
  // eslint-disable-next-line global-require
  const { metaDb } = require('../meta_db');
  const { models } = metaDb();
  if (!rawToken) {
    return null;
  }
  const row = await models.ApiToken.findOne({
    where: { token_hash: sha256Hex(rawToken), revoked_at: null },
  });
  if (!row) {
    return null;
  }
  const account = await models.Account.findByPk(row.account_id);
  if (!account) {
    return null;
  }
  // Disabled accounts are returned; the caller decides (requireLogin
  // responds 403, the device exchange rejects).
  return { account, tokenRow: row };
}

module.exports = {
  sha256Hex,
  generateApiToken,
  generateLinkToken,
  findAccountByApiToken,
};
