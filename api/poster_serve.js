const debug = require('debug')('watchlist:poster');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const axios = require('axios');
const Sentry = require('@sentry/node');
const { posterUrlForCandidate, normalizePosterValue } = require('./poster_helper');
const { traktPosterDiskPath } = require('./poster_trakt_cache');
const paths = require('./paths');

const defaultPosterImagePath = path.join(__dirname, '../images/movie.jpg');
let cachedDefaultPosterSha256 = null;
// Test seam: force the local-poster directory regardless of account.
let localImageDirOverride = null;

function sha256FileSync(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function localPosterIsDefaultPlaceholder(localPath) {
  if (!fs.existsSync(localPath) || !fs.existsSync(defaultPosterImagePath)) {
    return false;
  }
  const stLocal = fs.statSync(localPath);
  const stDef = fs.statSync(defaultPosterImagePath);
  if (stLocal.size !== stDef.size) {
    return false;
  }
  if (cachedDefaultPosterSha256 === null) {
    cachedDefaultPosterSha256 = sha256FileSync(defaultPosterImagePath);
  }
  return sha256FileSync(localPath) === cachedDefaultPosterSha256;
}

/**
 * Per-account local-poster directory (${DATA_DIR}/tenants/{accountId}/img/local).
 * @param {number|string} accountId
 */
function localImageDir(accountId) {
  if (localImageDirOverride) {
    return localImageDirOverride;
  }
  return paths.tenantLocalImgDir(accountId);
}

/**
 * Test seam: force the local-poster directory regardless of account.
 * @param {string|null} dir
 */
function setLocalImageDir(dir) {
  localImageDirOverride = dir;
}

function ensureLocalImageDir(accountId) {
  const dir = localImageDir(accountId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function localPosterPath(watchableId, accountId) {
  return path.join(localImageDir(accountId), `${watchableId}.jpg`);
}

/**
 * Download a remote poster URL into the account's local cache and mirror to
 * the shared trakt cache when possible.
 * @param {{ id: string|number, media_type?: string, trakt_id?: string|number }} watchable
 * @param {string} url
 * @param {number|string} accountId
 * @returns {Promise<string>} Absolute path of the local JPEG
 */
async function downloadPosterToLocal(watchable, url, accountId) {
  ensureLocalImageDir(accountId);
  const fullPath = localPosterPath(watchable.id, accountId);
  const response = await axios({ method: 'get', url, responseType: 'stream' });
  await pipeline(response.data, fs.createWriteStream(fullPath));
  const traktPath = traktPosterDiskPath(watchable.media_type, watchable.trakt_id);
  if (traktPath) {
    const traktDir = path.dirname(traktPath);
    if (!fs.existsSync(traktDir)) {
      fs.mkdirSync(traktDir, { recursive: true });
    }
    await fs.promises.copyFile(fullPath, traktPath);
  }
  return fullPath;
}

async function streamDefaultPoster(res, watchableId, accountId) {
  ensureLocalImageDir(accountId);
  const fullPath = localPosterPath(watchableId, accountId);
  await pipeline(fs.createReadStream(defaultPosterImagePath), fs.createWriteStream(fullPath));
  await pipeline(fs.createReadStream(fullPath), res);
}

/**
 * @param {import('express').Response} res
 * @param {object} opts
 * @param {object} opts.models tenant models
 * @param {string|number} opts.watchableId
 * @param {import('./traktclient')|null} [opts.traktClient]
 * @param {object|null} [opts.account] Account row (control plane); its
 *   transitional trakt token enables remote poster fetches
 * @param {number|string|null} [opts.accountId] account id when no Account
 *   row is at hand (open vote-join poster route)
 */
async function serveWatchablePoster(res, {
  models,
  watchableId,
  traktClient = null,
  account = null,
  accountId = null,
}) {
  const ownerId = accountId ?? account?.id;
  const traktToken = account?.trakt_access_token;
  const fullPath = localPosterPath(watchableId, ownerId);
  try {
    if (fs.existsSync(fullPath) && !localPosterIsDefaultPlaceholder(fullPath)) {
      await pipeline(fs.createReadStream(fullPath), res);
      return;
    }

    const watchable = await models.Watchable.findOne({
      where: { id: watchableId },
    });
    debug(watchable);
    if (!watchable) {
      await pipeline(fs.createReadStream(defaultPosterImagePath), res);
      return;
    }

    const traktDisk = traktPosterDiskPath(watchable.media_type, watchable.trakt_id);
    if (traktDisk && fs.existsSync(traktDisk) && !localPosterIsDefaultPlaceholder(traktDisk)) {
      ensureLocalImageDir(ownerId);
      await fs.promises.copyFile(traktDisk, fullPath);
      await pipeline(fs.createReadStream(fullPath), res);
      return;
    }

    if (!traktClient || !traktToken) {
      await streamDefaultPoster(res, watchableId, ownerId);
      return;
    }

    await traktClient.importToken(traktToken);

    let posterUrl = watchable.image ? normalizePosterValue(watchable.image) : null;
    if (!posterUrl && watchable.trakt_id && watchable.media_type) {
      const minimal = {
        type: watchable.media_type,
        [watchable.media_type]: { ids: { trakt: Number(watchable.trakt_id) } },
      };
      posterUrl = await posterUrlForCandidate(traktClient, minimal);
    }

    if (posterUrl) {
      await downloadPosterToLocal(watchable, posterUrl, ownerId);
      await pipeline(fs.createReadStream(fullPath), res);
      return;
    }

    await streamDefaultPoster(res, watchableId, ownerId);
  } catch (e) {
    Sentry.captureException(e);
    debug(e);
    try {
      if (!res.headersSent) {
        await pipeline(fs.createReadStream(defaultPosterImagePath), res);
      }
    } catch (e2) {
      debug(e2);
      if (!res.headersSent) {
        res.status(500).end();
      }
    }
  }
}

module.exports = {
  serveWatchablePoster,
  downloadPosterToLocal,
  localPosterIsDefaultPlaceholder,
  localPosterPath,
  localImageDir,
  ensureLocalImageDir,
  setLocalImageDir,
  defaultPosterImagePath,
};
