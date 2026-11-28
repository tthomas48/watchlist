#!/usr/bin/env node
/* eslint-disable no-console, no-restricted-syntax */
/**
 * Convert a legacy single-file install (data/watchlist.sqlite with a Users
 * table) to the multi-tenant layout (docs/multitenant/PHASE1_FOUNDATION.md §8):
 *
 *   ${DATA_DIR}/meta.sqlite                          control plane
 *   ${DATA_DIR}/tenants/{accountId}/watchlist.sqlite  domain DB
 *   ${DATA_DIR}/tenants/{accountId}/img/{local,people}/ per-user content
 *
 * Sequential row-by-row copy with awaited inserts — the natural shape for a
 * migration script, so the airbnb loop restrictions are disabled here.
 *
 * Usage:
 *   node scripts/migrate-single-user.js \
 *     [--data-dir DIR] [--legacy-db PATH] [--email ADDR] \
 *     [--no-trakt-names] [--force]
 *
 * Defaults: --legacy-db from SQLITE_STORAGE or data/watchlist.sqlite;
 * --email is prompted for when missing (there are no passwords anywhere —
 * the first login arrives by emailed/console-printed link).
 *
 * On failure the half-converted account/tenant is removed so the script can
 * simply be re-run; the legacy database is never modified (a copy is kept
 * as `watchlist.sqlite.bak` after a successful conversion).
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Sequelize } = require('sequelize');

const { createMetaDb } = require('../models/meta');
const { configureMetaDb } = require('../api/meta_db');
const {
  configureTenantManager,
  runPendingMigrations,
} = require('../api/tenants/manager');
const { issueLink } = require('../api/auth/auth_provider');
const { sha256Hex, generateApiToken } = require('../api/auth/account_tokens');

function parseArgs(argv) {
  const opts = {
    dataDir: process.env.DATA_DIR || 'data',
    legacyDb: process.env.SQLITE_STORAGE || path.join('data', 'watchlist.sqlite'),
    email: null,
    traktNames: true,
    force: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') {
      i += 1;
      opts.dataDir = argv[i];
    } else if (arg === '--legacy-db') {
      i += 1;
      opts.legacyDb = argv[i];
    } else if (arg === '--email') {
      i += 1;
      opts.email = argv[i];
    } else if (arg === '--no-trakt-names') {
      opts.traktNames = false;
    } else if (arg === '--force') {
      opts.force = true;
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

async function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.question(question, (value) => resolve(value && value.trim()));
  });
  rl.close();
  return answer;
}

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
    console.warn(`  ! malformed JSON in legacy row, using ${JSON.stringify(fallback)}`);
    return fallback;
  }
}

/**
 * Fetch real list names one last time with the legacy user's stored Trakt
 * token. Returns a Map<trakt_list_id, name>.
 */
async function fetchTraktListNames(legacyUser) {
  const names = new Map();
  if (!legacyUser || !legacyUser.access_token || !legacyUser.trakt_id) {
    return names;
  }
  try {
    // eslint-disable-next-line global-require
    const TraktClient = require('../api/traktclient');
    const client = new TraktClient(process.env.TRAKT_CLIENT_ID);
    await client.importToken(legacyUser.access_token);
    const [lists, collaborations] = [
      await client.getLists(String(legacyUser.trakt_id)),
      await client.getCollaborations(String(legacyUser.trakt_id)),
    ];
    lists.concat(collaborations).forEach((list) => {
      if (list?.ids?.trakt != null) {
        names.set(String(list.ids.trakt), list.name || `List ${list.ids.trakt}`);
      }
    });
    console.log(`Fetched ${names.size} Trakt list name(s).`);
  } catch (e) {
    console.warn(`Could not fetch Trakt list names (${e.message}); falling back to List N.`);
  }
  return names;
}

