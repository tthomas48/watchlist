const debug = require('debug')('watchlist:api');
const fs = require('fs');
const path = require('path');
const { PassThrough } = require('stream');
const { pipeline } = require('stream/promises');
const axios = require('axios');
const Sentry = require('@sentry/node');
const {
  getTitle, getTraktId, getTraktIds, listedAtFromTraktItem,
} = require('./helpers');
const { getCapabilities } = require('./capabilities');
const { traktAppClient, unavailableTraktAppClient } = require('./trakt_app_client');
const { fetchShowStreaming } = require('./streaming_availability_client');
const {
  parseUserStreamingAccess,
  filterStreamingOptionsByMode,
  normalizeStreamingFilterMode,
  logCountryMismatch,
} = require('./streaming_options_filter');
const {
  extractRentalOptions,
  refreshWatchableStreamingSnapshot,
  isStreamingSnapshotStale,
  streamingSummaryFromWatchable,
} = require('./streaming_snapshot');
const { loadStreamingManifest } = require('./streaming_manifest');
const {
  getOrCreateUserStreamingAccess,
  parseAccessResponse,
  serializePutBody,
} = require('./streaming_access_service');
const ProviderFactory = require('../receiver/providers/factory');
const posterHelper = require('./poster_helper');
const {
  traktPosterDiskPath,
  normalizeTraktPosterMediaType,
  parseTraktIdParam,
} = require('./poster_trakt_cache');
const mountVoteSessionRoutes = require('./routes/vote_sessions');
const mountListRoutes = require('./routes/lists');
const mountExportRoutes = require('./routes/export');
const mountAdminRoutes = require('./routes/admin');
const mountDeviceRoutes = require('./routes/device');
const { perAccountLimiter } = require('./rate_limit');
const mountRogerEbertRoutes = require('./routes/rogerebert');
const mountTrailerRoutes = require('./routes/trailer');
const mountPeopleRoutes = require('./routes/people');
const mountAtprotoRoutes = require('./routes/atproto');
const spaceSync = require('./atproto/space_sync');
const { normalizeTrailerField } = require('./trailer');
const posterServe = require('./poster_serve');

const {
  serveWatchablePoster,
  localPosterIsDefaultPlaceholder,
  defaultPosterImagePath,
} = posterServe;
const {
  normalizeGenres,
  moodsFromGenres,
} = require('./mood_map');
const {
  getMoodsPayload,
  getGenresPayload,
  ensureGenre,
  replaceMoodsAndMappings,
  applyWatchableGenres,
} = require('./moods_service');
const {
  setWatchablePeople,
  recommendersInclude,
  watchableToBrowseJson,
} = require('./people_service');
const { checkWatchableEpisodes } = require('./episode_check_service');

