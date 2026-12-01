// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach, afterEach
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { setupMetaDb, repoRoot } = require('../tests/db_fixtures');
const { configureTenantManager } = require('./tenants/manager');
const { runEpisodeSweep, sweepExitCode } = require('./episode_sweep');
const { TraktAppClient, configureTraktAppClient } = require('./trakt_app_client');

// Meta + domain migrations per test (fresh fixture each time: SQLite reuses
// row ids after deletes, which would collide tenant dirs across tests).
jest.setTimeout(120000);

const SEASONS_PAYLOAD = [{
  season: 1,
  episodes: [
    {
      season: 1, number: 1, ids: { trakt: 101 }, title: 'S1E1',
    },
    {
      season: 1, number: 2, ids: { trakt: 102 }, title: 'S1E2',
    },
  ],
}];

describe('episode_sweep', () => {
  // Per-test state, rebuilt in beforeEach.
  let fixture;
  let tenants;
  let rawLib;

  // The app client is transport-independent: keep one instance across tests
  // and stub its raw lib (the meta cache reads the current fixture via the
  // metaDb singleton, reconfigured per test).
  function buildAppClient() {
    const client = new TraktAppClient({
      clientId: 'sweep-test-id',
      clientSecret: 'sweep-test-secret',
      bucketOpts: { capacity: 1000, tokensPerSecond: 1000, tickMs: 10 },
    });
    rawLib = {
      import_token: jest.fn().mockResolvedValue(null),
      refresh_token: jest.fn(),
      export_token: jest.fn(),
      seasons: { summary: jest.fn().mockResolvedValue(SEASONS_PAYLOAD) },
    };
    client.traktClient = rawLib;
    configureTraktAppClient(client);
    return client;
  }

  beforeEach(async () => {
    buildAppClient();
    fixture = await setupMetaDb();
    tenants = configureTenantManager({
      dataDir: fixture.dataDir,
      migrationsDir: path.join(repoRoot, 'migrations'),
    });
  });

  afterEach(async () => {
    configureTraktAppClient(null);
    await tenants.closeAll();
    await fixture.cleanup();
  });

  async function seedAccountWithShow(email) {
    const account = await fixture.meta.models.Account.create({ email });
    const tenant = await tenants.forAccount(account.id);
    const list = await tenant.models.List.create({ name: `${email} list`, position: 1 });
    const show = await tenant.models.Watchable.create({
      title: `Show ${email}`,
      list_id: list.id,
      trakt_id: '77',
      media_type: 'show',
    });
    await tenant.models.Episode.create({
      watchable_id: show.id, season: 1, episode: 1, title: 'S1E1',
    });
    return {
      account,
      tenant,
      list,
      show,
    };
  }

  it('sweeps every account with no user action and dedups Trakt fetches cross-tenant', async () => {
    const a = await seedAccountWithShow('alpha@example.com');
    const b = await seedAccountWithShow('bravo@example.com');

    const summary = await runEpisodeSweep();

    expect(summary).toEqual({
      accounts: 2,
      lists: 2,
      checked: 2,
      newNotifications: 2,
      failures: 0,
    });
    // The load-bearing property: one Trakt fetch per distinct show, not
    // per tenant — the 24h meta cache dedups the shared trakt_id.
    expect(rawLib.seasons.summary).toHaveBeenCalledTimes(1);
    expect(rawLib.seasons.summary).toHaveBeenCalledWith({ id: '77', extended: 'episodes' });

    const seededPairs = [a, b];
    for (let i = 0; i < seededPairs.length; i += 1) {
      const seeded = seededPairs[i];
      // eslint-disable-next-line no-await-in-loop
      const episodes = await seeded.tenant.models.Episode.findAll({
        where: { watchable_id: seeded.show.id },
      });
      expect(episodes.length).toBe(2);
      // eslint-disable-next-line no-await-in-loop
      const notification = await seeded.tenant.models.Notification.findOne();
      expect(notification.message).toBe('New episodes.');
      expect(notification.list_id).toBe(seeded.list.id);
      expect(notification.watchable_id).toBe(seeded.show.id);
    }
  });

  it('consecutive sweeps are idempotent and the same-day cache makes them free', async () => {
    await seedAccountWithShow('alpha@example.com');
    await seedAccountWithShow('bravo@example.com');

    await runEpisodeSweep();
    const second = await runEpisodeSweep();

    expect(second).toEqual({
      accounts: 2,
      lists: 2,
      checked: 2,
      newNotifications: 0,
      failures: 0,
    });
    // Cache hit: still exactly one underlying fetch across both sweeps.
    expect(rawLib.seasons.summary).toHaveBeenCalledTimes(1);
  });

  it('a show whose check fails is counted, never thrown', async () => {
    const good = await seedAccountWithShow('good@example.com');
    // A second show on the same list whose Trakt fetch fails.
    await good.tenant.models.Watchable.create({
      title: 'Broken', list_id: good.list.id, trakt_id: '999', media_type: 'show',
    });
    rawLib.seasons.summary.mockImplementation(({ id }) => (
      id === '999' ? Promise.reject(new Error('trakt down')) : Promise.resolve(SEASONS_PAYLOAD)
    ));

    const summary = await runEpisodeSweep();

    // One show swept cleanly, one failed, one notification from the good one.
    expect(summary).toMatchObject({ checked: 1, failures: 1, newNotifications: 1 });
    expect(summary.lists).toBe(1);
    const episodes = await good.tenant.models.Episode.findAll({
      where: { watchable_id: good.show.id },
    });
    expect(episodes.length).toBe(2);
  });

  it('an account whose tenant cannot open is a counted failure and does not stop the sweep', async () => {
    const good = await seedAccountWithShow('real@example.com');
    // A control-plane account with an unusable tenant path: plant a
    // directory where the sqlite file should go.
    const broken = await fixture.meta.models.Account.create({ email: 'broken@example.com' });
    fs.mkdirSync(path.join(fixture.dataDir, 'tenants', String(broken.id), 'watchlist.sqlite'), {
      recursive: true,
    });

    const summary = await runEpisodeSweep();

    expect(summary).toMatchObject({
      accounts: 2,
      lists: 1,
      checked: 1,
      newNotifications: 1,
      failures: 1,
    });
    const episodes = await good.tenant.models.Episode.findAll({
      where: { watchable_id: good.show.id },
    });
    expect(episodes.length).toBe(2);
  });
});