/** Revert everything the conversion created (failure path only). */
async function cleanupFailedConversion(state) {
  if (state.legacySequelize) {
    await state.legacySequelize.close().catch(() => {});
  }
  if (state.manager) {
    await state.manager.closeAll().catch(() => {});
  }
  if (state.tenantPath && !state.tenantDirPreexisting) {
    fs.rmSync(path.dirname(state.tenantPath), { recursive: true, force: true });
  }
  if (state.account) {
    await state.account.destroy().catch(() => {});
  }
  if (state.meta) {
    await state.meta.sequelize.close().catch(() => {});
  }
  if (state.createdMeta && !state.metaPreexisting) {
    fs.rmSync(state.metaPath, { force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  const state = {
    legacySequelize: null,
    meta: null,
    manager: null,
    account: null,
    tenantPath: null,
    tenantDirPreexisting: false,
    metaPath: null,
    metaPreexisting: false,
    createdMeta: false,
  };

  try {
    if (!fs.existsSync(opts.legacyDb)) {
      throw new Error(`Legacy database not found: ${opts.legacyDb} (run from the repo root, or pass --legacy-db)`);
    }

    const email = normalizeEmail(opts.email) || normalizeEmail(await prompt('Account email: '));
    if (!email) {
      throw new Error('A valid email is required (there are no passwords — the first login link goes there).');
    }

    const dataDir = path.resolve(opts.dataDir);
    fs.mkdirSync(dataDir, { recursive: true });
    state.metaPath = path.join(dataDir, 'meta.sqlite');
    state.metaPreexisting = fs.existsSync(state.metaPath);
    if (state.metaPreexisting && !opts.force) {
      throw new Error(`Control plane already exists at ${state.metaPath} (pass --force to add an account to it)`);
    }

    console.log(`Legacy DB:  ${opts.legacyDb}`);
    console.log(`Data dir:   ${dataDir}`);

    state.legacySequelize = new Sequelize({
      dialect: 'sqlite',
      storage: opts.legacyDb,
      logging: false,
    });
    const legacy = state.legacySequelize;

    // 1. Control plane.
    state.meta = createMetaDb({ dataDir });
    state.createdMeta = true;
    configureMetaDb(state.meta);
    await runPendingMigrations(state.meta.sequelize, path.resolve(__dirname, '../migrations/meta'));
    const { models: metaModels } = state.meta;

    // 2. Account (admin). Carry the legacy Trakt identity + tokens so the
    //    transitional phase-1 list flows keep working.
    const legacyUsers = await selectAll(legacy, 'SELECT * FROM Users ORDER BY id LIMIT 1');
    if ((await selectAll(legacy, 'SELECT COUNT(*) AS c FROM Users'))[0].c > 1) {
      console.warn('Legacy DB has multiple Users rows; converting only the first.');
    }
    const legacyUser = legacyUsers[0] || null;
    state.account = await metaModels.Account.create({
      email,
      display_name: legacyUser?.name || null,
      role: 'admin',
      trakt_id: legacyUser?.trakt_id != null ? String(legacyUser.trakt_id) : null,
      trakt_username: legacyUser?.username || null,
      trakt_access_token: legacyUser?.access_token || null,
      trakt_refresh_token: legacyUser?.refresh_token || null,
    });
    console.log(`Created account ${state.account.id} (${email})${legacyUser ? ' with legacy Trakt tokens' : ''}`);

    // 3. Tenant DB (runs the full domain migration chain lazily).
    state.manager = configureTenantManager({
      dataDir,
      migrationsDir: path.resolve(__dirname, '../migrations'),
    });
    state.tenantPath = state.manager.tenantPath(state.account.id);
    state.tenantDirPreexisting = fs.existsSync(state.tenantPath);
    if (state.tenantDirPreexisting && !opts.force) {
      throw new Error(`Tenant dir already exists: ${path.dirname(state.tenantPath)} (pass --force to reuse it)`);
    }
    const tenant = await state.manager.forAccount(state.account.id);
    const { models } = tenant;

    // 4. Lists from distinct trakt_list_id values; names from Trakt when possible.
    const traktNames = opts.traktNames ? await fetchTraktListNames(legacyUser) : new Map();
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
        name: traktNames.get(traktListId) || `List ${position + 1}`,
        position,
        trakt_list_id: traktListId,
      });
      traktListIdToListId.set(traktListId, list.id);
      position += 1;
    }
    /* eslint-enable no-await-in-loop */
    console.log(`Created ${traktListIdToListId.size} list(s).`);

    // 5. Domain rows. Primary keys are preserved: legacy rows reference each
    //    other by id (episodes → watchables, joins, vote pools), and gaps in
    //    the legacy id sequence would corrupt those references otherwise.
    const watchables = await selectAll(legacy, 'SELECT * FROM Watchables ORDER BY id');
    /* eslint-disable no-await-in-loop */
    for (const w of watchables) {
      await models.Watchable.create({
        id: w.id,
        title: w.title,
        sortable_title: w.sortable_title,
        trakt_id: w.trakt_id,
        trakt_list_id: w.trakt_list_id,
        trakt_list_user_slug: w.trakt_list_user_slug,
        list_id: traktListIdToListId.get(String(w.trakt_list_id)) || null,
        justwatch_id: w.justwatch_id,
        imdb_id: w.imdb_id,
        tmdb_id: w.tmdb_id,
        image: w.image,
        media_type: w.media_type,
        last_played: w.last_played,
        added_at: w.added_at,
        comment: w.comment,
        hidden: w.hidden,
        local: w.local,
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
    console.log(`Copied ${watchables.length} watchable(s).`);

    const episodes = await selectAll(legacy, 'SELECT * FROM Episodes ORDER BY id');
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
    console.log(`Copied ${episodes.length} episode(s).`);

    const notifications = await selectAll(legacy, 'SELECT * FROM Notifications ORDER BY id');
    for (const n of notifications) {
      await models.Notification.create({
        trakt_list_id: n.trakt_list_id,
        list_id: traktListIdToListId.get(String(n.trakt_list_id)) || null,
        watchable_id: n.watchable_id,
        message: n.message,
      });
    }
    console.log(`Copied ${notifications.length} notification(s).`);

    const people = await selectAll(legacy, 'SELECT * FROM People ORDER BY id');
    for (const p of people) {
      await models.Person.create({ id: p.id, name: p.name, avatar: p.avatar });
    }
    const watchablePeople = await selectAll(legacy, 'SELECT * FROM WatchablePeople');
    for (const wp of watchablePeople) {
      await models.WatchablePerson.create({ watchableId: wp.watchableId, personId: wp.personId });
    }
    console.log(`Copied ${people.length} person(s), ${watchablePeople.length} join row(s).`);

    // Moods/Genres catalogs: the fresh tenant DB was seeded with defaults by
    // the migration chain; replace wholesale with the legacy catalog (which
    // includes the defaults plus any user customization).
    const moods = await selectAll(legacy, 'SELECT * FROM Moods ORDER BY id');
    const genres = await selectAll(legacy, 'SELECT * FROM Genres ORDER BY id');
    const moodMap = await selectAll(legacy, 'SELECT * FROM GenreMoodMaps ORDER BY id');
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
    for (const gm of moodMap) {
      await models.GenreMoodMap.create({
        genre_id: legacyGenreIdToNew.get(gm.genre_id),
        mood_id: legacyMoodIdToNew.get(gm.mood_id),
      });
    }
    console.log(`Copied catalog: ${moods.length} mood(s), ${genres.length} genre(s), ${moodMap.length} mapping(s).`);

    const settings = (await selectAll(legacy, 'SELECT * FROM Settings LIMIT 1'))[0];
    if (settings) {
      await models.Settings.create({
        googletv_host: settings.googletv_host,
        googletv_port: settings.googletv_port,
      });
      console.log('Copied settings.');
    }

    const access = (await selectAll(legacy, 'SELECT * FROM UserStreamingAccess LIMIT 1'))[0];
    if (access) {
      await models.UserStreamingAccess.create({
        country: access.country,
        directServiceIds: access.directServiceIds,
        addonsByHost: access.addonsByHost,
        receiversEnabled: access.receiversEnabled,
      });
      console.log('Copied streaming access profile.');
    }

    // Vote sessions: ids preserved so participant/cast references stay valid.
    const sessions = await selectAll(legacy, 'SELECT * FROM VoteSessions');
    const participants = await selectAll(legacy, 'SELECT * FROM VoteParticipants');
    const casts = await selectAll(legacy, 'SELECT * FROM VoteCasts');
    for (const s of sessions) {
      const created = await models.VoteSession.create({
        id: s.id,
        code: s.code,
        trakt_list_id: s.trakt_list_id,
        trakt_list_user_slug: s.trakt_list_user_slug,
        list_id: traktListIdToListId.get(String(s.trakt_list_id)) || null,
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
      // Index non-expired codes in the control plane so open joins resolve.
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
          console.warn(`  ! vote code ${created.code} already indexed; skipping index row`);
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
    console.log(`Copied ${sessions.length} vote session(s), ${participants.length} participant(s), ${casts.length} cast(s).`);
    /* eslint-enable no-await-in-loop */

    // 6. Mint an API token when the legacy automation env was set (TV clients).
    if (process.env.AUTOMATION_API_KEY) {
      const token = generateApiToken();
      await metaModels.ApiToken.create({
        account_id: state.account.id,
        token_hash: sha256Hex(token),
        label: 'migrated-automation',
      });
      console.log('\nAutomation API token minted (for the TV app, replaces AUTOMATION_API_KEY):');
      console.log(`  ${token}\n`);
    }

    // 7. Images: copy per-user content into the tenant dir. The shared
    //    img/trakt cache stays where it is.
    const legacyLocalDir = path.join(path.dirname(opts.legacyDb), 'img', 'local');
    const legacyPeopleDir = path.join(path.dirname(opts.legacyDb), 'img', 'people');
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
    console.log(`Copied ${localCopied} poster file(s), ${peopleCopied} avatar file(s).`);

    await legacy.close();
    await state.manager.closeAll();

    // 8. Park a copy of the legacy file next to the new layout (the legacy
    //    file itself is left untouched so nothing is ever destroyed).
    const backupPath = `${opts.legacyDb}.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(opts.legacyDb, backupPath);
      console.log(`Legacy database backup kept at ${backupPath}`);
    }

    // 9. First login link for the new account (console fallback prints it).
    await issueLink(state.account, 'login');
    console.log('\nConversion complete. Open the sign-in link above (or check your email) to log in.');

    await state.meta.sequelize.close();
  } catch (e) {
    if (state.account || state.createdMeta) {
      console.error('Conversion failed — removing the partially converted account/tenant so you can re-run.');

      await cleanupFailedConversion(state);
    }
    throw e;
  }
}

main().catch((e) => {
  console.error('Conversion failed:', e.message || e);
  process.exit(1);
});
