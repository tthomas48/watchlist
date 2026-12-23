#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * S5.5: Import existing public Popfeed records for a linked account.
 *
 * - Reads public social.popfeed.feed.list/listItem/log records from the user's PDS
 * - Upserts public AtRecordLinks
 * - Mirrors records into Creditsroll space (public->space rule)
 * - Reconstructs local Lists/Watchables (minimal) and dedupes by URI/identifiers/title
 *
 * Usage:
 *   node scripts/atproto-import-popfeed.js --account-id 1 --dry-run
 *   node scripts/atproto-import-popfeed.js --account-id 1 --apply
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
  const out = { dryRun: true, apply: false };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--account-id') { i += 1; out.accountId = Number(argv[i]); } else if (arg.startsWith('--account-id=')) out.accountId = Number(arg.split('=')[1]);
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--apply') { out.apply = true; out.dryRun = false; } else { console.error(`unknown argument: ${arg}`); process.exit(2); }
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

function rkeyFromUri(uri) { return String(uri || '').split('/').pop(); }
function norm(s) { return String(s || '').trim().toLowerCase(); }
function imdbNum(v) { const m = String(v || '').match(/(\d+)/); return m ? Number(m[1]) : null; }
function tmdbNum(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

async function upsertLink(models, where, fields) {
  const existing = await models.AtRecordLink.findOne({ where });
  const payload = { ...where, ...fields };
  if (existing) { await existing.update(payload); return existing; }
  return models.AtRecordLink.create(payload);
}

async function findListByUriLink(models, uri) {
  const link = await models.AtRecordLink.findOne({
    where: {
      location: 'public', collection: trackingListMapper.PUBLIC_COLLECTION, uri, localTable: 'Lists',
    },
  });
  if (!link?.localId) return null;
  return models.List.findByPk(Number(link.localId));
}

async function main() {
  const { accountId, dryRun } = parseArgs(process.argv);
  if (!Number.isFinite(accountId) || accountId < 1) {
    console.error('Usage: node scripts/atproto-import-popfeed.js --account-id <id> [--dry-run|--apply]');
    process.exit(2);
  }

  const dataDir = process.env.DATA_DIR || paths.dataDir();
  configureMetaDb(createMetaDb({ dataDir }));
  configureTenantManager({ dataDir });

  const { AtprotoIdentity } = metaDb().models;
  const identity = await AtprotoIdentity.findOne({ where: { account_id: accountId } });
  if (!identity || identity.revoked_at || !identity.encrypted_session) throw new Error('No linked ATProto identity for account');

  const client = await atproto.getClient();
  const session = await client.restore(identity.did);
  const { did } = session;
  const { models } = await tenantManager.forAccount(accountId);
  const { space } = await openLibrarySpace(session);

  const report = {
    dryRun,
    lists: {
      seen: 0, created: 0, matched: 0, conflicts: [],
    },
    items: {
      seen: 0, created: 0, matched: 0, unmatchedList: 0, conflicts: [],
    },
    logs: {
      seen: 0, matched: 0, updated: 0, unmatched: 0,
    },
  };

  const lists = await listAll(session, did, trackingListMapper.PUBLIC_COLLECTION);
  report.lists.seen = lists.length;
  for (const rec of lists) {
    const rkey = rkeyFromUri(rec.uri);
    const value = rec.value || {};
    const name = String(value.name || 'Imported list');
    const listType = String(value.listType || 'default');
    let local = await findListByUriLink(models, rec.uri);
    if (!local) {
      const byName = await models.List.findAll({ where: { name } });
      if (byName.length === 1) local = byName[0];
      else if (byName.length > 1) report.lists.conflicts.push({ uri: rec.uri, name, reason: 'multiple-local-lists-same-name' });
    }
    if (local) report.lists.matched += 1;
    else if (!report.lists.conflicts.find((c) => c.uri === rec.uri)) {
      report.lists.created += 1;
      if (!dryRun) {
        local = await models.List.create({
          name, description: value.description || null, share_on_popfeed: true, public_list_uri: rec.uri,
        });
      }
    }
    if (!dryRun && local) {
      await upsertLink(models, {
        location: 'public', collection: trackingListMapper.PUBLIC_COLLECTION, rkey, localTable: 'Lists', localId: String(local.id),
      }, {
        authorityDid: did, spaceType: null, uri: rec.uri, cid: rec.cid || null, rev: null, canonical: true, lastPulledAt: new Date(), syncError: null,
      });
      await space.putRecord({ $type: trackingListMapper.SPACE_COLLECTION, ...value, listType }, `pub-${rkey}`);
    }
  }

  const listItems = await listAll(session, did, trackingListItemMapper.PUBLIC_COLLECTION);
  report.items.seen = listItems.length;
  for (const rec of listItems) {
    const rkey = rkeyFromUri(rec.uri);
    const value = rec.value || {};
    const ids = value.identifiers || {};
    const tmdbId = tmdbNum(ids.tmdbId);
    const imdbId = imdbNum(ids.imdbId);
    const title = String(value.title || '').trim();
    const mediaType = String(value.creativeWorkType || 'movie').toLowerCase() === 'tv_show' ? 'show' : 'movie';

    const localList = await findListByUriLink(models, value.listUri);
    if (!localList) { report.items.unmatchedList += 1; continue; }

    let local = null;
    const tmdbMatches = tmdbId ? await models.Watchable.findAll({ where: { tmdb_id: tmdbId, media_type: mediaType } }) : [];
    const imdbMatches = (!tmdbId && imdbId) ? await models.Watchable.findAll({ where: { imdb_id: imdbId, media_type: mediaType } }) : [];
    if (tmdbMatches.length === 1) local = tmdbMatches[0];
    else if (tmdbMatches.length > 1) {
      report.items.conflicts.push({
        uri: rec.uri, title, reason: 'multiple-tmdb-matches', tmdbId,
      });
    }
    if (!local && imdbMatches.length === 1) local = imdbMatches[0];
    else if (!local && imdbMatches.length > 1) {
      report.items.conflicts.push({
        uri: rec.uri, title, reason: 'multiple-imdb-matches', imdbId,
      });
    }
    if (!local && !tmdbId && !imdbId && title) {
      const titleMatches = await models.Watchable.findAll({ where: { title, list_id: localList.id, media_type: mediaType } });
      if (titleMatches.length === 1) local = titleMatches[0];
      else if (titleMatches.length > 1) report.items.conflicts.push({ uri: rec.uri, title, reason: 'multiple-title-matches' });
    }

    if (local) report.items.matched += 1;
    else if (!report.items.conflicts.find((c) => c.uri === rec.uri)) {
      report.items.created += 1;
      if (!dryRun) {
        local = await models.Watchable.create({
          title: title || 'Imported item',
          list_id: localList.id,
          media_type: mediaType,
          tmdb_id: tmdbId,
          imdb_id: imdbId,
          year: value.releaseDate ? Number(String(value.releaseDate).slice(0, 4)) || null : null,
          genres: Array.isArray(value.genres) ? value.genres : null,
          image: value.posterUrl || null,
          added_at: value.addedAt ? new Date(value.addedAt) : new Date(),
        });
      }
    }

    if (!dryRun && local) {
      await upsertLink(models, {
        location: 'public', collection: trackingListItemMapper.PUBLIC_COLLECTION, rkey, localTable: 'Watchables', localId: String(local.id),
      }, {
        authorityDid: did, spaceType: null, uri: rec.uri, cid: rec.cid || null, rev: null, canonical: true, lastPulledAt: new Date(), syncError: null,
      });
      await space.putRecord({ $type: trackingListItemMapper.SPACE_COLLECTION, ...value }, `pub-${rkey}`);
    }
  }

  const logs = await listAll(session, did, trackingLogMapper.PUBLIC_COLLECTION);
  report.logs.seen = logs.length;
  for (const rec of logs) {
    const rkey = rkeyFromUri(rec.uri);
    const value = rec.value || {};
    const ids = value.identifiers || {};
    const tmdbId = tmdbNum(ids.tmdbId);
    const imdbId = imdbNum(ids.imdbId);
    let local = null;
    if (tmdbId) local = await models.Watchable.findOne({ where: { tmdb_id: tmdbId } });
    if (!local && imdbId) local = await models.Watchable.findOne({ where: { imdb_id: imdbId } });
    if (local) {
      report.logs.matched += 1;
      if (!dryRun && !local.last_played && value.experiencedOn) {
        local.last_played = new Date(`${value.experiencedOn}T00:00:00Z`);
        await local.save();
        report.logs.updated += 1;
      }
    } else {
      report.logs.unmatched += 1;
    }
    if (!dryRun) {
      await upsertLink(models, {
        location: 'public', collection: trackingLogMapper.PUBLIC_COLLECTION, rkey, localTable: 'Watchables', localId: local ? String(local.id) : null,
      }, {
        authorityDid: did, spaceType: null, uri: rec.uri, cid: rec.cid || null, rev: null, canonical: true, lastPulledAt: new Date(), syncError: null,
      });
      await space.putRecord({ $type: trackingLogMapper.SPACE_COLLECTION, ...value }, `pub-${rkey}`);
    }
  }

  console.log(JSON.stringify(report, null, 2));
  await tenantManager.closeAll();
}

main().catch((e) => { console.error(e); process.exit(1); });
