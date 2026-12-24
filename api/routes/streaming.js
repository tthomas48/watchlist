const { fetchShowStreaming } = require('../streaming_availability_client');
const {
  parseUserStreamingAccess,
  filterStreamingOptionsByMode,
  normalizeStreamingFilterMode,
  logCountryMismatch,
} = require('../streaming_options_filter');
const {
  extractRentalOptions,
  refreshWatchableStreamingSnapshot,
  streamingSummaryFromWatchable,
} = require('../streaming_snapshot');
const { loadStreamingManifest } = require('../streaming_manifest');
const {
  getOrCreateUserStreamingAccess,
  parseAccessResponse,
  serializePutBody,
} = require('../streaming_access_service');
const spaceSync = require('../atproto/space_sync');
const { parseBoolQuery } = require('../route_helpers');
const { RECEIVER_KEYS } = require('../../receiver/receiver_keys');

/**
 * Streaming availability/catalog/access routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object, handleError: Function }} deps
 */
function mountStreamingRoutes(apiRouter, deps) {
  const { authProvider, handleError } = deps;

  apiRouter.get('/streaming/availability', authProvider.requireLogin, async (req, res) => {
    try {
      const type = (req.query.type || '').trim();
      if (type !== 'movie' && type !== 'show') {
        res.status(400).json({ message: 'type query must be movie or show' });
        return;
      }
      const imdbRaw = req.query.imdb_id ?? req.query.imdbId;
      const tmdbRaw = req.query.tmdb_id ?? req.query.tmdbId;
      const imdbId = imdbRaw !== undefined && imdbRaw !== null && String(imdbRaw).trim() !== ''
        ? String(imdbRaw).trim()
        : undefined;
      const tmdbId = tmdbRaw !== undefined && tmdbRaw !== null && String(tmdbRaw).trim() !== ''
        ? tmdbRaw
        : undefined;
      if (!imdbId && (tmdbId === undefined || tmdbId === null || String(tmdbId).trim() === '')) {
        res.status(400).json({ message: 'imdb_id or tmdb_id required' });
        return;
      }
      const country = (req.query.country || '').trim() || undefined;
      const includeRentals = parseBoolQuery(req.query.includeRentals, false);
      const mode = normalizeStreamingFilterMode(req.query.mode || 'subscription');
      const raw = await fetchShowStreaming({
        imdbId,
        tmdbId,
        mediaType: type,
        country,
      });
      const accessRow = await getOrCreateUserStreamingAccess(req.models);
      logCountryMismatch(
        accessRow.country,
        process.env.STREAMING_AVAILABILITY_COUNTRY || 'us',
      );
      const access = parseUserStreamingAccess(accessRow);
      const filtered = filterStreamingOptionsByMode(raw, { mode, access, includeRentals });
      res.json(filtered);
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.get('/watchables/:id/rentals', authProvider.requireLogin, async (req, res) => {
    try {
      const watchable = await req.models.Watchable.findOne({
        where: { id: req.params.id },
      });
      if (!watchable) {
        res.status(404).json({ ok: false, reason: 'not_found', message: 'watchable not found' });
        return;
      }
      const mediaType = watchable.media_type === 'show' ? 'show' : 'movie';
      if (!watchable.imdb_id && (watchable.tmdb_id == null || String(watchable.tmdb_id).trim() === '')) {
        res.status(400).json({ ok: false, reason: 'missing_ids', message: 'imdb_id or tmdb_id required' });
        return;
      }
      const accessRow = await getOrCreateUserStreamingAccess(req.models);
      const country = (accessRow.country
        || process.env.STREAMING_AVAILABILITY_COUNTRY
        || 'us').trim().toLowerCase();
      const raw = await fetchShowStreaming({
        imdbId: watchable.imdb_id,
        tmdbId: watchable.tmdb_id,
        mediaType,
        country,
      });
      if (!raw.ok) {
        let status = 502;
        if (raw.reason === 'not_configured') status = 503;
        else if (raw.reason === 'missing_ids') status = 400;
        else if (raw.reason === 'not_found') status = 404;
        res.status(status).json(raw);
        return;
      }
      res.json({
        ok: true,
        checkedAt: new Date().toISOString(),
        options: extractRentalOptions(raw),
      });
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.post('/watchables/:id/streaming/refresh', authProvider.requireLogin, async (req, res) => {
    try {
      const watchable = await req.models.Watchable.findOne({
        where: { id: req.params.id },
      });
      if (!watchable) {
        res.status(404).json({ ok: false, reason: 'not_found', message: 'watchable not found' });
        return;
      }
      const out = await refreshWatchableStreamingSnapshot(req.models, watchable);
      if (!out.ok) {
        let status = 502;
        if (out.reason === 'not_configured') status = 503;
        else if (out.reason === 'missing_ids') status = 400;
        else if (out.reason === 'not_found') status = 404;
        res.status(status).json(out);
        return;
      }
      res.json({
        ok: true,
        streaming: streamingSummaryFromWatchable(watchable),
        web_url: watchable.web_url,
        streaming_service_id: watchable.streaming_service_id,
        streaming_addon_id: watchable.streaming_addon_id,
        playUrlUpdated: Boolean(out.playUrlUpdated),
      });
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.get('/streaming/catalog', authProvider.requireLogin, (req, res) => {
    try {
      const manifest = loadStreamingManifest();
      res.json({
        country: manifest.country,
        services: manifest.services || [],
        receiverToServiceId: manifest.receiverToServiceId || {},
        receiverKeys: RECEIVER_KEYS,
      });
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.get('/streaming/access', authProvider.requireLogin, async (req, res) => {
    try {
      if (spaceSync.spacesEnabled()) {
        const synced = await spaceSync.ensureStreamingPrefsProjection({
          accountId: req.account.id,
          models: req.models,
        });
        if (synced?.row) {
          res.json(parseAccessResponse(synced.row));
          return;
        }
      }
      const row = await getOrCreateUserStreamingAccess(req.models);
      res.json(parseAccessResponse(row));
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.put('/streaming/access', authProvider.requireLogin, async (req, res) => {
    try {
      const row = await getOrCreateUserStreamingAccess(req.models);
      const serialized = serializePutBody(req.body || {});
      row.country = serialized.country;
      row.directServiceIds = serialized.directServiceIds;
      row.addonsByHost = serialized.addonsByHost;
      row.receiversEnabled = serialized.receiversEnabled;
      await row.save();
      // S3 space sync (no-op when ATPROTO_SPACES_ENABLED is not true).
      await spaceSync.syncStreamingPrefs({
        accountId: req.account.id,
        row,
        models: req.models,
      });
      res.json(parseAccessResponse(row));
    } catch (e) {
      handleError(res, e);
    }
  });
}

module.exports = mountStreamingRoutes;
