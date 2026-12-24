const debug = require('debug')('watchlist:api');
const fs = require('fs');
const path = require('path');
const { PassThrough } = require('stream');
const { pipeline } = require('stream/promises');
const axios = require('axios');
const Sentry = require('@sentry/node');
const posterHelper = require('../poster_helper');
const {
  traktPosterDiskPath,
  normalizeTraktPosterMediaType,
  parseTraktIdParam,
} = require('../poster_trakt_cache');
const posterServe = require('../poster_serve');

const {
  serveWatchablePoster,
  localPosterIsDefaultPlaceholder,
  defaultPosterImagePath,
} = posterServe;

/**
 * Poster/image routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object, traktClient: object, traktPosterLimiter: Function }} deps
 */
function mountPosterRoutes(apiRouter, deps) {
  const { authProvider, traktClient, traktPosterLimiter } = deps;

  // Trakt-backed poster backfill: an uncached attacker-chosen trakt_id
  // hits the shared app-level key, so this surface carries the same
  // per-account Trakt sub-budget as search and episode checks (phase
  // 4 §1 — the 600/min API budget alone would not protect the key).
  apiRouter.get(
    '/img/trakt/:media_type/:trakt_id',
    authProvider.requireLogin,
    traktPosterLimiter,
    async (req, res) => {
      const traktPath = traktPosterDiskPath(req.params.media_type, req.params.trakt_id);
      try {
        if (!traktPath) {
          await pipeline(fs.createReadStream(defaultPosterImagePath), res);
          return;
        }
        if (fs.existsSync(traktPath) && !localPosterIsDefaultPlaceholder(traktPath)) {
          await pipeline(fs.createReadStream(traktPath), res);
          return;
        }

        const idNum = Number(parseTraktIdParam(req.params.trakt_id));
        const type = normalizeTraktPosterMediaType(req.params.media_type);

        const minimal = {
          type,
          [type]: { ids: { trakt: idNum } },
        };

        let posterUrl = await posterHelper.posterUrlForCandidate(traktClient, minimal);
        if (!posterUrl) {
          const sresInner = await traktClient.searchByTraktId(type, idNum);
          if (sresInner.length > 0) {
            // Copy, never mutate: the app client coalesces concurrent
            // fetches, so the returned object may be shared.
            const { ids } = sresInner[0][type];
            const images = await traktClient.getImages({ ...ids, type });
            posterUrl = posterHelper.normalizePosterValue(images?.poster);
          }
        }

        if (posterUrl) {
          const response = await axios({
            method: 'get',
            url: posterUrl,
            responseType: 'stream',
          });
          const traktDir = path.dirname(traktPath);
          if (!fs.existsSync(traktDir)) {
            fs.mkdirSync(traktDir, { recursive: true });
          }
          await pipeline(response.data, fs.createWriteStream(traktPath));
          await pipeline(fs.createReadStream(traktPath), res);
          return;
        }

        await pipeline(fs.createReadStream(defaultPosterImagePath), res);
      } catch (e) {
        Sentry.captureException(e);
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
    },
  );

  apiRouter.get('/img/:watchable_id', authProvider.requireLogin, async (req, res) => {
    // Numeric-only: the id becomes a filesystem path segment, so it must
    // never contain traversal characters. Invalid ids fall through to the
    // placeholder (matching legacy behavior for garbage ids).
    const watchableId = Math.trunc(Number(req.params.watchable_id));
    if (!Number.isFinite(watchableId) || watchableId <= 0) {
      await posterServe.serveWatchablePoster(res, {
        models: req.models,
        watchableId: -1,
        accountId: req.account.id,
      });
      return;
    }
    await serveWatchablePoster(res, {
      models: req.models,
      watchableId,
      traktClient,
      accountId: req.account.id,
    });
  });

  apiRouter.post('/img/:watchable_id', authProvider.requireLogin, async (req, res) => {
    try {
      const watchableId = Math.trunc(Number(req.params.watchable_id));
      if (!Number.isFinite(watchableId) || watchableId <= 0) {
        res.status(400).json({ message: 'watchable id must be a positive integer' });
        return;
      }
      const { imageUrl } = req.body;
      const imagePath = posterServe.ensureLocalImageDir(req.account.id);
      const fileName = `${watchableId}.jpg`;
      const fullPath = path.join(imagePath, fileName);
      debug(`Downloading ${imageUrl} to ${fullPath}`);

      const writeFile = async (input) => {
        try {
          if (!fs.existsSync(imagePath)) {
            fs.mkdirSync(imagePath, { recursive: true });
          }
          const combined = PassThrough();
          combined.pipe(fs.createWriteStream(fullPath));
          // combined.pipe(res);
          await input.pipe(combined);
        } catch (e) {
          debug(e);
          Sentry.captureException(e);
        }
      };

      const response = await axios({
        method: 'get',
        url: imageUrl,
        responseType: 'stream',
      });
      await writeFile(response.data);
      res.json({});
    } catch (e) {
      debug(e);
      Sentry.captureException(e);
      res.status(502).json({ message: 'poster download failed' });
    }
  });
}

module.exports = mountPosterRoutes;
