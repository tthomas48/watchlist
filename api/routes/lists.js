const debug = require('debug')('watchlist:lists');
const { asyncHandler, sendError } = require('../route_helpers');
const ErrorWithStatus = require('../../ErrorWithStatus');
const { createRequireAuth } = require('../auth/require_auth');
const { metaDb } = require('../meta_db');
const posterHelper = require('../poster_helper');
const posterServe = require('../poster_serve');
const {
  buildWatchlistWhere,
  parseListFilters,
  parseBoolFlag,
} = require('../watchlist_filters');
const { watchlistSortOrder } = require('../watchlist_sort');
const { loadGenreMoodMap } = require('../mood_map');
const {
  setWatchablePeople,
  recommendersInclude,
  watchableToBrowseJson,
  normalizePersonIds,
} = require('../people_service');
const {
  configureEpisodeCheckService,
  checkListEpisodes,
} = require('../episode_check_service');
const { perAccountLimiter } = require('../rate_limit');
const spaceSync = require('../atproto/space_sync');

// Vote sessions on a deleted list are cancelled (never destroyed: history
// stays intact), matching cancelSession semantics.
const ACTIVE_VOTE_STATUSES = ['lobby', 'active', 'final'];

function listIdParam(req) {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id < 1) {
    throw new ErrorWithStatus('invalid list id', 400);
  }
  return id;
}

/**
 * asyncHandler + JSON error mapping: ErrorWithStatus (anything with
 * .status) flows to sendError; unexpected errors surface as JSON 500s.
 */
function jsonError(fn) {
  return asyncHandler(async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      sendError(res, e);
    }
  });
}

async function findListOrFail(models, id) {
  const list = await models.List.findByPk(id);
  if (!list) {
    throw new ErrorWithStatus('list not found', 404);
  }
  return list;
}

/**
 * Local list CRUD + list items + on-demand episode checks
 * (docs/multitenant/PHASE2_LOCAL_LISTS.md §1). Reads are pure DB reads —
 * no Trakt call anywhere on the GET paths; Trakt is only touched to
 * hydrate an added item, through the app-level read-only client (phase 3).
 *
 * @param {import('express').Router} apiRouter
 * @param {{
 *   authProvider: object,
 *   traktClient: object,
 *   createWatchable: Function,
 * }} deps
 */
