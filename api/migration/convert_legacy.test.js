// global test, expect, describe, it, jest, beforeAll, afterAll, afterEach
jest.mock('../auth/mailer', () => ({
  ...jest.requireActual('../auth/mailer'),
  sendLoginLinkEmail: jest.fn().mockResolvedValue({ delivered: false }),
}));
// Offline: the conversion's one-time list-name fetch uses the raw lib.
jest.mock('trakt.tv', () => jest.fn());

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TraktLib = require('trakt.tv');
const { convertLegacyInstall, fetchTraktListNames } = require('./convert_legacy');
const { createMetaDb } = require('../../models/meta');
const {
  configureTenantManager,
  runPendingMigrations,
} = require('../tenants/manager');
const { repoRoot } = require('../../tests/db_fixtures');
const {
  createLegacyDb,
  createLegacyUsersOnlyDb,
} = require('../../tests/legacy_fixture');

// Each conversion runs the full domain migration chain on a fresh SQLite
// file, several times per test.
jest.setTimeout(60000);

const domainsDir = path.join(repoRoot, 'migrations');
const metaDir = path.join(repoRoot, 'migrations', 'meta');

let manager;
let roots = [];
let savedAutomationKey;

function makePaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-convert-test-'));
  roots.push(root);
  return {
    root,
    dataDir: path.join(root, 'data'),
    legacyDb: path.join(root, 'legacy', 'watchlist.sqlite'),
  };
}

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function configure(dataDir) {
  manager = configureTenantManager({ dataDir, migrationsDir: domainsDir });
  return manager;
}

/** Reopen the control plane after convertLegacyInstall closed its own handle. */
async function openMeta(dataDir) {
  const handle = createMetaDb({ dataDir });
  await runPendingMigrations(handle.sequelize, metaDir);
  return handle;
}

beforeAll(() => {
  savedAutomationKey = process.env.AUTOMATION_API_KEY;
  // No automation token is minted unless a test opts in explicitly.
  delete process.env.AUTOMATION_API_KEY;
});

afterAll(() => {
  if (savedAutomationKey === undefined) {
    delete process.env.AUTOMATION_API_KEY;
  } else {
    process.env.AUTOMATION_API_KEY = savedAutomationKey;
  }
});

afterEach(async () => {
  if (manager) {
    await manager.closeAll();
    manager = null;
  }
  roots.forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
  roots = [];
  jest.restoreAllMocks();
});

