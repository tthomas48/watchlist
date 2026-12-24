/* eslint-disable no-restricted-syntax */
/**
 * Conversion core for legacy single-user installs
 * (docs/multitenant/PHASE2_LOCAL_LISTS.md §8, carried from phase 1 §8).
 *
 * Sequential row-by-row copy with awaited inserts — the natural shape for a
 * conversion — so the airbnb loop restrictions are disabled in this file.
 *
 * Converts a legacy single-file DB (data/watchlist.sqlite with a Users
 * table) to the multi-tenant layout:
 *
 *   ${DATA_DIR}/meta.sqlite                          control plane
 *   ${DATA_DIR}/tenants/{accountId}/watchlist.sqlite domain DB
 *   ${DATA_DIR}/tenants/{accountId}/img/{local,people}/ per-user content
 *
 * No console output — the CLI wrapper (scripts/migrate-single-user.js)
 * prints; the first-run web wizard (POST /api/auth/migrate) responds. On
 * failure everything this run created is removed so it can simply be
 * re-run; the legacy database is never modified (a copy is kept as
 * `watchlist.sqlite.bak` after a successful conversion).
 *
 * Callers may inject the process singletons they already own:
 *   meta    — { sequelize, models } control-plane handle (server: metaDb()).
 *            Created here when omitted.
 * The tenant manager singleton (tenantManager()) is used as configured by
 * the process (server boot / CLI) and never closed here.
 */

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const debug = require('debug')('watchlist:migration');
const { Sequelize } = require('sequelize');
const { createMetaDb } = require('../../models/meta');
const { configureMetaDb } = require('../meta_db');
const { runPendingMigrations, tenantManager } = require('../tenants/manager');
const { sha256Hex, generateApiToken } = require('../auth/account_tokens');
const paths = require('../paths');

const repoRoot = path.resolve(__dirname, '../..');
const META_MIGRATIONS_DIR = path.join(repoRoot, 'migrations', 'meta');

/** Server-resolved default for a legacy DB (never client-supplied). */
function defaultLegacyDbPath() {
  return process.env.SQLITE_STORAGE || path.join(paths.dataDir(), 'watchlist.sqlite');
}

/**
 * Cheap read-only check that a file at the default legacy path really is
 * one. The conversion needs a legacy `Users` table, so a stray
 * `watchlist.sqlite` — an interrupted copy, or the schema-only file the
 * pre-phase-5 `sequelize-cli db:migrate` start step used to leave on every
 * fresh install — must not flip the first-run wizard into conversion mode.
 * Never rejects: unreadable/corrupt files are simply not legacy; the
 * fresh-account path stays reachable and the CLI's `--legacy-db` covers
 * odd cases.
 * @param {string} dbPath
 * @returns {Promise<boolean>}
 */
function looksLikeLegacyDb(dbPath) {
  return new Promise((resolve) => {
    try {
      const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (openErr) => {
        if (openErr) {
          resolve(false);
          return;
        }
        db.get(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'Users'",
          (queryErr, row) => {
            db.close();
            resolve(!queryErr && Boolean(row));
          },
        );
      });
    } catch (e) {
      debug(`legacy detection failed for ${dbPath}: ${e.message}`);
      resolve(false);
    }
  });
}

/** @param {unknown} raw @returns {string|null} normalized email or null when invalid */
function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function selectAll(sequelize, sql) {
  return sequelize.query(sql, { type: Sequelize.QueryTypes.SELECT });
}

