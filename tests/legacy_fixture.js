// global module
/**
 * Programmatic single-user ("legacy") SQLite fixtures. Never derived from
 * real user data: every row below is fake and stable. Shared by the
 * conversion-core and auth-route tests.
 */
const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');

const USERS_DDL = `
  CREATE TABLE Users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trakt_id TEXT,
    username TEXT,
    name TEXT,
    access_token TEXT,
    refresh_token TEXT
  )`;

const WATCHABLES_DDL = `
  CREATE TABLE Watchables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    sortable_title TEXT,
    trakt_id TEXT,
    trakt_list_id TEXT,
    trakt_list_user_slug TEXT,
    justwatch_id TEXT,
    imdb_id TEXT,
    tmdb_id TEXT,
    image TEXT,
    media_type TEXT,
    last_played TEXT,
    added_at TEXT,
    comment TEXT,
    hidden INTEGER,
    local INTEGER,
    web_url TEXT,
    homepage TEXT,
    streaming_service_id TEXT,
    streaming_addon_id TEXT,
    streaming_options_json TEXT,
    streaming_checked_at TEXT,
    noautoadvance INTEGER,
    overview TEXT,
    year INTEGER,
    rogerebert_url TEXT,
    trailer_url TEXT,
    genres TEXT,
    moods TEXT,
    genres_locked INTEGER,
    createdAt TEXT,
    updatedAt TEXT
  )`;

const OTHER_TABLES_DDL = [
  `CREATE TABLE Episodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watchable_id INTEGER,
    trakt_id TEXT,
    season INTEGER,
    episode INTEGER,
    title TEXT,
    overview TEXT,
    watched INTEGER,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE Notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trakt_list_id TEXT,
    watchable_id INTEGER,
    message TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE People (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    avatar TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE WatchablePeople (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watchableId INTEGER,
    personId INTEGER,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE Moods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT,
    label TEXT,
    sort_order INTEGER,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE Genres (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT,
    label TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE GenreMoodMaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    genre_id INTEGER,
    mood_id INTEGER,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE Settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    googletv_host TEXT,
    googletv_port TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE UserStreamingAccess (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    country TEXT,
    directServiceIds TEXT,
    addonsByHost TEXT,
    receiversEnabled TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE VoteSessions (
    id TEXT PRIMARY KEY,
    code TEXT,
    trakt_list_id TEXT,
    trakt_list_user_slug TEXT,
    status TEXT,
    phase TEXT,
    service_type TEXT,
    current_watchable_id INTEGER,
    finalist_ids TEXT,
    excluded_ids TEXT,
    pool_ids TEXT,
    winner_watchable_id INTEGER,
    expires_at TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE VoteParticipants (
    id TEXT PRIMARY KEY,
    vote_session_id TEXT,
    display_name TEXT,
    joined_at TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
  `CREATE TABLE VoteCasts (
    id TEXT PRIMARY KEY,
    vote_session_id TEXT,
    participant_id TEXT,
    phase TEXT,
    watchable_id INTEGER,
    vote TEXT,
    createdAt TEXT,
    updatedAt TEXT
  )`,
];

function openDb(sqlitePath) {
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  return new Sequelize({
    dialect: 'sqlite',
    storage: sqlitePath,
    logging: false,
  });
}

async function insert(sequelize, table, row) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`;
  await sequelize.query(sql, { replacements: row });
}

/** A legacy DB with only Users — used to exercise failure cleanup. */
async function createLegacyUsersOnlyDb(sqlitePath) {
  const sequelize = openDb(sqlitePath);
  await sequelize.query(USERS_DDL);
  await insert(sequelize, 'Users', {
    id: 1,
    trakt_id: 'legacy-user-1',
    username: 'legacy-user',
    name: 'Legacy Owner',
    access_token: 'fake-access-token',
    refresh_token: 'fake-refresh-token',
  });
  return sequelize;
}

/**
 * Full fixture: 1 user, 3 watchables across two Trakt list ids ('10','20'),
 * 2 episodes, 1 notification, 1 person + join, 1 active vote session with a
 * future expiry. All tokens/identities are fake.
 * @param {string} sqlitePath
 * @returns {Promise<Sequelize>} open handle (caller closes it)
 */
