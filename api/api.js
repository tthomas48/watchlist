const debug = require('debug')('watchlist:api');
const Sentry = require('@sentry/node');
const {
  getTitle, getTraktId, getTraktIds, listedAtFromTraktItem,
} = require('./helpers');
const { traktAppClient, unavailableTraktAppClient } = require('./trakt_app_client');
const { perAccountLimiter } = require('./rate_limit');
const { normalizeGenres, moodsFromGenres } = require('./mood_map');
const { normalizeTrailerField } = require('./trailer');

const mountVoteSessionRoutes = require('./routes/vote_sessions');
const mountListRoutes = require('./routes/lists');
const mountExportRoutes = require('./routes/export');
const mountAdminRoutes = require('./routes/admin');
const mountDeviceRoutes = require('./routes/device');
const mountRogerEbertRoutes = require('./routes/rogerebert');
const mountTrailerRoutes = require('./routes/trailer');
const mountPeopleRoutes = require('./routes/people');
const mountAtprotoRoutes = require('./routes/atproto');
const mountSettingsRoutes = require('./routes/settings');
const mountStreamingRoutes = require('./routes/streaming');
const mountSearchRoutes = require('./routes/search');
const mountPlaybackRoutes = require('./routes/playback');
const mountPosterRoutes = require('./routes/posters');
const mountWatchableRoutes = require('./routes/watchables');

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

    const handleError = (res, err) => this.handleError(res, err);

    mountSearchRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
      traktSearchLimiter,
      handleError,
    });
    mountPlaybackRoutes(apiRouter, {
      authProvider: this.authProvider,
      receivers: this.receivers,
      playWatchable: (req, serviceType, watchable) => (
        this.playWatchable(req, serviceType, watchable)
      ),
      handleError,
    });
    mountSettingsRoutes(apiRouter, {
      authProvider: this.authProvider,
      receivers: this.receivers,
      handleError,
    });
    mountStreamingRoutes(apiRouter, {
      authProvider: this.authProvider,
      handleError,
    });
    mountWatchableRoutes(apiRouter, {
      authProvider: this.authProvider,
      handleError,
      episodeCheckLimiter,
    });

    // People img must register before /img/:watchable_id
    mountPeopleRoutes(apiRouter, { authProvider: this.authProvider });
    mountPosterRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
      traktPosterLimiter,
    });

    mountVoteSessionRoutes(apiRouter, {
      authProvider: this.authProvider,
      traktClient: this.traktClient,
      playWatchable: (req, serviceType, watchable) => (
        this.playWatchable(req, serviceType, watchable)
      ),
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