/** JSON.parse that never throws (malformed legacy data degrades to null). */
function safeJson(value, fallback = null) {
  if (value == null || value === '') {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch {
    debug(`malformed JSON in legacy row, using ${JSON.stringify(fallback)}`);
    return fallback;
  }
}

/**
 * Fetch real list names one last time with the legacy user's stored Trakt
 * token. The token comes from the legacy DB file, is used transiently, and
 * is never persisted into the new system (phase 3 deleted the account
 * columns it used to land in). Implemented directly on the raw trakt.tv
 * lib because the shared TraktClient's list methods are gone. Returns a
 * Map<trakt_list_id, name>; failures degrade to an empty map (callers fall
 * back to "List N").
 * @param {object|null} legacyUser
 */
async function fetchTraktListNames(legacyUser) {
  const names = new Map();
  if (!legacyUser || !legacyUser.access_token || !legacyUser.trakt_id) {
    return names;
  }
  try {
    // eslint-disable-next-line global-require
    const Trakt = require('trakt.tv');
    const client = new Trakt({ client_id: process.env.TRAKT_CLIENT_ID });
    await client.import_token({ access_token: legacyUser.access_token });
    const [lists, collaborations] = [
      await client.users.lists.get({ username: String(legacyUser.trakt_id) }),
      await client.users.lists.collaborations({ username: String(legacyUser.trakt_id) }),
    ];
    lists.concat(collaborations).forEach((list) => {
      if (list?.ids?.trakt != null) {
        names.set(String(list.ids.trakt), list.name || `List ${list.ids.trakt}`);
      }
    });
    debug(`fetched ${names.size} Trakt list name(s)`);
  } catch (e) {
    debug(`could not fetch Trakt list names (${e.message}); falling back to List N`);
  }
  return names;
}

/** Revert everything the conversion created (failure path only). */
async function cleanupFailedConversion(state) {
  if (state.legacySequelize) {
    await state.legacySequelize.close().catch(() => {});
  }
  if (state.tenantPath && !state.tenantDirPreexisting) {
    fs.rmSync(path.dirname(state.tenantPath), { recursive: true, force: true });
  }
  if (state.account) {
    await state.account.destroy().catch(() => {});
  }
  if (state.meta && state.createdMeta) {
    await state.meta.sequelize.close().catch(() => {});
    if (!state.metaPreexisting) {
      fs.rmSync(state.metaPath, { force: true });
    }
  }
}

/**
 * Convert a legacy single-user install.
 *
 * @param {{
 *   dataDir: string,
 *   legacyDb: string,
 *   email: string,
 *   traktNames?: boolean,
 *   force?: boolean,
 *   meta?: { sequelize: object, models: object } | null,
 * }} opts
 * @returns {Promise<{
 *   accountId: number, email: string, loginUrl: string,
 *   lists: number, watchables: number, episodes: number, notifications: number,
 *   people: number, watchablePeople: number, voteSessions: number,
 *   posterFiles: number, avatarFiles: number,
 *   automationToken: string|null, legacyBackupPath: string|null,
 * }>}
 */
async function convertLegacyInstall({
  dataDir,
  legacyDb,
  email,
  traktNames = true,
  force = false,
  meta = null,
}) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    throw new Error('a valid email is required (there are no passwords — the first login link goes there)');
  }
  if (!fs.existsSync(legacyDb)) {
    throw new Error(`legacy database not found: ${legacyDb}`);
  }

  const state = {
    legacySequelize: null,
    meta: meta || null,
    createdMeta: false,
    metaPath: path.join(dataDir, 'meta.sqlite'),
    metaPreexisting: false,
    manager: null,
    account: null,
    tenantPath: null,
    tenantDirPreexisting: false,
  };

  try {
    const resolvedDataDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDataDir, { recursive: true });

    // 1. Control plane (use the injected handle when the caller owns one —
    //    the web wizard runs inside the live server).
    if (!state.meta) {
      state.metaPreexisting = fs.existsSync(state.metaPath);
      if (state.metaPreexisting && !force) {
        throw new Error(`control plane already exists at ${state.metaPath} (pass force to add an account to it)`);
      }
      state.meta = createMetaDb({ dataDir: resolvedDataDir });
      state.createdMeta = true;
      configureMetaDb(state.meta);
    }
    const metaDbHandle = state.meta;
    await runPendingMigrations(metaDbHandle.sequelize, META_MIGRATIONS_DIR);
    const metaModels = metaDbHandle.models;

    // 2. Legacy DB: read-only source.
    state.legacySequelize = new Sequelize({
      dialect: 'sqlite',
      storage: legacyDb,
      logging: false,
    });
    const legacy = state.legacySequelize;
    let legacyUser = null;
    try {
      const legacyUsers = await selectAll(legacy, 'SELECT * FROM Users ORDER BY id LIMIT 1');
      legacyUser = legacyUsers[0] || null;
      if (!legacyUser) {
        throw new Error('legacy database has no Users rows (nothing to convert)');
      }
    } catch (e) {
      if (String(e.message).includes('no such table')) {
        throw new Error(`not a legacy single-user database (no Users table): ${legacyDb}`);
      }
      throw e;
    }
    const legacyUserCount = (await selectAll(legacy, 'SELECT COUNT(*) AS c FROM Users'))[0].c;
    if (legacyUserCount > 1) {
      debug('legacy DB has multiple Users rows; converting only the first');
    }

    // 3. Account (admin). Email is the only identity (phase 3): the legacy
    //    Trakt token stays in the legacy DB — the new system never stores it.
    state.account = await metaModels.Account.create({
      email: normalizedEmail,
      display_name: legacyUser.name || null,
      role: 'admin',
    });

    // 4. Tenant DB (runs the domain migration chain lazily).
    const manager = tenantManager();
    state.tenantPath = manager.tenantPath(state.account.id);
    state.tenantDirPreexisting = fs.existsSync(state.tenantPath);
    if (state.tenantDirPreexisting && !force) {
      throw new Error(`tenant dir already exists: ${path.dirname(state.tenantPath)} (pass force to reuse it)`);
    }
    const tenant = await manager.forAccount(state.account.id);
    const { models } = tenant;

    // 5. Lists from distinct trakt_list_id values; names from Trakt when
    //    possible. list_id backfill map for rows below. Legacy rows
    //    without a trakt_list_id (pre-phase-2 "Local only" adds) would
    //    otherwise convert to list_id = null and be invisible everywhere —
    //    bucket them into a fallback "Local" list.
    const traktNameMap = traktNames ? await fetchTraktListNames(legacyUser) : new Map();
    const listRows = await selectAll(
      legacy,
      "SELECT DISTINCT trakt_list_id FROM Watchables WHERE trakt_list_id IS NOT NULL AND trakt_list_id != ''",
    );
    const traktListIdToListId = new Map();
    let position = 0;
    /* eslint-disable no-await-in-loop */
    for (const row of listRows) {
      const traktListId = String(row.trakt_list_id);
      const list = await models.List.create({
        name: traktNameMap.get(traktListId) || `List ${position + 1}`,
        position,
      });
      traktListIdToListId.set(traktListId, list.id);
      position += 1;
    }
    const localOnlyRows = await selectAll(
      legacy,
      "SELECT COUNT(*) AS c FROM Watchables WHERE trakt_list_id IS NULL OR trakt_list_id = ''",
    );
    let localListId = null;
    if (localOnlyRows[0].c > 0) {
      const localList = await models.List.create({
        name: 'Local',
        description: 'Titles added locally (not linked to Trakt)',
        position,
      });
      localListId = localList.id;
      position += 1;
    }
    /** Map a legacy trakt_list_id (or its absence) to a local list id. */
    const mapListId = (traktListId) => {
      if (traktListId == null || String(traktListId).trim() === '') {
        return localListId;
      }
      return traktListIdToListId.get(String(traktListId)) || null;
    };
    /* eslint-enable no-await-in-loop */

    // 6. Domain rows. Primary keys are preserved: legacy rows reference
    //    each other by id (episodes → watchables, joins, vote pools).
    const watchables = await selectAll(legacy, 'SELECT * FROM Watchables ORDER BY id');
    /* eslint-disable no-await-in-loop */
    for (const w of watchables) {
      await models.Watchable.create({
        id: w.id,
        title: w.title,
        sortable_title: w.sortable_title,
        trakt_id: w.trakt_id,
        list_id: mapListId(w.trakt_list_id),
        justwatch_id: w.justwatch_id,
        imdb_id: w.imdb_id,
        tmdb_id: w.tmdb_id,
        image: w.image,
        media_type: w.media_type,
        last_played: w.last_played,
        added_at: w.added_at,
        comment: w.comment,
        hidden: w.hidden,
        web_url: w.web_url,
        homepage: w.homepage,
        streaming_service_id: w.streaming_service_id,
        streaming_addon_id: w.streaming_addon_id,
        streaming_options_json: w.streaming_options_json,
        streaming_checked_at: w.streaming_checked_at,
        noautoadvance: w.noautoadvance,
        overview: w.overview,
        year: w.year,
        rogerebert_url: w.rogerebert_url,
        trailer_url: w.trailer_url,
        genres: safeJson(w.genres),
        moods: safeJson(w.moods),
        genres_locked: Boolean(w.genres_locked),
      });
    }

    // Dedupe on read: the fresh tenant DB already carries the phase-2
    // unique index on (watchable_id, season, episode), and legacy DBs
    // (the migration's own rationale) could contain duplicates from the
    // old never-enforced refresh paths — copying them as-is would fail
    // the whole conversion against that index, unrecoverably.
    const episodeTotal = (await selectAll(legacy, 'SELECT COUNT(*) AS c FROM Episodes'))[0].c;
    const episodes = await selectAll(
      legacy,
      'SELECT * FROM Episodes WHERE id IN ('
      + 'SELECT MIN(id) FROM Episodes GROUP BY watchable_id, season, episode'
      + ') ORDER BY id',
    );
    for (const e of episodes) {
      await models.Episode.create({
        id: e.id,
        watchable_id: e.watchable_id,
        trakt_id: e.trakt_id,
        season: e.season,
        episode: e.episode,
        title: e.title,
        overview: e.overview,
        watched: Boolean(e.watched),
      });
    }

    const notifications = await selectAll(legacy, 'SELECT * FROM Notifications ORDER BY id');
    for (const n of notifications) {
      await models.Notification.create({
        list_id: mapListId(n.trakt_list_id),
        watchable_id: n.watchable_id,
        message: n.message,
      });
    }

    const people = await selectAll(legacy, 'SELECT * FROM People ORDER BY id');
    for (const p of people) {
      await models.Person.create({ id: p.id, name: p.name, avatar: p.avatar });
    }
    const watchablePeople = await selectAll(legacy, 'SELECT * FROM WatchablePeople');
    for (const wp of watchablePeople) {
      await models.WatchablePerson.create({ watchableId: wp.watchableId, personId: wp.personId });
    }

    // Moods/Genres catalogs: the fresh tenant DB was seeded with defaults
    // by the migration chain; replace wholesale with the legacy catalog
    // (which includes the defaults plus any user customization).
    const moods = await selectAll(legacy, 'SELECT * FROM Moods ORDER BY id');
    const genres = await selectAll(legacy, 'SELECT * FROM Genres ORDER BY id');
    const moodMapRows = await selectAll(legacy, 'SELECT * FROM GenreMoodMaps ORDER BY id');
    await models.GenreMoodMap.destroy({ where: {}, truncate: true });
    await models.Mood.destroy({ where: {}, truncate: true });
    await models.Genre.destroy({ where: {}, truncate: true });
    const legacyMoodIdToNew = new Map();
    for (const m of moods) {
      const created = await models.Mood.create({
        slug: m.slug, label: m.label, sort_order: m.sort_order || 0,
      });
      legacyMoodIdToNew.set(m.id, created.id);
    }
    const legacyGenreIdToNew = new Map();
    for (const g of genres) {
      const created = await models.Genre.create({ slug: g.slug, label: g.label });
      legacyGenreIdToNew.set(g.id, created.id);
    }
    for (const gm of moodMapRows) {
      await models.GenreMoodMap.create({
        genre_id: legacyGenreIdToNew.get(gm.genre_id),
        mood_id: legacyMoodIdToNew.get(gm.mood_id),
      });
    }

    const settings = (await selectAll(legacy, 'SELECT * FROM Settings LIMIT 1'))[0];
    if (settings) {
      await models.Settings.create({
        googletv_host: settings.googletv_host,
        googletv_port: settings.googletv_port,
      });
    }

    const access = (await selectAll(legacy, 'SELECT * FROM UserStreamingAccess LIMIT 1'))[0];
    if (access) {
      await models.UserStreamingAccess.create({
        country: access.country,
        directServiceIds: access.directServiceIds,
        addonsByHost: access.addonsByHost,
        receiversEnabled: access.receiversEnabled,
      });
    }

    // Vote sessions: ids preserved so participant/cast references stay
    // valid. Non-expired codes are indexed in the control plane so open
    // joins resolve.
    const sessions = await selectAll(legacy, 'SELECT * FROM VoteSessions');
    const participants = await selectAll(legacy, 'SELECT * FROM VoteParticipants');
    const casts = await selectAll(legacy, 'SELECT * FROM VoteCasts');
    for (const s of sessions) {
      const created = await models.VoteSession.create({
        id: s.id,
        code: s.code,
        // trakt_list_id / trakt_list_user_slug are phase-2-dropped columns;
        // the local list key is what converts.
        list_id: mapListId(s.trakt_list_id),
        status: s.status,
        phase: s.phase,
        service_type: s.service_type,
        current_watchable_id: s.current_watchable_id,
        finalist_ids: safeJson(s.finalist_ids, []),
        excluded_ids: safeJson(s.excluded_ids, []),
        pool_ids: safeJson(s.pool_ids, []),
        winner_watchable_id: s.winner_watchable_id,
        expires_at: s.expires_at,
      });
      if (created.status !== 'complete' && new Date(created.expires_at) > new Date()) {
        try {
          await metaModels.VoteCodeIndex.create({
            code: created.code,
            account_id: state.account.id,
            vote_session_id: created.id,
            expires_at: created.expires_at,
          });
        } catch (e) {
          if (e?.name !== 'SequelizeUniqueConstraintError') {
            throw e;
          }
          debug(`vote code ${created.code} already indexed; skipping index row`);
        }
      }
    }
    for (const p of participants) {
      await models.VoteParticipant.create({
        id: p.id,
        vote_session_id: p.vote_session_id,
        display_name: p.display_name,
        joined_at: p.joined_at,
      });
    }
    for (const c of casts) {
      await models.VoteCast.create({
        id: c.id,
        vote_session_id: c.vote_session_id,
        participant_id: c.participant_id,
        phase: c.phase,
        watchable_id: c.watchable_id,
        vote: c.vote,
      });
    }
    /* eslint-enable no-await-in-loop */

    // 7. Mint an API token when the legacy automation env was set (TV
    //    clients). Returned once — the CLI prints it; the web route logs
    //    it server-side (it never goes into an HTTP response).
    let automationToken = null;
    if (process.env.AUTOMATION_API_KEY) {
      automationToken = generateApiToken();
      await metaModels.ApiToken.create({
        account_id: state.account.id,
        token_hash: sha256Hex(automationToken),
        label: 'migrated-automation',
      });
    }

    // 8. Images: copy per-user content into the tenant dir. The shared
    //    img/trakt cache stays where it is.
    const legacyLocalDir = path.join(path.dirname(legacyDb), 'img', 'local');
    const legacyPeopleDir = path.join(path.dirname(legacyDb), 'img', 'people');
    const copyDir = (from, to) => {
      if (!fs.existsSync(from)) {
        return 0;
      }
      fs.mkdirSync(to, { recursive: true });
      let n = 0;
      fs.readdirSync(from).forEach((file) => {
        fs.copyFileSync(path.join(from, file), path.join(to, file));
        n += 1;
      });
      return n;
    };
    const localCopied = copyDir(legacyLocalDir, path.join(path.dirname(state.tenantPath), 'img', 'local'));
    const peopleCopied = copyDir(legacyPeopleDir, path.join(path.dirname(state.tenantPath), 'img', 'people'));

    await legacy.close();

    // 9. Park a copy of the legacy file next to the new layout (the legacy
    //    file itself is left untouched so nothing is ever destroyed).
    const backupPath = `${legacyDb}.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(legacyDb, backupPath);
    }

    // 10. Optional legacy login link (email-link auth removed in Atmosphere-only mode).
    let loginUrl = null;
    try {
      // eslint-disable-next-line global-require
      const auth = require('../auth/auth_provider');
      if (typeof auth.issueLink === 'function') {
        loginUrl = await auth.issueLink(state.account, 'login');
      }
    } catch (e) {
      // Atmosphere-only installs do not use email login links.
      loginUrl = null;
    }

    if (state.createdMeta) {
      await state.meta.sequelize.close();
    }

    return {
      accountId: state.account.id,
      email: normalizedEmail,
      loginUrl,
      lists: traktListIdToListId.size + (localListId ? 1 : 0),
      localOnlyWatchables: localOnlyRows[0].c,
      watchables: watchables.length,
      episodes: episodes.length,
      duplicateEpisodesSkipped: episodeTotal - episodes.length,
      notifications: notifications.length,
      people: people.length,
      watchablePeople: watchablePeople.length,
      voteSessions: sessions.length,
      posterFiles: localCopied,
      avatarFiles: peopleCopied,
      automationToken,
      legacyBackupPath: fs.existsSync(backupPath) ? backupPath : null,
    };
  } catch (e) {
    await cleanupFailedConversion(state);
    throw e;
  }
}

module.exports = {
  convertLegacyInstall,
  defaultLegacyDbPath,
  looksLikeLegacyDb,
  normalizeEmail,
  fetchTraktListNames,
};