async function createLegacyDb(sqlitePath) {
  const sequelize = await createLegacyUsersOnlyDb(sqlitePath);
  await sequelize.query(WATCHABLES_DDL);
  await Promise.all(OTHER_TABLES_DDL.map((ddl) => sequelize.query(ddl)));

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  const joinedAt = now.toISOString();

  await Promise.all([
    insert(sequelize, 'Watchables', {
      id: 1,
      title: 'Legacy Movie One',
      sortable_title: 'legacy movie one',
      trakt_id: '101',
      trakt_list_id: '10',
      trakt_list_user_slug: 'legacy-user',
      justwatch_id: null,
      imdb_id: 'tt0000101',
      tmdb_id: 101,
      image: null,
      media_type: 'movie',
      last_played: null,
      added_at: joinedAt,
      comment: null,
      hidden: 0,
      local: 0,
      web_url: 'https://example.com/watch/1',
      homepage: null,
      streaming_service_id: null,
      streaming_addon_id: null,
      streaming_options_json: null,
      streaming_checked_at: null,
      noautoadvance: 0,
      overview: 'An old movie.',
      year: 2001,
      rogerebert_url: null,
      trailer_url: null,
      genres: '["comedy"]',
      moods: '["light"]',
      genres_locked: 0,
    }),
    insert(sequelize, 'Watchables', {
      id: 2,
      title: 'Legacy Show Two',
      sortable_title: 'legacy show two',
      trakt_id: '102',
      trakt_list_id: '10',
      trakt_list_user_slug: 'legacy-user',
      justwatch_id: null,
      imdb_id: 'tt0000102',
      tmdb_id: 102,
      image: null,
      media_type: 'show',
      last_played: null,
      added_at: joinedAt,
      comment: null,
      hidden: 0,
      local: 0,
      web_url: null,
      homepage: null,
      streaming_service_id: null,
      streaming_addon_id: null,
      streaming_options_json: null,
      streaming_checked_at: null,
      noautoadvance: 0,
      overview: 'An old show.',
      year: 2002,
      rogerebert_url: null,
      trailer_url: null,
      genres: '["drama"]',
      moods: null,
      genres_locked: 0,
    }),
    insert(sequelize, 'Watchables', {
      id: 3,
      title: 'Legacy Movie Three',
      sortable_title: 'legacy movie three',
      trakt_id: '103',
      trakt_list_id: '20',
      trakt_list_user_slug: 'legacy-user',
      justwatch_id: null,
      imdb_id: 'tt0000103',
      tmdb_id: 103,
      image: null,
      media_type: 'movie',
      last_played: null,
      added_at: joinedAt,
      comment: null,
      hidden: 0,
      local: 0,
      web_url: null,
      homepage: null,
      streaming_service_id: null,
      streaming_addon_id: null,
      streaming_options_json: null,
      streaming_checked_at: null,
      noautoadvance: 0,
      overview: 'Another old movie.',
      year: 2003,
      rogerebert_url: null,
      trailer_url: null,
      genres: null,
      moods: null,
      genres_locked: 0,
    }),
    insert(sequelize, 'Episodes', {
      id: 11,
      watchable_id: 2,
      trakt_id: '201',
      season: 1,
      episode: 1,
      title: 'Pilot',
      overview: 'The first episode.',
      watched: 1,
    }),
    insert(sequelize, 'Episodes', {
      id: 12,
      watchable_id: 2,
      trakt_id: '202',
      season: 1,
      episode: 2,
      title: 'Second',
      overview: 'The second episode.',
      watched: 0,
    }),
    insert(sequelize, 'Notifications', {
      id: 1,
      trakt_list_id: '10',
      watchable_id: 2,
      message: 'New episodes.',
    }),
    insert(sequelize, 'People', {
      id: 1,
      name: 'Legacy Recommender',
      avatar: null,
    }),
    insert(sequelize, 'WatchablePeople', { id: 1, watchableId: 1, personId: 1 }),
    insert(sequelize, 'Moods', {
      id: 1, slug: 'light', label: 'Light', sort_order: 1,
    }),
    insert(sequelize, 'Genres', { id: 1, slug: 'comedy', label: 'Comedy' }),
    insert(sequelize, 'GenreMoodMaps', { id: 1, genre_id: 1, mood_id: 1 }),
    insert(sequelize, 'Settings', {
      id: 1,
      googletv_host: '192.0.2.10',
      googletv_port: '8008',
    }),
    insert(sequelize, 'UserStreamingAccess', {
      id: 1,
      country: 'us',
      directServiceIds: '[]',
      addonsByHost: '{}',
      receiversEnabled: '{}',
    }),
    insert(sequelize, 'VoteSessions', {
      id: '11111111-2222-3333-4444-555555555555',
      code: 'LEGACY01',
      trakt_list_id: '10',
      trakt_list_user_slug: 'legacy-user',
      status: 'active',
      phase: 'voting',
      service_type: 'adb-googletv',
      current_watchable_id: 1,
      finalist_ids: '[1]',
      excluded_ids: '[]',
      pool_ids: '[1,2,3]',
      winner_watchable_id: null,
      expires_at: expiresAt,
    }),
    insert(sequelize, 'VoteParticipants', {
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      vote_session_id: '11111111-2222-3333-4444-555555555555',
      display_name: 'Legacy Voter',
      joined_at: joinedAt,
    }),
    insert(sequelize, 'VoteCasts', {
      id: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff',
      vote_session_id: '11111111-2222-3333-4444-555555555555',
      participant_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      phase: 'voting',
      watchable_id: 1,
      vote: 'yes',
    }),
  ]);

  return sequelize;
}

module.exports = { createLegacyDb, createLegacyUsersOnlyDb };
