const debug = require('debug')('watchlist:episode-check');
const Sentry = require('@sentry/node');
const ProviderFactory = require('../receiver/providers/factory');
const {
  applyPlayUrlFromStoredSnapshot,
  refreshWatchableStreamingSnapshot,
  needsMotNStreamingRefresh,
} = require('./streaming_snapshot');

/**
 * On-demand "new episodes" checks (phase 2 replaces the 24h refresh
 * pipeline with explicit per-show and per-list checks). The Trakt client is
 * registered once by the Api wiring — the same client the routes use, so
 * the per-account token import the route performs applies here too. Phase
 * 3's app-level client and its standalone sweep reuse this service unchanged.
 *
 * Usage:
 *   configureEpisodeCheckService({ traktClient });
 *   await checkWatchableEpisodes(req.tenant.models, watchable);
 *   await checkListEpisodes(req.tenant.models, listId);
 */

let traktClientRef = null;

/** Register the shared Trakt client (server wiring + tests). */
function configureEpisodeCheckService({ traktClient }) {
  traktClientRef = traktClient || null;
}

function getTraktClient() {
  if (!traktClientRef) {
    throw new Error('episode check service is not configured (missing trakt client)');
  }
  return traktClientRef;
}

/**
 * Highest episode number per season for a set of episode rows.
 * Keys are normalized to numbers (SQLite may return them as strings).
 * Rows with NULL/empty season or episode are junk and skipped — coercing
 * them (Number(null) === 0) would fabricate season 0 / episode 0 entries
 * that corrupt the diff and auto-advance ordering.
 * @param {Array<object>} episodes
 */
function episodeMapBySeason(episodes) {
  const map = {};
  episodes.forEach((e) => {
    if (e.season == null || e.season === '' || e.episode == null || e.episode === '') {
      return;
    }
    const season = Number(e.season);
    const episode = Number(e.episode);
    if (!Number.isFinite(season) || !Number.isFinite(episode)) {
      return;
    }
    map[season] = Math.max(map[season] || 0, episode);
  });
  return map;
}

/**
 * Create a Notification row for a watchable, keyed by its local list.
 * Notifications on rows without a list can never be displayed, so they are
 * skipped (converted installs and fresh adds always populate list_id).
 * @param {object} models
 * @param {object} watchable
 * @param {string} message
 */
async function addNotification(models, watchable, message) {
  if (watchable.list_id == null) {
    debug(`skipping notification for list-less watchable ${watchable.id}`);
    return null;
  }
  const created = await models.Notification.create({
    list_id: watchable.list_id,
    watchable_id: watchable.id,
    message,
  });
  return created;
}

/**
 * One show: fetch remote seasons, diff against local Episodes, create the
 * missing rows (findOrCreate so overlapping checks are harmless), and
 * notify on the diff:
 *   'new season'  when the remote max season grew beyond a non-empty local set
 *   'new episodes' when the latest season's highest episode number grew
 *
 * Fixes the two refreshEpisodes bugs: notification writes are awaited (never
 * pushed into an already-started Promise.all), and empty episode maps no
 * longer reach Math.max.
 *
 * @param {object} models tenant model registry
 * @param {object} watchable Watchable row (media_type 'show')
 * @returns {Promise<{created: number, notifications: string[]}>}
 */