describe('convertLegacyInstall', () => {
  it('converts a legacy install end-to-end', async () => {
    const { dataDir, legacyDb } = makePaths();
    const legacy = await createLegacyDb(legacyDb);
    await legacy.close();
    const originalHash = digest(legacyDb);

    const tenantManager = configure(dataDir);
    const result = await convertLegacyInstall({
      dataDir,
      legacyDb,
      email: '  Owner@Example.com ',
      traktNames: false,
    });

    expect(result.accountId).toBeGreaterThan(0);
    expect(result).toMatchObject({
      email: 'owner@example.com',
      lists: 2,
      watchables: 3,
      episodes: 2,
      notifications: 1,
      voteSessions: 1,
      automationToken: null,
    });
    // Atmosphere-only hard cutover: legacy email login link is no longer issued.
    expect(result.loginUrl).toBeNull();
    expect(result.legacyBackupPath).toBe(`${legacyDb}.bak`);
    expect(fs.existsSync(`${legacyDb}.bak`)).toBe(true);
    expect(digest(legacyDb)).toBe(originalHash);

    const { models } = await tenantManager.forAccount(result.accountId);
    const lists = await models.List.findAll({ order: [['position', 'ASC']] });
    expect(lists.map((row) => row.name)).toEqual(['List 1', 'List 2']);
    // Phase 3: list provenance is gone — local ids are authoritative.
    expect(lists.every((row) => row.trakt_list_id === undefined)).toBe(true);

    const watchables = await models.Watchable.findAll({ order: [['id', 'ASC']] });
    expect(watchables.map((row) => [row.id, row.list_id])).toEqual([
      [1, lists[0].id],
      [2, lists[0].id],
      [3, lists[1].id],
    ]);
    const episodes = await models.Episode.findAll({ order: [['id', 'ASC']] });
    expect(episodes.map((row) => row.id)).toEqual([11, 12]);
    expect(episodes[1].watched).toBe(false);
    const notification = await models.Notification.findOne();
    expect(notification.list_id).toBe(lists[0].id);
    const session = await models.VoteSession.findOne();
    expect(session.list_id).toBe(lists[0].id);
    expect(session.status).toBe('active');

    const metaHandle = createMetaDb({ dataDir });
    try {
      await runPendingMigrations(metaHandle.sequelize, metaDir);
      const account = await metaHandle.models.Account.findByPk(result.accountId);
      expect(account.role).toBe('admin');
      expect(account.email).toBe('owner@example.com');
      // Phase 3: no Trakt identity on the account — the legacy token
      // stayed in the legacy DB, never persisted into the new system.
      expect(account.trakt_id).toBeUndefined();
      expect(account.trakt_username).toBeUndefined();
      expect(account.trakt_access_token).toBeUndefined();
      expect(account.trakt_refresh_token).toBeUndefined();
      const index = await metaHandle.models.VoteCodeIndex.findOne({
        where: { code: session.code },
      });
      expect(index.vote_session_id).toBe(session.id);
      expect(index.account_id).toBe(result.accountId);
    } finally {
      await metaHandle.sequelize.close();
    }
  });

  it('refuses without force when the control plane already exists', async () => {
    const { dataDir, legacyDb } = makePaths();
    const legacy = await createLegacyDb(legacyDb);
    await legacy.close();
    configure(dataDir);

    const first = await convertLegacyInstall({
      dataDir, legacyDb, email: 'first@example.com', traktNames: false,
    });
    expect(first.accountId).toBeGreaterThan(0);

    await expect(convertLegacyInstall({
      dataDir, legacyDb, email: 'second@example.com', traktNames: false,
    })).rejects.toThrow(/control plane.*force/);
  });

  it('cleans up after a bad legacy DB and can then be re-run', async () => {
    const bad = makePaths();
    const brokenLegacy = await createLegacyUsersOnlyDb(bad.legacyDb);
    await brokenLegacy.close();
    configure(bad.dataDir);

    await expect(convertLegacyInstall({
      dataDir: bad.dataDir,
      legacyDb: bad.legacyDb,
      email: 'broken@example.com',
      traktNames: false,
    })).rejects.toThrow(/no such table|Watchables/);

    const afterFailure = await openMeta(bad.dataDir);
    try {
      expect(await afterFailure.models.Account.count()).toBe(0);
    } finally {
      await afterFailure.sequelize.close();
    }
    await manager.closeAll();
    manager = null;

    const good = makePaths();
    const legacy = await createLegacyDb(good.legacyDb);
    await legacy.close();
    const retryManager = configure(good.dataDir);
    const result = await convertLegacyInstall({
      dataDir: good.dataDir,
      legacyDb: good.legacyDb,
      email: 'retry@example.com',
      traktNames: false,
    });
    expect(result).toMatchObject({
      email: 'retry@example.com',
      lists: 2,
      watchables: 3,
      voteSessions: 1,
    });
    expect(await retryManager.forAccount(result.accountId)).toBeDefined();
  });
});

describe('fetchTraktListNames', () => {
  it('fetches names with the legacy token on the raw lib (phase 3)', async () => {
    const instance = {
      import_token: jest.fn().mockResolvedValue({}),
      users: {
        lists: {
          get: jest.fn().mockResolvedValue([{ ids: { trakt: 10 }, name: 'Watchlist' }]),
          collaborations: jest.fn().mockResolvedValue([{ ids: { trakt: 20 }, name: 'Shared' }]),
        },
      },
    };
    TraktLib.mockImplementationOnce(() => instance);

    const names = await fetchTraktListNames({ access_token: 'legacy-token', trakt_id: 5 });

    expect(instance.import_token).toHaveBeenCalledWith({ access_token: 'legacy-token' });
    expect(instance.users.lists.get).toHaveBeenCalledWith({ username: '5' });
    expect(instance.users.lists.collaborations).toHaveBeenCalledWith({ username: '5' });
    expect(names.get('10')).toBe('Watchlist');
    expect(names.get('20')).toBe('Shared');
  });

  it('degrades to an empty map without a legacy token or on failure', async () => {
    expect(await fetchTraktListNames(null)).toEqual(new Map());
    expect(await fetchTraktListNames({ access_token: null, trakt_id: 5 })).toEqual(new Map());

    TraktLib.mockImplementationOnce(() => ({
      import_token: jest.fn().mockRejectedValue(new Error('token expired')),
      users: { lists: {} },
    }));
    expect(await fetchTraktListNames({ access_token: 'dead', trakt_id: 5 })).toEqual(new Map());
  });
});