function parseBoolQuery(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const s = String(value).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

/** @param {unknown} value @param {{ min?: number, max?: number }} [bounds] */
function parseOptionalIntQuery(value, bounds = {}) {
  const min = bounds.min ?? 1;
  const max = bounds.max ?? 100;
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const n = parseInt(String(value), 10);
  if (Number.isNaN(n)) {
    return undefined;
  }
  return Math.min(max, Math.max(min, n));
}

class Api {
  constructor(authProvider, receiverRegistry) {
    this.authProvider = authProvider;
    this.receivers = receiverRegistry;
    // App-level read-only Trakt client (phase 3): one shared application
    // identity for every user — no per-user token import anywhere. When
    // TRAKT_CLIENT_ID is unset (tests, misconfigured deploy) a stub
    // answers clean 503s instead of TypeErrors.
    this.traktClient = process.env.TRAKT_CLIENT_ID
      ? traktAppClient()
      : unavailableTraktAppClient();
  }

  handleError(res, err) {
    const status = err.status || 500;
    if (status >= 500) {
      Sentry.captureException(err);
    }
    const detail = JSON.stringify(err, Object.getOwnPropertyNames(err));
    debug(detail);
    // Production clients never see raw error objects: the serialization
    // above includes stacks, and thrown messages may name server paths.
    // Client errors keep their intended message; server errors get a
    // generic one. Non-production keeps the full detail for debugging.
    if (process.env.NODE_ENV === 'production') {
      const message = status >= 500 ? 'Internal server error' : (err.message || 'Error');
      res.status(status).json({ message });
      return;
    }
    res.status(status).send(detail);
  }

  /**
   * Purely local auto-advance (phase 2 deletes the Trakt scrobbles): mark
   * the show's next unwatched episode watched. Movies have no local
   * watched concept, so they are a no-op.
   */
  async markWatched(req, watchable) {
    try {
      if (watchable.media_type === 'show') {
        const nextUnwatchedId = await watchable.getNextUnwatchedId();
        if (nextUnwatchedId) {
          debug(`Auto-advancing ${watchable.title}`);
          const episode = await req.models.Episode.findOne({
            where: { watchable_id: watchable.id, id: nextUnwatchedId },
          });
          if (episode) {
            episode.watched = true;
            await episode.save();
          }
        }
      }
    } catch (err) {
      Sentry.captureException(err);
    }
  }

  async playWatchable(req, serviceType, watchable) {
    if (!watchable) {
      const err = new Error('watchable not found');
      err.status = 404;
      throw err;
    }
    watchable.last_played = new Date();
    if (watchable.noautoadvance !== true) {
      await this.markWatched(req, watchable);
    }
    const uri = watchable.web_url;
    if (!uri) {
      const err = new Error(`no url specified for ${watchable.title}`);
      err.status = 400;
      throw err;
    }
    const receiverFactory = await this.receivers.forAccount(
      req.account.id,
      req.tenant.models,
    );
    const receiver = receiverFactory.getReceiver(serviceType);
    debug(`Playing ${uri} with ${serviceType}`);
    const playResponse = await receiver.play(uri);
    if (playResponse.result) {
      await watchable.save();
      return {
        uri,
        message: `Playing ${watchable.title} with ${serviceType}`,
        ...playResponse,
      };
    }
    throw new Error('unable to play');
  }

  /**
   * Create a local Watchable from a full Trakt item, keyed by the local
   * list (phase 2: the add-item route's hydration step — Trakt is the
   * search/metadata source, never a write target).
   */
  async createWatchable(models, listId, traktItem, genreToMoodsMap) {
    const ids = getTraktIds(traktItem);
    const media = traktItem[traktItem.type] || {};
    const genres = normalizeGenres(media.genres);
    const moods = moodsFromGenres(genres, genreToMoodsMap);
    const props = {
      title: getTitle(traktItem),
      list_id: listId,
      trakt_id: getTraktId(traktItem),
      media_type: traktItem.type,
      imdb_id: ids?.imdb,
      tmdb_id: ids?.tmdb,
      homepage: media.homepage,
      overview: media.overview || null,
      year: media.year || null,
      trailer_url: normalizeTrailerField(media.trailer),
      genres: genres.length ? genres : null,
      moods: moods.length ? moods : null,
      genres_locked: false,
      web_url: null,
      streaming_service_id: null,
      streaming_addon_id: null,
    };
    const addedAt = listedAtFromTraktItem(traktItem);
    if (addedAt) {
      props.added_at = addedAt;
    }
    return models.Watchable.create(props);
  }

  addRoutes(apiRouter) {
    this.authProvider.addRoutes(apiRouter);

    // Trakt-backed reads (phase 4 §1): a small per-account sub-budget so
    // one user cannot drain the shared app-level Trakt key. Separate
    // instances per surface — each route gets its own 30/min.
    const traktSearchLimiter = perAccountLimiter('TRAKT_READS_ACCOUNT');
    const episodeCheckLimiter = perAccountLimiter('TRAKT_READS_ACCOUNT');
    const traktPosterLimiter = perAccountLimiter('TRAKT_READS_ACCOUNT');

    apiRouter.get('/logout', (req, res) => {
      // Clears the native accountId session identity.
      req.session.destroy(() => {
        res.redirect('/');
      });
    });

    apiRouter.get('/notifications/:list_id/', this.authProvider.requireLogin, async (req, res) => {
      const listId = Number(req.params.list_id);
      const notifications = await req.models.Notification.findAll({
        where: { list_id: listId },
      });
      res.json(notifications);
    });

    apiRouter.delete('/notifications/:list_id/:notification_id/', this.authProvider.requireLogin, async (req, res) => {
      const listId = Number(req.params.list_id);
      const notificationId = req.params.notification_id;
      debug('Deleting notification', listId, notificationId);
      const notifications = await req.models.Notification.findAll({
        where: { list_id: listId, id: notificationId },
      });
      const tasks = [];
      for (let i = 0; i < notifications.length; i += 1) {
        tasks.push(notifications[i].destroy());
      }
      await Promise.all(tasks);
      res.status(204).send();
    });

    apiRouter.get('/capabilities', this.authProvider.requireLogin, async (req, res) => {
      res.json(await getCapabilities());
    });

    apiRouter.get('/streaming/availability', this.authProvider.requireLogin, async (req, res) => {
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
        this.handleError(res, e);
      }
    });

    apiRouter.get('/watchables/:id/rentals', this.authProvider.requireLogin, async (req, res) => {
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
          const status = raw.reason === 'not_configured' ? 503
            : raw.reason === 'missing_ids' ? 400
              : raw.reason === 'not_found' ? 404
                : 502;
          res.status(status).json(raw);
          return;
        }
        res.json({
          ok: true,
          checkedAt: new Date().toISOString(),
          options: extractRentalOptions(raw),
        });
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.post('/watchables/:id/streaming/refresh', this.authProvider.requireLogin, async (req, res) => {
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
          const status = out.reason === 'not_configured' ? 503
            : out.reason === 'missing_ids' ? 400
              : out.reason === 'not_found' ? 404
                : 502;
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
        this.handleError(res, e);
      }
    });

    apiRouter.get(
      '/trakt/search',
      this.authProvider.requireLogin,
      traktSearchLimiter,
      async (req, res) => {
        try {
          const q = (req.query.q || req.query.query || '').trim();
          const type = (req.query.type || 'movie,show').trim();
          if (!q) {
            res.status(400).json({ message: 'Missing search query (q)' });
            return;
          }
          const fields = (req.query.fields || '').trim() || undefined;
          const limit = parseOptionalIntQuery(req.query.limit, { min: 1, max: 100 });
          const page = parseOptionalIntQuery(req.query.page, { min: 1, max: 1000 });
          const pagination = limit != null || page != null;

          // Phase 3: the app-level client (shared identity, meta cache,
          // outbound budget). Personalized recommendation boosting is gone —
          // it was meaningless once Trakt became one shared read-only account.
          let results = await this.traktClient.searchText(q, type, {
            fields,
            limit,
            page,
            pagination,
          });

          const isPaginatedSearch = results
            && typeof results === 'object'
            && !Array.isArray(results)
            && Array.isArray(results.data);
          if (isPaginatedSearch) {
            results = results.data;
          }

          res.json({ results });
        } catch (e) {
          this.handleError(res, e);
        }
      },
    );

    apiRouter.post('/play/:service_type/:id/', this.authProvider.requireLogin, async (req, res) => {
      try {
        const result = await this.playWatchable(req, req.params.service_type, await req.models.Watchable.findByPk(req.params.id));
        res.json(result);
      } catch (e) {
        this.handleError(res, e);
      }
    });
    apiRouter.get('/settings', this.authProvider.requireLogin, async (req, res) => {
      try {
        if (spaceSync.spacesEnabled()) {
          const synced = await spaceSync.ensureSettingsProjection({
            accountId: req.account.id,
            models: req.models,
          });
          if (synced?.row) {
            res.json(synced.row);
            return;
          }
        }
        const settings = await req.models.Settings.findOne();
        res.json(settings);
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.post('/settings', this.authProvider.requireLogin, async (req, res) => {
      const newSettings = req.body;
      let settings = await req.models.Settings.findOne();
      if (!settings) {
        settings = req.models.Settings.build({
          googletv_host: newSettings.googletv_host,
          googletv_port: newSettings.googletv_port,
        });
      } else {
        settings.googletv_host = newSettings.googletv_host;
        settings.googletv_port = newSettings.googletv_port;
      }
      const saved = await settings.save();
      await this.receivers.updateForAccount(req.account.id, req.tenant.models, saved);
      // S3 space sync (no-op when ATPROTO_SPACES_ENABLED is not true).
      await spaceSync.syncSettings({ accountId: req.account.id, row: saved, models: req.models });
      res.json(saved);
    });

    apiRouter.get('/moods', this.authProvider.requireLogin, async (req, res) => {
      try {
        if (spaceSync.spacesEnabled()) {
          const synced = await spaceSync.ensureMoodMapProjection({
            accountId: req.account.id,
            models: req.models,
          });
          if (synced?.payload) {
            res.json(synced.payload);
            return;
          }
        }
        res.json(await getMoodsPayload(req.models));
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.put('/moods', this.authProvider.requireLogin, async (req, res) => {
      try {
        const payload = await replaceMoodsAndMappings(req.models, req.body);
        if (spaceSync.spacesEnabled()) {
          await spaceSync.syncMoodMap({
            accountId: req.account.id,
            moods: payload.moods,
            mappings: payload.mappings,
            models: req.models,
          });
        }
        res.json(payload);
      } catch (e) {
        if (e.status) {
          res.status(e.status).json({ message: e.message });
          return;
        }
        this.handleError(res, e);
      }
    });

    apiRouter.get('/genres', this.authProvider.requireLogin, async (req, res) => {
      try {
        res.json(await getGenresPayload(req.models));
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.post('/genres', this.authProvider.requireLogin, async (req, res) => {
      try {
        const label = req.body?.label ?? req.body?.slug;
        res.json(await ensureGenre(req.models, label));
      } catch (e) {
        if (e.status) {
          res.status(e.status).json({ message: e.message });
          return;
        }
        this.handleError(res, e);
      }
    });

    apiRouter.post('/reconnect', this.authProvider.requireLogin, async (req, res) => {
      const settings = await req.models.Settings.findOne();
      if (!settings) {
        res.status(500).json({ error: 'player has not been configured' });
        return;
      }
      await this.receivers.updateForAccount(req.account.id, req.tenant.models, settings);
      res.json({});
    });

    apiRouter.put('/watchables/', this.authProvider.requireLogin, async (req, res) => {
      try {
        const watchablesCreate = { ...req.body };
        const { personIds } = watchablesCreate;
        delete watchablesCreate.personIds;
        const watchable = req.models.Watchable.build(watchablesCreate);
        await watchable.save();
        if (personIds !== undefined) {
          await setWatchablePeople(req.models, watchable.id, personIds);
        }
        const withPeople = await req.models.Watchable.findOne({
          where: { id: watchable.id },
          include: [recommendersInclude(req.models)],
        });
        res.json(watchableToBrowseJson(withPeople));
      } catch (e) {
        if (e.status) {
          res.status(e.status).json({ message: e.message });
          return;
        }
        this.handleError(res, e);
      }
    });

    apiRouter.get('/watchables/:id', this.authProvider.requireLogin, async (req, res) => {
      try {
        const watchable = await req.models.Watchable.findOne({
          where: { id: req.params.id },
          include: [recommendersInclude(req.models)],
        });
        if (!watchable) {
          res.status(404).json({ message: 'not found' });
          return;
        }
        const providers = [];
        res.json({ watchable: watchableToBrowseJson(watchable), providers });
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.delete('/watchables/:id', this.authProvider.requireLogin, async (req, res) => {
      try {
        const watchable = await req.models.Watchable.findOne({
          where: { id: req.params.id },
        });
        if (!watchable) {
          res.status(404).json({ message: 'not found' });
          return;
        }
        // Phase 2: purely local destroy — no Trakt write, no list-data
        // requirements. Episodes, recommender joins, and the watchable's
        // notifications are removed explicitly (the migration-created
        // Episodes table has no FK, despite the association's onDelete).
        await req.models.Episode.destroy({ where: { watchable_id: watchable.id } });
        await req.models.WatchablePerson.destroy({ where: { watchableId: watchable.id } });
        await req.models.Notification.destroy({ where: { watchable_id: watchable.id } });
        if (spaceSync.spacesEnabled()) {
          await spaceSync.deleteWatchableRecord({
            accountId: req.account.id,
            watchableId: watchable.id,
            models: req.models,
          });
        }
        await watchable.destroy();
        res.status(204).send();
      } catch (e) {
        this.handleError(res, e);
      }
    });

    // On-demand "new episodes" check for one show (phase 2 replaces the
    // 24h refresh with explicit checks).
    apiRouter.post(
      '/watchables/:id/check-episodes',
      this.authProvider.requireLogin,
      episodeCheckLimiter,
      async (req, res) => {
        try {
          const watchable = await req.models.Watchable.findOne({
            where: { id: req.params.id },
          });
          if (!watchable) {
            res.status(404).json({ message: 'not found' });
            return;
          }
          if (watchable.media_type !== 'show') {
            res.status(400).json({ message: 'episode checks only apply to shows' });
            return;
          }
          const out = await checkWatchableEpisodes(req.models, watchable);
          res.json({
            checked: 1,
            newNotifications: out.notifications.length,
            created: out.created,
            notifications: out.notifications,
          });
        } catch (e) {
          this.handleError(res, e);
        }
      },
    );

    apiRouter.post('/watchables/:id', this.authProvider.requireLogin, async (req, res) => {
      try {
        const watchableUpdate = req.body;
        const watchable = await req.models.Watchable.findOne({
          where: { id: req.params.id },
        });
        if (!watchable) {
          res.status(404).json({ error: 'not found' });
          return;
        }
        watchable.hidden = watchableUpdate.hidden;
        watchable.comment = watchableUpdate.comment;
        watchable.web_url = watchableUpdate.webUrl;
        watchable.streaming_service_id = ProviderFactory.resolveStreamingServiceIdFromUrl(
          watchable.web_url,
        );
        if (Object.prototype.hasOwnProperty.call(watchableUpdate, 'streamingAddonId')) {
          watchable.streaming_addon_id = watchableUpdate.streamingAddonId;
        }
        watchable.noautoadvance = watchableUpdate.noautoadvance;
        if (Object.prototype.hasOwnProperty.call(watchableUpdate, 'rogerebertUrl')) {
          watchable.rogerebert_url = watchableUpdate.rogerebertUrl || null;
        }
        if (Object.prototype.hasOwnProperty.call(watchableUpdate, 'genres')) {
          await applyWatchableGenres(req.models, watchable, watchableUpdate.genres);
        }

        await watchable.save();
        if (Object.prototype.hasOwnProperty.call(watchableUpdate, 'personIds')) {
          await setWatchablePeople(
            req.models,
            watchable.id,
            watchableUpdate.personIds,
          );
        }
        if (
          Object.prototype.hasOwnProperty.call(watchableUpdate, 'webUrl')
          && (watchable.imdb_id || watchable.tmdb_id)
          && isStreamingSnapshotStale(watchable.streaming_checked_at)
        ) {
          try {
            await refreshWatchableStreamingSnapshot(req.models, watchable);
          } catch (snapErr) {
            debug(`streaming snapshot after save failed watchable ${watchable.id}: ${snapErr.message}`);
          }
        }
        const withPeople = await req.models.Watchable.findOne({
          where: { id: watchable.id },
          include: [recommendersInclude(req.models)],
        });

        if (spaceSync.spacesEnabled()) {
          const list = await req.models.List.findByPk(watchable.list_id);
          if (list) {
            await spaceSync.syncWatchableRecord({
              accountId: req.account.id,
              list,
              watchable: withPeople || watchable,
              models: req.models,
            });
          }
        }

        res.json(watchableToBrowseJson(withPeople));
      } catch (e) {
        if (e.status) {
          res.status(e.status).json({ message: e.message });
          return;
        }
        this.handleError(res, e);
      }
    });

    apiRouter.get('/watchables/:id/episodes', this.authProvider.requireLogin, async (req, res) => {
      try {
        const episodes = await req.models.Episode.findAll({
          where: { watchable_id: req.params.id },
          order: ['season', 'episode'],
        });
        // TODO: create an array of seasons and then an array of episodes
        res.json(episodes);
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.post('/watchables/:id/episodes/:episodeId', this.authProvider.requireLogin, async (req, res) => {
      try {
        const episode = await req.models.Episode.findOne({
          where: { watchable_id: req.params.id, id: req.params.episodeId },
        });
        if (!episode) {
          res.status(404).json({ message: 'not found' });
          return;
        }
        // Phase 2: purely local watched toggle — the setWatched scrobble
        // branch is deleted (per-user tokens go in phase 3).
        episode.watched = req.body.watched;
        await episode.save();
        res.json(episode);
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.get('/streaming/catalog', this.authProvider.requireLogin, (req, res) => {
      try {
        const manifest = loadStreamingManifest();
        const { RECEIVER_KEYS } = require('../receiver/receiver_keys');
        res.json({
          country: manifest.country,
          services: manifest.services || [],
          receiverToServiceId: manifest.receiverToServiceId || {},
          receiverKeys: RECEIVER_KEYS,
        });
      } catch (e) {
        this.handleError(res, e);
      }
    });

    apiRouter.get('/streaming/access', this.authProvider.requireLogin, async (req, res) => {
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
        this.handleError(res, e);
      }
    });

    apiRouter.put('/streaming/access', this.authProvider.requireLogin, async (req, res) => {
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
        this.handleError(res, e);
      }
    });

    apiRouter.post('/remote/:service_type/:button', this.authProvider.requireLogin, async (req, res) => {
      const { button } = req.params;
      const serviceType = req.params.service_type;

      const providerFactory = await this.receivers.forAccount(
        req.account.id,
        req.tenant.models,
      );
      const provider = providerFactory.getReceiver(serviceType);
      await provider.pushButton(button);
      res.status(200).json('ok');
    });

    // People img must register before /img/:watchable_id
    mountPeopleRoutes(apiRouter, { authProvider: this.authProvider });

    // Trakt-backed poster backfill: an uncached attacker-chosen trakt_id
    // hits the shared app-level key, so this surface carries the same
    // per-account Trakt sub-budget as search and episode checks (phase
    // 4 §1 — the 600/min API budget alone would not protect the key).
    apiRouter.get(
      '/img/trakt/:media_type/:trakt_id',
      this.authProvider.requireLogin,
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

          let posterUrl = await posterHelper.posterUrlForCandidate(this.traktClient, minimal);
          if (!posterUrl) {
            const sresInner = await this.traktClient.searchByTraktId(type, idNum);
            if (sresInner.length > 0) {
              // Copy, never mutate: the app client coalesces concurrent
              // fetches, so the returned object may be shared.
              const { ids } = sresInner[0][type];
              const images = await this.traktClient.getImages({ ...ids, type });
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

    apiRouter.get('/img/:watchable_id', this.authProvider.requireLogin, async (req, res) => {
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
        traktClient: this.traktClient,
        accountId: req.account.id,
      });
    });

    apiRouter.post('/img/:watchable_id', this.authProvider.requireLogin, async (req, res) => {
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

    mountVoteSessionRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
      playWatchable: (req, serviceType, watchable) => this.playWatchable(req, serviceType, watchable),
    });
    // Local lists: CRUD, items, and on-demand episode checks. The route
    // module also registers its Trakt client with the episode check
    // service (shared with /watchables/:id/check-episodes above).
    mountListRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
      createWatchable: (models, listId, traktItem, genreToMoodsMap) => (
        this.createWatchable(models, listId, traktItem, genreToMoodsMap)
      ),
    });
    mountRogerEbertRoutes(apiRouter, { authProvider: this.authProvider });
    mountTrailerRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
    });

    // Phase 4: per-account data export and the minimal admin surface.
    mountExportRoutes(apiRouter, { authProvider: this.authProvider });
    mountAdminRoutes(apiRouter, { authProvider: this.authProvider });

    // Phase 6: TV/device activation (code+QR and email magic-link).
    mountDeviceRoutes(apiRouter, { authProvider: this.authProvider });

    // Phase A (ATProto/Popfeed): identity link + sync surfaces.
    mountAtprotoRoutes(apiRouter, { authProvider: this.authProvider });

    return apiRouter;
  }
}

module.exports = Api;
