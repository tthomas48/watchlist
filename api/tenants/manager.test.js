// global test, expect, describe, it, jest, beforeAll, afterAll
const fs = require('fs');
const os = require('os');
const path = require('path');
const { QueryTypes } = require('sequelize');
const { repoRoot } = require('../../tests/db_fixtures');
const {
  TenantManager,
  configureTenantManager,
  runPendingMigrations,
} = require('./manager');

// Each tenant open runs the full domain migration chain on a fresh SQLite
// file; under parallel-worker load that can exceed the 5s default.
jest.setTimeout(60000);

let dataDir;
let manager;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-tenants-test-'));
  manager = configureTenantManager({
    dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
});

afterAll(async () => {
  await manager.closeAll();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('configureTenantManager / tenantPath', () => {
  it('places each account DB under tenants/{id}/watchlist.sqlite', () => {
    expect(manager.dataDir).toBe(dataDir);
    expect(manager.migrationsDir).toBe(path.join(repoRoot, 'migrations'));
    expect(manager.tenantPath(42)).toBe(
      path.join(dataDir, 'tenants', '42', 'watchlist.sqlite'),
    );
    expect(manager.tenantPath('abc')).toBe(
      path.join(dataDir, 'tenants', 'abc', 'watchlist.sqlite'),
    );
  });

  it('accepts an explicit dataDir and migrationsDir', () => {
    const other = new TenantManager({
      dataDir: '/tmp/other-data',
      migrationsDir: path.join(repoRoot, 'migrations'),
    });
    expect(other.dataDir).toBe('/tmp/other-data');
    expect(other.migrationsDir).toBe(path.join(repoRoot, 'migrations'));
    expect(other.tenantPath(9)).toBe(path.join('/tmp/other-data', 'tenants', '9', 'watchlist.sqlite'));
  });
});

describe('forAccount', () => {
  it('creates a migrated DB on first use and persists a Watchable and a List', async () => {
    const tenant = await manager.forAccount(101);
    expect(fs.existsSync(manager.tenantPath(101))).toBe(true);

    const list = await tenant.models.List.create({ name: 'Main list' });
    const watchable = await tenant.models.Watchable.create({
      title: 'Blade Runner',
      list_id: list.id,
    });
    expect(watchable.id).toBeGreaterThan(0);
    expect(watchable.list_id).toBe(list.id);
    expect((await tenant.models.List.findAll()).map((row) => row.name)).toEqual(['Main list']);
  });

  it('returns the same cached handle for repeated calls', async () => {
    const first = await manager.forAccount(202);
    const second = await manager.forAccount(202);
    expect(second).toBe(first);
    expect(second.sequelize).toBe(first.sequelize);
    expect(second.models).toBe(first.models);
  });

  it('isolates tenant data and DB files across accounts', async () => {
    const first = await manager.forAccount(303);
    const second = await manager.forAccount(404);

    expect(first.sequelize).not.toBe(second.sequelize);
    expect(manager.tenantPath(303)).not.toBe(manager.tenantPath(404));
    expect(fs.existsSync(manager.tenantPath(303))).toBe(true);
    expect(fs.existsSync(manager.tenantPath(404))).toBe(true);

    await first.models.Watchable.create({ title: 'Only in account 303' });
    expect(await second.models.Watchable.count()).toBe(0);
    expect((await first.models.Watchable.findAll()).map((row) => row.title)).toEqual([
      'Only in account 303',
    ]);
  });

  it('does not re-run applied migrations on repeat calls', async () => {
    const tenant = await manager.forAccount(505);
    const countMigrations = async () => {
      const [row] = await tenant.sequelize.query(
        'SELECT COUNT(*) AS count FROM TenantMigrations',
        { type: QueryTypes.SELECT },
      );
      return Number(row.count);
    };
    const before = await countMigrations();
    expect(before).toBeGreaterThan(0);

    await manager.forAccount(505);
    await runPendingMigrations(tenant.sequelize, path.join(repoRoot, 'migrations'));
    expect(await countMigrations()).toBe(before);

    const watchable = await tenant.models.Watchable.create({ title: 'Still writable' });
    expect(watchable.id).toBeGreaterThan(0);
  });

  it('reopens a fresh handle after closeAll', async () => {
    const first = await manager.forAccount(606);
    await manager.closeAll();
    const second = await manager.forAccount(606);
    expect(second).not.toBe(first);
    expect(second.sequelize).not.toBe(first.sequelize);
  });
});
