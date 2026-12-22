#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * S5.5: Import existing public Popfeed records for a linked account.
 * - Reads public social.popfeed.feed.list/listItem/log records from the user's PDS
 * - Upserts public AtRecordLinks
 * - Mirrors records into Creditsroll space (public->space rule)
 *
 * Minimal: does not fully reconstruct local watchables from all record shapes yet.
 *
 * Usage:
 *   node scripts/atproto-import-popfeed.js --account-id 1 [--dry-run]
 */

require('dotenv').config();

const { createMetaDb } = require('../models/meta');
const { configureMetaDb, metaDb } = require('../api/meta_db');
const { configureTenantManager, tenantManager } = require('../api/tenants/manager');
const paths = require('../api/paths');
const atproto = require('../api/atproto/oauth');
const publicRepo = require('../api/atproto/public_repo');
const { openLibrarySpace } = require('../api/atproto/library_space');
const trackingListMapper = require('../api/atproto/records/trackingListMapper');
const trackingListItemMapper = require('../api/atproto/records/trackingListItemMapper');
const trackingLogMapper = require('../api/atproto/records/trackingLogMapper');

function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--account-id') { i += 1; out.accountId = Number(argv[i]); } else if (arg.startsWith('--account-id=')) { out.accountId = Number(arg.split('=')[1]); } else if (arg === '--dry-run') { out.dryRun = true; } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return out;
}

async function listAll(session, repo, collection) {
  const out = [];
  let cursor;
  do {
    // eslint-disable-next-line no-await-in-loop
    const res = await publicRepo.listRecords(session, {
      repo, collection, limit: 100, cursor,
    });
    (res.records || []).forEach((r) => out.push(r));
    cursor = res.cursor;
  } while (cursor);
  return out;
}

async function upsertLink(models, where, fields) {
  const existing = await models.AtRecordLink.findOne({ where });
  const payload = { ...where, ...fields };
  if (existing) {
    await existing.update(payload);
    return existing;
  }
  return models.AtRecordLink.create(payload);
}

function rkeyFromUri(uri) {
  return String(uri || '').split('/').pop();
}

async function main() {
  const { accountId, dryRun } = parseArgs(process.argv);
  if (!Number.isFinite(accountId) || accountId < 1) {
    console.error('Usage: node scripts/atproto-import-popfeed.js --account-id <id> [--dry-run]');
    process.exit(2);
  }

  const dataDir = process.env.DATA_DIR || paths.dataDir();
  configureMetaDb(createMetaDb({ dataDir }));
  configureTenantManager({ dataDir });

  const { AtprotoIdentity } = metaDb().models;
  const identity = await AtprotoIdentity.findOne({ where: { account_id: accountId } });
  if (!identity || identity.revoked_at || !identity.encrypted_session) {
    throw new Error('No linked ATProto identity for account');
  }

  const client = await atproto.getClient();
  const session = await client.restore(identity.did);
  const { did } = session;
  const { models } = await tenantManager.forAccount(accountId);
  const { space } = await openLibrarySpace(session);

  const report = { lists: 0, listItems: 0, logs: 0, dryRun };

  const lists = await listAll(session, did, trackingListMapper.PUBLIC_COLLECTION);
  report.lists = lists.length;
  for (const rec of lists) {
    const rkey = rkeyFromUri(rec.uri);
    if (!dryRun) {
      // eslint-disable-next-line no-await-in-loop
      await upsertLink(models, {
        location: 'public', collection: trackingListMapper.PUBLIC_COLLECTION, rkey, localTable: 'Lists', localId: null,
      }, {
        authorityDid: did,
        spaceType: null,
        uri: rec.uri,
        cid: rec.cid || null,
        rev: null,
        canonical: true,
        lastPulledAt: new Date(),
        syncError: null,
      });
      // Mirror to space (public->space).
      // eslint-disable-next-line no-await-in-loop
      await space.putRecord({
        $type: trackingListMapper.SPACE_COLLECTION,
        ...(rec.value || {}),
      }, `pub-${rkey}`);
    }
  }

  const listItems = await listAll(session, did, trackingListItemMapper.PUBLIC_COLLECTION);
  report.listItems = listItems.length;
  for (const rec of listItems) {
    const rkey = rkeyFromUri(rec.uri);
    if (!dryRun) {
      // eslint-disable-next-line no-await-in-loop
      await upsertLink(models, {
        location: 'public', collection: trackingListItemMapper.PUBLIC_COLLECTION, rkey, localTable: 'Watchables', localId: null,
      }, {
        authorityDid: did, spaceType: null, uri: rec.uri, cid: rec.cid || null, rev: null, canonical: true, lastPulledAt: new Date(), syncError: null,
      });
      // eslint-disable-next-line no-await-in-loop
      await space.putRecord({ $type: trackingListItemMapper.SPACE_COLLECTION, ...(rec.value || {}) }, `pub-${rkey}`);
    }
  }

  const logs = await listAll(session, did, trackingLogMapper.PUBLIC_COLLECTION);
  report.logs = logs.length;
  for (const rec of logs) {
    const rkey = rkeyFromUri(rec.uri);
    if (!dryRun) {
      // eslint-disable-next-line no-await-in-loop
      await upsertLink(models, {
        location: 'public', collection: trackingLogMapper.PUBLIC_COLLECTION, rkey, localTable: 'Watchables', localId: null,
      }, {
        authorityDid: did, spaceType: null, uri: rec.uri, cid: rec.cid || null, rev: null, canonical: true, lastPulledAt: new Date(), syncError: null,
      });
      // eslint-disable-next-line no-await-in-loop
      await space.putRecord({ $type: trackingLogMapper.SPACE_COLLECTION, ...(rec.value || {}) }, `pub-${rkey}`);
    }
  }

  console.log(JSON.stringify(report, null, 2));
  await tenantManager.closeAll();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