async function checkWatchableEpisodes(models, watchable) {
  const notifications = [];
  let created = 0;
  if (!watchable || watchable.media_type !== 'show' || watchable.trakt_id == null) {
    return { created, notifications };
  }

  const existingEpisodes = await watchable.getEpisodes();
  const existingEpisodeMap = episodeMapBySeason(existingEpisodes);

  const seasons = await getTraktClient().getSeasons(watchable.trakt_id);
  const remoteEpisodeMap = {};

  for (let j = 0; j < seasons.length; j += 1) {
    const { episodes } = seasons[j];
    if (!Array.isArray(episodes)) {
      // eslint-disable-next-line no-continue
      continue;
    }
    for (let k = 0; k < episodes.length; k += 1) {
      const episode = episodes[k];
      // Unaired/specials payloads can carry null season/number; skipping
      // before coercion keeps junk S0E0 rows out of the DB.
      if (episode.season == null || episode.number == null) {
        // eslint-disable-next-line no-continue
        continue;
      }
      const seasonId = Number(episode.season);
      const episodeId = Number(episode.number);
      if (!Number.isFinite(seasonId) || !Number.isFinite(episodeId)) {
        // eslint-disable-next-line no-continue
        continue;
      }
      remoteEpisodeMap[seasonId] = Math.max(remoteEpisodeMap[seasonId] || 0, episodeId);

      const exists = existingEpisodes.some(
        (e) => Number(e.season) === seasonId && Number(e.episode) === episodeId,
      );
      if (!exists) {
        // findOrCreate: a concurrent check that inserted the same row
        // results in a no-op instead of a duplicate (unique index guards).
        // eslint-disable-next-line no-await-in-loop
        const [, wasCreated] = await models.Episode.findOrCreate({
          where: {
            watchable_id: watchable.id,
            season: seasonId,
            episode: episodeId,
          },
          defaults: {
            trakt_id: episode.ids?.trakt != null ? String(episode.ids.trakt) : null,
            title: episode.title || null,
          },
        });
        if (wasCreated) {
          created += 1;
        }
      }
    }
  }

  const remoteSeasons = Object.keys(remoteEpisodeMap).map(Number);
  if (remoteSeasons.length === 0) {
    // Show gone from Trakt (or empty): nothing to compare against.
    return { created, notifications };
  }
  const maxRemoteSeason = Math.max(...remoteSeasons);
  const localSeasons = Object.keys(existingEpisodeMap).map(Number);
  const maxExistingSeason = localSeasons.length ? Math.max(...localSeasons) : 0;

  if (maxExistingSeason > 0 && maxRemoteSeason > maxExistingSeason) {
    debug(`new season for ${watchable.title}`);
    const notified = await addNotification(models, watchable, 'new season');
    if (notified) {
      notifications.push('new season');
    }
  } else if (maxRemoteSeason === maxExistingSeason
    && remoteEpisodeMap[maxRemoteSeason] > (existingEpisodeMap[maxRemoteSeason] || 0)) {
    debug(`new episodes for ${watchable.title}`);
    const notified = await addNotification(models, watchable, 'new episodes');
    if (notified) {
      notifications.push('new episodes');
    }
  }

  return { created, notifications };
}

/**
 * Fill streaming_service_id from the stored play URL (cheap, local-only).
 * Moved off the deleted refresh pipeline; rides the list-level check.
 * @param {object} models
 * @param {number} listId
 */
async function syncStreamingServiceIds(models, listId) {
  const watchables = await models.Watchable.findAll({ where: { list_id: listId } });
  const saves = [];
  for (let i = 0; i < watchables.length; i += 1) {
    const w = watchables[i];
    const resolved = ProviderFactory.resolveStreamingServiceIdFromUrl(w.web_url);
    if (resolved !== w.streaming_service_id) {
      w.streaming_service_id = resolved;
      saves.push(w.save());
    }
  }
  if (saves.length > 0) {
    await Promise.all(saves);
  }
}

/**
 * Best-effort MotN subscription snapshots + play-URL backfill (cap MotN per
 * check). Moved off the deleted refresh pipeline; rides the list-level
 * check now and phase 3's standalone sweep after that.
 * @param {object} models
 * @param {number} listId
 * @param {{ maxItems?: number }} [opts]
 */
