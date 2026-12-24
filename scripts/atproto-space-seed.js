#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * One-time/explicit S3 seed: ensure settings + streamingPrefs exist in the
 * Creditsroll personal space and hydrate the local tenant projection.
 *
 * Requires ATPROTO_SPACES_ENABLED=true and a linked ATProto identity for the
 * account. No fallback: failures are surfaced.
 *
 * Usage:
 *   node scripts/atproto-space-seed.js --account-id 1
 */

require('dotenv').config();

const { createMetaDb } = require('../models/meta');
const { configureMetaDb } = require('../api/meta_db');
const { configureTenantManager, tenantManager } = require('../api/tenants/manager');
const paths = require('../api/paths');
const spaceSync = require('../api/atproto/space_sync');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--account-id') {
      i += 1;
      out.accountId = Number(argv[i]);
    } else if (arg.startsWith('--account-id=')) {
      out.accountId = Number(arg.split('=')[1]);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return out;
}

async function main() {
  const { accountId } = parseArgs(process.argv);
  if (!Number.isFinite(accountId) || accountId < 1) {
    console.error('Usage: node scripts/atproto-space-seed.js --account-id <id>');
    process.exit(2);
  }

  const dataDir = process.env.DATA_DIR || paths.dataDir();
  configureMetaDb(createMetaDb({ dataDir }));
  configureTenantManager({ dataDir });

  const { models } = await tenantManager.forAccount(accountId);
  const settings = await spaceSync.ensureSettingsProjection({ accountId, models });
  const streaming = await spaceSync.ensureStreamingPrefsProjection({ accountId, models });
  const moodMap = await spaceSync.ensureMoodMapProjection({ accountId, models });

  const lists = await models.List.findAll({ order: [['id', 'ASC']] });
  const listPrefs = [];
  for (const list of lists) {
    // eslint-disable-next-line no-await-in-loop
    listPrefs.push(await spaceSync.ensureListPrefsProjection({ accountId, list, models }));
  }

  console.log(JSON.stringify({
    accountId, settings, streaming, moodMap, listPrefs,
  }, null, 2));
  await tenantManager.closeAll();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
