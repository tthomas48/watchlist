const debug = require('debug')('watchlist:metadb');

/**
 * Process-wide control-plane DB handle. Configured once at server boot
 * (and per-suite in tests); routes that run without an authenticated
 * account (vote-code joins, device activation) read it through this
 * accessor.
 */

let meta = null;

/**
 * @param {{ sequelize: import('sequelize').Sequelize, models: object }} handle
 */
function configureMetaDb(handle) {
  meta = handle;
  return handle;
}

/**
 * @returns {{ sequelize: import('sequelize').Sequelize, models: object }}
 */
function metaDb() {
  if (!meta) {
    throw new Error('meta db not configured — call configureMetaDb() at boot');
  }
  return meta;
}

module.exports = {
  configureMetaDb,
  metaDb,
};

// Referenced in error paths once logging hooks land; keep the namespace.
debug('api/meta_db loaded');
