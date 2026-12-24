const debug = require('debug')('watchlist:api');
const spaceSync = require('../atproto/space_sync');
const ProviderFactory = require('../../receiver/providers/factory');
const {
  refreshWatchableStreamingSnapshot,
  isStreamingSnapshotStale,
} = require('../streaming_snapshot');
const {
  applyWatchableGenres,
} = require('../moods_service');
const {
  setWatchablePeople,
  recommendersInclude,
  watchableToBrowseJson,
} = require('../people_service');
const { checkWatchableEpisodes } = require('../episode_check_service');

/**
 * Watchable CRUD/episodes routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object, handleError: Function, episodeCheckLimiter: Function }} deps
 */
function mountWatchableRoutes(apiRouter, deps) {
  const { authProvider, handleError, episodeCheckLimiter } = deps;

  apiRouter.put('/watchables/', authProvider.requireLogin, async (req, res) => {
    try {
      const watchablesCreate = { ...req.body };
      const { personIds } = watchablesCreate;
      delete watchablesCreate.personIds;
      const watchable = req.models.Watchable.build(watchablesCreate);
      await watchable.save();
      if (personIds !== undefined) {
        await setWatchablePeople(req.models, watchable.id, personIds);
        if (spaceSync.spacesEnabled()) {
          await spaceSync.syncWatchableRecommendations({
            accountId: req.account.id, watchableId: watchable.id, personIds, models: req.models,
          });
        }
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
      handleError(res, e);
    }
  });

  apiRouter.get('/watchables/:id', authProvider.requireLogin, async (req, res) => {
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
      handleError(res, e);
    }
  });

  apiRouter.delete('/watchables/:id', authProvider.requireLogin, async (req, res) => {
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
      handleError(res, e);
    }
  });

  // On-demand "new episodes" check for one show (phase 2 replaces the
  // 24h refresh with explicit checks).
  apiRouter.post(
    '/watchables/:id/check-episodes',
    authProvider.requireLogin,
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
        handleError(res, e);
      }
    },
  );

  apiRouter.post('/watchables/:id', authProvider.requireLogin, async (req, res) => {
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
        if (spaceSync.spacesEnabled()) {
          await spaceSync.syncWatchableRecommendations({
            accountId: req.account.id,
            watchableId: watchable.id,
            personIds: watchableUpdate.personIds,
            models: req.models,
          });
        }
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
      handleError(res, e);
    }
  });

  apiRouter.get('/watchables/:id/episodes', authProvider.requireLogin, async (req, res) => {
    try {
      const episodes = await req.models.Episode.findAll({
        where: { watchable_id: req.params.id },
        order: ['season', 'episode'],
      });
      // TODO: create an array of seasons and then an array of episodes
      res.json(episodes);
    } catch (e) {
      handleError(res, e);
    }
  });

  apiRouter.post('/watchables/:id/episodes/:episodeId', authProvider.requireLogin, async (req, res) => {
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

      const watchable = await req.models.Watchable.findOne({ where: { id: req.params.id } });
      if (watchable) {
        if (req.body.watched && !watchable.last_played) {
          watchable.last_played = new Date();
          await watchable.save();
        }
        if (spaceSync.spacesEnabled()) {
          const list = await req.models.List.findByPk(watchable.list_id);
          if (list) {
            await spaceSync.syncWatchableRecord({
              accountId: req.account.id,
              list,
              watchable,
              models: req.models,
            });
          }
        }
      }

      res.json(episode);
    } catch (e) {
      handleError(res, e);
    }
  });
  apiRouter.post('/watchables/:id/move', authProvider.requireLogin, async (req, res) => {
    try {
      const watchableId = Number(req.params.id);
      const toListId = Number(req.body?.listId);
      if (!Number.isFinite(toListId) || toListId < 1) {
        res.status(400).json({ message: 'listId is required' });
        return;
      }
      if (spaceSync.spacesEnabled()) {
        const out = await spaceSync.moveWatchableToList({
          accountId: req.account.id,
          watchableId,
          toListId,
          models: req.models,
        });
        res.json(out);
        return;
      }
      const watchable = await req.models.Watchable.findByPk(watchableId);
      const toList = await req.models.List.findByPk(toListId);
      if (!watchable || !toList) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      watchable.list_id = toList.id;
      await watchable.save();
      res.json({ ok: true, moved: true, toListId: toList.id });
    } catch (e) {
      handleError(res, e);
    }
  });
}

module.exports = mountWatchableRoutes;