async function syncStaleStreamingSnapshots(models, listId, { maxItems = 15 } = {}) {
  let watchables;
  try {
    watchables = await models.Watchable.findAll({ where: { list_id: listId } });
  } catch (e) {
    debug('syncStaleStreamingSnapshots findAll failed', e);
    return;
  }

  // Cheap pass: fill missing play URLs from stored profile subscription links.
  for (let i = 0; i < watchables.length; i += 1) {
    const w = watchables[i];
    try {
      // eslint-disable-next-line no-await-in-loop
      await applyPlayUrlFromStoredSnapshot(w);
    } catch (e) {
      debug(`play url backfill failed watchable ${w.id}: ${e.message}`);
    }
  }

  // External MotN refresh is opt-in to avoid burning limited API quota automatically.
  const autoRefresh = String(process.env.STREAMING_AVAILABILITY_AUTO_REFRESH || '').trim().toLowerCase() === 'true';
  if (!autoRefresh) {
    debug('syncStaleStreamingSnapshots: skipping automatic MotN refresh (set STREAMING_AVAILABILITY_AUTO_REFRESH=true to enable)');
    return;
  }

  let refreshed = 0;
  for (let i = 0; i < watchables.length && refreshed < maxItems; i += 1) {
    const w = watchables[i];
    if (!needsMotNStreamingRefresh(w)) {
      // eslint-disable-next-line no-continue
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const out = await refreshWatchableStreamingSnapshot(models, w);
      if (out?.ok) {
        refreshed += 1;
      }
    } catch (e) {
      debug(`syncStaleStreamingSnapshots failed watchable ${w.id}: ${e.message}`);
    }
  }

  // Second backfill for rows MotN just wrote (or still missing after first pass).
  for (let i = 0; i < watchables.length; i += 1) {
    const w = watchables[i];
    try {
      // eslint-disable-next-line no-await-in-loop
      await applyPlayUrlFromStoredSnapshot(w);
    } catch (e) {
      debug(`play url backfill (post-MotN) failed watchable ${w.id}: ${e.message}`);
    }
  }
}

/**
 * Check every show on a list for new episodes (concurrency cap 5), then run
 * the streaming maintenance passes. This is the unit of work the phase-3
 * sweep script reuses unchanged.
 *
 * @param {object} models tenant model registry
 * @param {number|string} listId
 * @param {{ concurrency?: number }} [opts]
 * @returns {Promise<{checked: number, newNotifications: number}>}
 */
async function checkListEpisodes(models, listId, { concurrency = 5 } = {}) {
  const id = Number(listId);
  const shows = await models.Watchable.findAll({
    where: { list_id: id, media_type: 'show' },
  });

  let checked = 0;
  let newNotifications = 0;
  const failures = [];

  // Small worker pool: one show at a time per worker, cap 5 in flight.
  const runOne = async (watchable) => {
    try {
      const out = await checkWatchableEpisodes(models, watchable);
      checked += 1;
      newNotifications += out.notifications.length;
    } catch (e) {
      failures.push(watchable.id);
      debug(`episode check failed watchable ${watchable.id}: ${e.message}`);
      Sentry.captureException(e);
    }
  };
  let next = 0;
  const runWorker = async () => {
    while (next < shows.length) {
      const current = shows[next];
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      await runOne(current);
    }
  };
  const workerCount = Math.min(concurrency, shows.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  // Streaming maintenance rides the manual list-level check (phase 2) and
  // phase 3's sweep. Best-effort: never fails the check response.
  try {
    await syncStreamingServiceIds(models, id);
  } catch (e) {
    debug(`syncStreamingServiceIds failed list ${id}: ${e.message}`);
    Sentry.captureException(e);
  }
  try {
    await syncStaleStreamingSnapshots(models, id);
  } catch (e) {
    debug(`syncStaleStreamingSnapshots failed list ${id}: ${e.message}`);
    Sentry.captureException(e);
  }

  return { checked, newNotifications, failures: failures.length };
}

module.exports = {
  configureEpisodeCheckService,
  checkWatchableEpisodes,
  checkListEpisodes,
  syncStreamingServiceIds,
  syncStaleStreamingSnapshots,
  episodeMapBySeason,
};
