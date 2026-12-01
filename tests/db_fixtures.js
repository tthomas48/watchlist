// global module
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMetaDb } = require('../models/meta');
const { configureMetaDb } = require('../api/meta_db');
const { runPendingMigrations } = require('../api/tenants/manager');

const repoRoot = path.resolve(__dirname, '..');

/**
 * Build a fresh temp control-plane DB, point the process-wide singleton at
 * it, and apply the real meta migration chain.
 * @returns {Promise<{ dataDir: string, meta: object, cleanup: Function }>}
 */
async function setupMetaDb() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-meta-test-'));
  const meta = createMetaDb({ dataDir });
  configureMetaDb(meta);
  await runPendingMigrations(meta.sequelize, path.join(repoRoot, 'migrations', 'meta'));
  return {
    dataDir,
    meta,
    async cleanup() {
      await meta.sequelize.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

module.exports = { setupMetaDb, repoRoot };