describe('sweepExitCode', () => {
  it('fails only when work existed and nothing succeeded', () => {
    expect(sweepExitCode({ lists: 0, checked: 0, failures: 0 })).toBe(0);
    expect(sweepExitCode({ lists: 5, checked: 3, failures: 2 })).toBe(0);
    expect(sweepExitCode({ lists: 5, checked: 0, failures: 5 })).toBe(1);
    expect(sweepExitCode({ lists: 5, checked: 1, failures: 4 })).toBe(0);
    expect(sweepExitCode(null)).toBe(0);
  });
});

describe('scripts/episode-sweep.js exit code', () => {
  it('exits non-zero when the boot fails (cron/compose alerting)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-sweep-fail-'));
    // A dataDir whose parent is a regular file: mkdir fails (ENOTDIR) and
    // runSweepProcess rejects deterministically. (A poisoned sqlite path
    // would hang the pool silently instead of rejecting.)
    fs.writeFileSync(path.join(tmpDir, 'lockfile'), '');
    const scriptPath = path.join(repoRoot, 'scripts', 'episode-sweep.js');

    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath], {
        env: { ...process.env, DATA_DIR: path.join(tmpDir, 'lockfile', 'data') },
        stdio: 'ignore',
      });
      child.on('error', reject);
      child.on('exit', (exitCode) => resolve(exitCode));
    });

    expect(code).not.toBe(0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 60000);
});
