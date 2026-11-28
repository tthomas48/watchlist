const debug = require('debug')('watchlist:tenants');
const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');
const { Umzug, SequelizeStorage } = require('umzug');
const { buildTenantModels } = require('../../models/tenant');

const IDLE_EVICT_MS = 10 * 60 * 1000;
const EVICT_SWEEP_MS = 60 * 1000;

/**
 * Connection pragmas applied to every SQLite handle (meta at boot, each
 * tenant DB on open). WAL + busy_timeout (phase 4 §4/§6): readers never
 * block the writer, the externally scheduled episode sweep can overlap
 * the web process without SQLITE_BUSY, and the export route's
 * checkpoint-before-copy step is meaningful (without WAL there is
 * nothing to checkpoint into the main file).
 * @param {import('sequelize').Sequelize} sequelize
 */
async function applyConnectionPragmas(sequelize) {
  await sequelize.query('PRAGMA journal_mode=WAL');
  await sequelize.query('PRAGMA busy_timeout=5000');
}

/**
 * Execute any not-yet-applied migration files from a migrations directory
 * against a Sequelize instance (umzug, tracked in that DB's own
 * migrations-tracking table). Used for per-tenant domain DBs and at boot for
 * the control-plane meta DB.
 * @param {import('sequelize').Sequelize} sequelize
 * @param {string} migrationsDir
 */
async function runPendingMigrations(sequelize, migrationsDir) {
  await applyConnectionPragmas(sequelize);
  const umzug = new Umzug({
    migrations: {
      glob: ['*.js', { cwd: migrationsDir }],
      resolve: ({ name, path: filePath, context }) => {
        // eslint-disable-next-line global-require, import/no-dynamic-require
        const migration = require(filePath);
        return {
          name,
          up: async () => migration.up(context, Sequelize),
          down: async () => migration.down(context, Sequelize),
        };
      },
    },
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({
      sequelize,
      modelName: 'TenantMigration',
      tableName: 'TenantMigrations',
    }),
    logger: undefined,
  });
  const pending = await umzug.pending();
  if (pending.length > 0) {
    debug(`applying ${pending.length} migration(s) from ${migrationsDir}`);
  }
  await umzug.up();
}

/**
 * Opens one SQLite domain DB per account under
 * `${dataDir}/tenants/{accountId}/watchlist.sqlite`, runs pending domain
 * migrations lazily (umzug, tracked in the per-tenant TenantMigrations
 * table), and caches open handles with idle eviction.
 *
 * Single-process assumption — see docs/multitenant/OVERVIEW.md non-goals.
 */
class TenantManager {
  /**
   * @param {{ dataDir: string, migrationsDir: string }} opts
   */
  constructor({ dataDir, migrationsDir }) {
    this.dataDir = dataDir;
    this.migrationsDir = migrationsDir;
    /** @type {Map<number, { handle: object, lastUsed: number, sequelize: Sequelize }>} */
    this.tenants = new Map();
    /** @type {Map<number, Promise<object>>} */
    this.opening = new Map();
    this.evictTimer = null;
  }

  /**
   * @param {number|string} accountId
   * @returns {string}
   */
  tenantPath(accountId) {
    return path.join(this.dataDir, 'tenants', String(accountId), 'watchlist.sqlite');
  }

  /**
   * Resolve (and cache) the tenant DB handle for an account.
   * @param {number|string} accountId
   * @returns {Promise<{ sequelize: Sequelize, models: object }>}
   */
  async forAccount(accountId) {
    const key = Number(accountId);
    const cached = this.tenants.get(key);
    if (cached) {
      cached.lastUsed = Date.now();
      return cached.handle;
    }
    let pending = this.opening.get(key);
    if (!pending) {
      pending = this.open(key).finally(() => {
        this.opening.delete(key);
      });
      this.opening.set(key, pending);
    }
    return pending;
  }

  /**
   * @param {number} key
   * @returns {Promise<{ sequelize: Sequelize, models: object }>}
   */
  async open(key) {
    const storage = this.tenantPath(key);
    fs.mkdirSync(path.dirname(storage), { recursive: true });
    const sequelize = new Sequelize({
      dialect: 'sqlite',
      storage,
      logging: false,
    });
    await this.runPendingMigrations(sequelize);
    const models = buildTenantModels(sequelize);
    const handle = { sequelize, models };
    this.tenants.set(key, { handle, sequelize, lastUsed: Date.now() });
    this.startEvictSweep();
    debug(`opened tenant ${key} (${storage})`);
    return handle;
  }

  /**
   * Execute any not-yet-applied files from the domain migrations directory
   * against this tenant DB.
   * @param {Sequelize} sequelize
   */
  async runPendingMigrations(sequelize) {
    return runPendingMigrations(sequelize, this.migrationsDir);
  }

  startEvictSweep() {
    if (this.evictTimer) {
      return;
    }
    this.evictTimer = setInterval(() => {
      const now = Date.now();
      this.tenants.forEach((entry, key) => {
        if (now - entry.lastUsed >= IDLE_EVICT_MS) {
          this.evict(key).catch((e) => debug(`evict tenant ${key} failed: ${e.message}`));
        }
      });
      if (this.tenants.size === 0 && this.evictTimer) {
        clearInterval(this.evictTimer);
        this.evictTimer = null;
      }
    }, EVICT_SWEEP_MS);
    this.evictTimer.unref?.();
  }

  /**
   * @param {number} key
   */
  async evict(key) {
    const entry = this.tenants.get(key);
    if (!entry) {
      return;
    }
    // Re-check idleness: the handle may have been used again since the
    // sweep snapshot was taken.
    if (Date.now() - entry.lastUsed < IDLE_EVICT_MS) {
      return;
    }
    this.tenants.delete(key);
    await entry.sequelize.close();
    debug(`evicted idle tenant ${key}`);
  }

  async closeAll() {
    const closing = [];
    this.tenants.forEach((entry, key) => {
      this.tenants.delete(key);
      closing.push(entry.sequelize.close().catch((e) => debug(`close tenant ${key} failed: ${e.message}`)));
    });
    await Promise.all(closing);
    if (this.evictTimer) {
      clearInterval(this.evictTimer);
      this.evictTimer = null;
    }
  }
}

let singleton = null;

/**
 * Configure the process-wide tenant manager (server boot and tests).
 * @param {{ dataDir?: string, migrationsDir?: string }} [opts]
 * @returns {TenantManager}
 */
function configureTenantManager(opts = {}) {
  singleton = new TenantManager({
    dataDir: opts.dataDir || process.env.DATA_DIR || 'data',
    migrationsDir: opts.migrationsDir || path.resolve(__dirname, '../../migrations'),
  });
  return singleton;
}

/**
 * The process-wide tenant manager (configures itself with env defaults).
 * @returns {TenantManager}
 */
function tenantManager() {
  if (!singleton) {
    configureTenantManager();
  }
  return singleton;
}

module.exports = {
  TenantManager,
  configureTenantManager,
  tenantManager,
  runPendingMigrations,
  applyConnectionPragmas,
};