function mountListRoutes(apiRouter, deps) {
  const { authProvider, traktClient, createWatchable } = deps;
  const requireAuth = createRequireAuth(authProvider);

  // The episode check service shares the app-level client (phase 3): the
  // same registration the sweep script performs.
  configureEpisodeCheckService({ traktClient });

  apiRouter.get('/lists', requireAuth, jsonError(async (req, res) => {
    const lists = await req.models.List.findAll({
      order: [['position', 'ASC'], ['name', 'ASC']],
    });
    res.json(lists);
  }));

  apiRouter.post('/lists', requireAuth, jsonError(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      throw new ErrorWithStatus('name is required', 400);
    }
    const description = req.body?.description != null
      ? String(req.body.description).trim() || null
      : null;
    const maxPosition = await req.models.List.max('position');
    const list = await req.models.List.create({
      name,
      description,
      position: (maxPosition || 0) + 1,
      share_on_popfeed: Boolean(req.body?.shareOnPopfeed),
    });
    if (spaceSync.spacesEnabled()) {
      await spaceSync.syncListRecord({ accountId: req.account.id, list, models: req.models });
    }
    res.status(201).json(list);
  }));

  apiRouter.patch('/lists/:id', requireAuth, jsonError(async (req, res) => {
    const id = listIdParam(req);
    const list = await findListOrFail(req.models, id);
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'name')) {
      const name = String(req.body.name || '').trim();
      if (!name) {
        throw new ErrorWithStatus('name cannot be empty', 400);
      }
      updates.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'description')) {
      updates.description = req.body.description != null
        ? String(req.body.description).trim() || null
        : null;
    }
    if (req.body?.position != null && String(req.body.position).trim() !== '') {
      const position = Number(req.body.position);
      if (!Number.isFinite(position)) {
        throw new ErrorWithStatus('position must be a number', 400);
      }
      updates.position = Math.trunc(position);
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'shareOnPopfeed')) {
      updates.share_on_popfeed = Boolean(req.body.shareOnPopfeed);
    }
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'publicListUri')) {
      updates.public_list_uri = req.body.publicListUri
        ? String(req.body.publicListUri)
        : null;
    }
    const saved = await list.update(updates);
    if (spaceSync.spacesEnabled()) {
      await spaceSync.syncListRecord({
        accountId: req.account.id,
        list: saved,
        models: req.models,
      });
    }
    res.json(saved);
  }));

  apiRouter.delete('/lists/:id', requireAuth, jsonError(async (req, res) => {
    const id = listIdParam(req);
    const list = await findListOrFail(req.models, id);
    if (!parseBoolFlag(req.query?.confirm)) {
      throw new ErrorWithStatus('pass confirm=true to delete the list and its contents', 400);
    }

    // Cancelled sessions release their code index rows after commit (the
    // index lives on the control plane — a different connection).
    const cancelledCodes = [];
    let deletedWatchables = 0;
    let deletedWatchableIds = [];
    let cancelledSessions = 0;
    // One transaction: a crash or concurrent add mid-sequence must not
    // leave a half-deleted list (and the Episodes table has no FK, so
    // episodes/joins are destroyed explicitly).
    await req.sequelize.transaction(async (t) => {
      const watchables = await req.models.Watchable.findAll({
        where: { list_id: id },
        attributes: ['id'],
        transaction: t,
      });
      const watchableIds = watchables.map((w) => w.id);
      deletedWatchables = watchableIds.length;
      deletedWatchableIds = watchableIds;
      if (watchableIds.length > 0) {
        await req.models.Episode.destroy({
          where: { watchable_id: watchableIds },
          transaction: t,
        });
        await req.models.WatchablePerson.destroy({
          where: { watchableId: watchableIds },
          transaction: t,
        });
      }
      await req.models.Watchable.destroy({ where: { list_id: id }, transaction: t });
      await req.models.Notification.destroy({ where: { list_id: id }, transaction: t });

      // Cancel active vote sessions for the list (rows kept for history,
      // matching cancelSession semantics).
      const sessions = await req.models.VoteSession.findAll({
        where: { list_id: id, status: ACTIVE_VOTE_STATUSES },
        transaction: t,
      });
      cancelledSessions = sessions.length;
      for (let i = 0; i < sessions.length; i += 1) {
        const session = sessions[i];
        // eslint-disable-next-line no-await-in-loop
        await session.update({ status: 'cancelled' }, { transaction: t });
        cancelledCodes.push(session.code);
      }

      await list.destroy({ transaction: t });
    });
    const { models: metaModels } = metaDb();
    for (let i = 0; i < cancelledCodes.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await metaModels.VoteCodeIndex.destroy({ where: { code: cancelledCodes[i] } });
    }

    if (spaceSync.spacesEnabled()) {
      for (let i = 0; i < deletedWatchableIds.length; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await spaceSync.deleteWatchableRecord({
          accountId: req.account.id,
          watchableId: deletedWatchableIds[i],
          models: req.models,
        });
      }
      await spaceSync.deleteListRecord({
        accountId: req.account.id,
        listId: id,
        models: req.models,
      });
    }
    debug(`deleted list ${id} (${deletedWatchables} watchables, ${cancelledSessions} vote sessions cancelled)`);
    res.status(204).send();
  }));

  // Replaces GET /api/watchlist/:user/:listId/ — same query params, same
  // row shape (watchableToBrowseJson), pure DB read with no refresh hook.
  apiRouter.get('/lists/:id/items', requireAuth, jsonError(async (req, res) => {
    const id = listIdParam(req);
    await findListOrFail(req.models, id);
    const sort = req.query.sort || 'least_watched';
    const order = watchlistSortOrder(sort);
    const showHidden = req.query.hidden === 'true';
    const filters = parseListFilters(req.query);
    const where = buildWatchlistWhere({
      listId: id,
      showHidden,
      ...filters,
    });
    const rows = await req.models.Watchable.findAll({
      where,
      order,
      include: [recommendersInclude(req.models)],
    });
    res.json(rows.map(watchableToBrowseJson));
  }));

  // Replaces POST /api/trakt/lists/:user/:listId/items. No Trakt write:
  // hydrate via search.id (extended full) and store locally.
  apiRouter.post('/lists/:id/items', requireAuth, jsonError(async (req, res) => {
    const id = listIdParam(req);
    const list = await findListOrFail(req.models, id);
    const { type, traktId, personIds } = req.body || {};
    if (!type || traktId === undefined || traktId === null) {
      throw new ErrorWithStatus('body requires type and traktId', 400);
    }
    if (type !== 'show' && type !== 'movie') {
      throw new ErrorWithStatus('type must be show or movie', 400);
    }
    const numericTraktId = Number(traktId);
    if (!Number.isFinite(numericTraktId) || numericTraktId < 1) {
      throw new ErrorWithStatus('traktId must be a positive number', 400);
    }

    const existing = await req.models.Watchable.findOne({
      // media_type matters: Trakt movie and show ids are separate
      // namespaces, so movie 123 and show 123 are different titles.
      where: { list_id: id, trakt_id: String(numericTraktId), media_type: type },
    });
    if (existing) {
      res.status(409).json({
        message: `${existing.title} is already on ${list.name}`,
        watchable: watchableToBrowseJson(
          await req.models.Watchable.findOne({
            where: { id: existing.id },
            include: [recommendersInclude(req.models)],
          }),
        ),
      });
      return;
    }

    // Validate people BEFORE creating the row: a failed people write
    // after create would orphan it, and the client's retry would dead-end
    // on the duplicate 409.
    let personIdList = null;
    if (personIds !== undefined) {
      personIdList = normalizePersonIds(personIds); // throws 400 on non-array
      if (personIdList.length > 0) {
        const found = await req.models.Person.count({ where: { id: personIdList } });
        if (found !== personIdList.length) {
          throw new ErrorWithStatus('personIds contains unknown ids', 400);
        }
      }
    }

    const results = await traktClient.searchByTraktId(type, numericTraktId);
    const traktItem = Array.isArray(results) ? results[0] : null;
    if (!traktItem) {
      throw new ErrorWithStatus('not found on Trakt', 404);
    }

    const genreToMoodsMap = await loadGenreMoodMap(req.models);
    const watchable = await createWatchable(req.models, id, traktItem, genreToMoodsMap);

    if (personIdList) {
      await setWatchablePeople(req.models, watchable.id, personIdList);
    }

    // Poster prefetch (single item): best-effort — /api/img/... backfills
    // on demand when this fails.
    try {
      const posterUrl = await posterHelper.posterUrlForCandidate(traktClient, traktItem);
      if (posterUrl) {
        await posterServe.downloadPosterToLocal(watchable, posterUrl, req.account.id);
      }
    } catch (e) {
      debug(`poster prefetch failed watchable ${watchable.id}: ${e.message}`);
    }

    const withPeople = await req.models.Watchable.findOne({
      where: { id: watchable.id },
      include: [recommendersInclude(req.models)],
    });

    if (spaceSync.spacesEnabled()) {
      await spaceSync.syncWatchableRecord({
        accountId: req.account.id,
        list,
        watchable: withPeople || watchable,
        models: req.models,
      });
    }

    res.status(201).json(watchableToBrowseJson(withPeople));
  }));

  // Trakt-backed read (phase 4 §1): per-account sub-budget so one user
  // cannot drain the shared app-level Trakt key with manual presses (the
  // daily sweep is the intended bulk path).
  apiRouter.post(
    '/lists/:id/check-episodes',
    requireAuth,
    perAccountLimiter('TRAKT_READS_ACCOUNT'),
    jsonError(async (req, res) => {
      const id = listIdParam(req);
      await findListOrFail(req.models, id);
      const out = await checkListEpisodes(req.models, id);
      res.json(out);
    }),
  );

  return apiRouter;
}

module.exports = mountListRoutes;
