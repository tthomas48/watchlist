const path = require('path');

/**
 * Data layout helpers (docs/multitenant/OVERVIEW.md).
 *
 *   ${DATA_DIR}/meta.sqlite                          control plane
 *   ${DATA_DIR}/img/trakt/...                        shared poster cache
 *   ${DATA_DIR}/tenants/{accountId}/watchlist.sqlite domain DB
 *   ${DATA_DIR}/tenants/{accountId}/img/{local,people}/ per-user content
 */

function dataDir() {
  return process.env.DATA_DIR || 'data';
}

function metaDbPath() {
  return path.join(dataDir(), 'meta.sqlite');
}

function tenantDir(accountId) {
  return path.join(dataDir(), 'tenants', String(accountId));
}

function tenantDbPath(accountId) {
  return path.join(tenantDir(accountId), 'watchlist.sqlite');
}

function tenantLocalImgDir(accountId) {
  return path.join(tenantDir(accountId), 'img', 'local');
}

function tenantPeopleImgDir(accountId) {
  return path.join(tenantDir(accountId), 'img', 'people');
}

/**
 * Trakt-keyed posters are identical for every user (content-addressed by
 * trakt id) — one shared cache directory saves bandwidth and disk.
 */
function traktImgDir() {
  return path.join(dataDir(), 'img', 'trakt');
}

module.exports = {
  dataDir,
  metaDbPath,
  tenantDir,
  tenantDbPath,
  tenantLocalImgDir,
  tenantPeopleImgDir,
  traktImgDir,
};
