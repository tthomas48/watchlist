const debug = require('debug')('watchlist:atproto:state');
const { metaDb } = require('../meta_db');

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function createOAuthStateStore() {
  return {
    async set(key, internalState) {
      const { AtprotoOAuthState } = metaDb().models;
      const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS);
      const value = JSON.stringify(internalState);
      const existing = await AtprotoOAuthState.findOne({ where: { key } });
      if (existing) await existing.update({ value, expires_at: expiresAt });
      else await AtprotoOAuthState.create({ key, value, expires_at: expiresAt });
    },
    async get(key) {
      const { AtprotoOAuthState } = metaDb().models;
      const row = await AtprotoOAuthState.findOne({ where: { key } });
      if (!row) return undefined;
      if (row.expires_at.getTime() <= Date.now()) {
        await row.destroy().catch((e) => debug(`state cleanup failed: ${e.message}`));
        return undefined;
      }
      try {
        return JSON.parse(row.value);
      } catch {
        return undefined;
      }
    },
    async del(key) {
      const { AtprotoOAuthState } = metaDb().models;
      await AtprotoOAuthState.destroy({ where: { key } });
    },
  };
}

module.exports = {
  OAUTH_STATE_TTL_MS,
  createOAuthStateStore,
};
