const debug = require('debug')('watchlist:atproto:space-sync');
const { metaDb } = require('../meta_db');
const atproto = require('./oauth');
const settingsMapper = require('./records/settingsMapper');
const streamingPrefsMapper = require('./records/streamingPrefsMapper');
const moodMapMapper = require('./records/moodMapMapper');
const listPrefsMapper = require('./records/listPrefsMapper');
const personMapper = require('./records/personMapper');
const recommendationMapper = require('./records/recommendationMapper');
const trackingListMapper = require('./records/trackingListMapper');
const trackingListItemMapper = require('./records/trackingListItemMapper');
const trackingLogMapper = require('./records/trackingLogMapper');
const publicRepo = require('./public_repo');
const { tid } = require('./tid');
const {
  openLibrarySpace,
  SPACE_TYPE,
  SPACE_SKEY,
} = require('./library_space');

function spacesEnabled() {
  return String(process.env.ATPROTO_SPACES_ENABLED || '').trim().toLowerCase() === 'true';
}

function spaceRef(authorityDid) {
  return `at:space/${authorityDid}/${SPACE_TYPE}/${SPACE_SKEY}`;
}

async function getLinkedIdentity(accountId) {
  const { AtprotoIdentity } = metaDb().models;
  const row = await AtprotoIdentity.findOne({
    where: { account_id: accountId },
    order: [['updatedAt', 'DESC']],
  });
  if (!row || row.revoked_at || !row.encrypted_session) return null;
  return row;
}

async function getSessionForAccount(accountId) {
  const row = await getLinkedIdentity(accountId);
  if (!row) {
    throw new Error('No linked ATProto identity for account');
  }
  const client = await atproto.getClient();
  return client.restore(row.did);
}

async function getSpaceContext(accountId) {
  const session = await getSessionForAccount(accountId);
  const { space } = await openLibrarySpace(session);
  return {
    session, space, did: session.did, authorityDid: session.did,
  };
}

async function withLibrarySpace(accountId, fn) {
  const ctx = await getSpaceContext(accountId);
  return fn(ctx);
}

async function putRecord(space, collection, rkey, record) {
  return space.putRecord({ $type: collection, ...record }, rkey);
}

function spaceRecordUri(authorityDid, collection, rkey) {
  return `at:space/${authorityDid}/${SPACE_TYPE}/${SPACE_SKEY}/${authorityDid}/${collection}/${rkey}`;
}

async function upsertRecordLink(models, fields) {
  if (!models?.AtRecordLink) return null;
  const where = {
    location: fields.location,
    collection: fields.collection,
    rkey: fields.rkey,
    localTable: fields.localTable,
    localId: fields.localId == null ? null : String(fields.localId),
  };
  const existing = await models.AtRecordLink.findOne({ where });
  const payload = {
    ...where,
    authorityDid: fields.authorityDid || null,
    spaceType: fields.spaceType || null,
    uri: fields.uri,
    cid: fields.cid || null,
    rev: fields.rev || null,
    canonical: Boolean(fields.canonical),
    lastPushedAt: fields.lastPushedAt || existing?.lastPushedAt || null,
    lastPulledAt: fields.lastPulledAt || existing?.lastPulledAt || null,
    syncError: fields.syncError == null ? null : String(fields.syncError),
  };
  if (existing) {
    await existing.update(payload);
    return existing;
  }
  return models.AtRecordLink.create(payload);
}

function isNotFoundError(e) {
  const code = String(e?.error || e?.name || '');
  const msg = String(e?.message || '');
  return code.includes('NotFound') || msg.includes('NotFound');
}

async function getRecord(space, collection, rkey) {
  try {
    const res = await space.getRecord(collection, rkey);
    return res?.body?.value ?? res?.value ?? null;
  } catch (e) {
    if (isNotFoundError(e)) return null;
    throw e;
  }
}

async function syncSettings({ accountId, row, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const record = settingsMapper.toRecord(row);
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const res = await putRecord(
      space,
      settingsMapper.COLLECTION,
      settingsMapper.RKEY,
      record,
    );
    const uri = res?.body?.uri || spaceRecordUri(
      authorityDid,
      settingsMapper.COLLECTION,
      settingsMapper.RKEY,
    );
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: settingsMapper.COLLECTION,
      rkey: settingsMapper.RKEY,
      uri,
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Settings',
      localId: row?.id ?? null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`synced settings to ${spaceRef(authorityDid)}`);
    return {
      ok: true,
      collection: settingsMapper.COLLECTION,
      rkey: settingsMapper.RKEY,
      uri,
    };
  });
}

async function syncStreamingPrefs({ accountId, row, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const record = streamingPrefsMapper.toRecord(row);
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const res = await putRecord(
      space,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
      record,
    );
    const uri = res?.body?.uri || spaceRecordUri(
      authorityDid,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
    );
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
      uri,
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'UserStreamingAccess',
      localId: row?.id ?? null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`synced streamingPrefs to ${spaceRef(authorityDid)}`);
    return {
      ok: true,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
      uri,
    };
  });
}

async function readSettings({ accountId }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  return withLibrarySpace(accountId, async ({ space }) => {
    const record = await getRecord(
      space,
      settingsMapper.COLLECTION,
      settingsMapper.RKEY,
    );
    return { ok: true, record, mapped: settingsMapper.fromRecord(record) };
  });
}

async function readStreamingPrefs({ accountId }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  return withLibrarySpace(accountId, async ({ space }) => {
    const record = await getRecord(
      space,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
    );
    return { ok: true, record, mapped: streamingPrefsMapper.fromRecord(record) };
  });
}

async function ensureSettingsProjection({ accountId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const record = await getRecord(space, settingsMapper.COLLECTION, settingsMapper.RKEY);
    if (record) {
      const mapped = settingsMapper.fromRecord(record);
      let row = await models.Settings.findOne();
      if (!row) row = models.Settings.build({});
      if (mapped) {
        row.googletv_host = mapped.googletv_host;
        row.googletv_port = mapped.googletv_port;
      }
      await row.save();
      await upsertRecordLink(models, {
        location: 'space',
        authorityDid,
        spaceType: SPACE_TYPE,
        collection: settingsMapper.COLLECTION,
        rkey: settingsMapper.RKEY,
        uri: spaceRecordUri(
          authorityDid,
          settingsMapper.COLLECTION,
          settingsMapper.RKEY,
        ),
        localTable: 'Settings',
        localId: row?.id ?? null,
        canonical: false,
        lastPulledAt: new Date(),
        syncError: null,
      });
      return { ok: true, source: 'space', row };
    }

    // Seed: space missing -> publish local/default projection.
    let row = await models.Settings.findOne();
    if (!row) row = await models.Settings.create({});
    const out = settingsMapper.toRecord(row);
    const res = await putRecord(
      space,
      settingsMapper.COLLECTION,
      settingsMapper.RKEY,
      out,
    );
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: settingsMapper.COLLECTION,
      rkey: settingsMapper.RKEY,
      uri: res?.body?.uri || spaceRecordUri(
        authorityDid,
        settingsMapper.COLLECTION,
        settingsMapper.RKEY,
      ),
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Settings',
      localId: row?.id ?? null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`seeded settings to ${spaceRef(authorityDid)}`);
    return { ok: true, source: 'seeded', row };
  });
}

async function ensureStreamingPrefsProjection({ accountId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const record = await getRecord(
      space,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
    );
    if (record) {
      const mapped = streamingPrefsMapper.fromRecord(record);
      let row = await models.UserStreamingAccess.findOne();
      if (!row) row = models.UserStreamingAccess.build({});
      if (mapped) {
        row.country = mapped.country;
        row.directServiceIds = mapped.directServiceIds;
        row.addonsByHost = mapped.addonsByHost;
        row.receiversEnabled = mapped.receiversEnabled;
      }
      await row.save();
      await upsertRecordLink(models, {
        location: 'space',
        authorityDid,
        spaceType: SPACE_TYPE,
        collection: streamingPrefsMapper.COLLECTION,
        rkey: streamingPrefsMapper.RKEY,
        uri: spaceRecordUri(
          authorityDid,
          streamingPrefsMapper.COLLECTION,
          streamingPrefsMapper.RKEY,
        ),
        localTable: 'UserStreamingAccess',
        localId: row?.id ?? null,
        canonical: false,
        lastPulledAt: new Date(),
        syncError: null,
      });
      return { ok: true, source: 'space', row };
    }

    // Seed: space missing -> publish local/default projection.
    let row = await models.UserStreamingAccess.findOne();
    if (!row) {
      // Use existing helper behavior by creating default row directly.
      row = await models.UserStreamingAccess.create({
        country: 'us',
        directServiceIds: '[]',
        addonsByHost: '{}',
        receiversEnabled: '{}',
      });
    }
    const out = streamingPrefsMapper.toRecord(row);
    const res = await putRecord(
      space,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
      out,
    );
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
      uri: res?.body?.uri || spaceRecordUri(
        authorityDid,
        streamingPrefsMapper.COLLECTION,
        streamingPrefsMapper.RKEY,
      ),
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'UserStreamingAccess',
      localId: row?.id ?? null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`seeded streamingPrefs to ${spaceRef(authorityDid)}`);
    return { ok: true, source: 'seeded', row };
  });
}

async function syncMoodMap({
  accountId, moods, mappings, models,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const record = moodMapMapper.toRecord({ moods, mappings });
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const res = await putRecord(space, moodMapMapper.COLLECTION, moodMapMapper.RKEY, record);
    const uri = res?.body?.uri || spaceRecordUri(
      authorityDid,
      moodMapMapper.COLLECTION,
      moodMapMapper.RKEY,
    );
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: moodMapMapper.COLLECTION,
      rkey: moodMapMapper.RKEY,
      uri,
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Moods',
      localId: null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`synced moodMap to ${spaceRef(authorityDid)}`);
    return {
      ok: true,
      collection: moodMapMapper.COLLECTION,
      rkey: moodMapMapper.RKEY,
      uri,
    };
  });
}

async function ensureMoodMapProjection({ accountId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  // Lazy require to avoid import cycle.
  // eslint-disable-next-line global-require
  const { getMoodsPayload, replaceMoodsAndMappings } = require('../moods_service');
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const record = await getRecord(space, moodMapMapper.COLLECTION, moodMapMapper.RKEY);
    if (record) {
      const mapped = moodMapMapper.fromRecord(record);
      if (mapped) {
        await replaceMoodsAndMappings(models, mapped);
      }
      await upsertRecordLink(models, {
        location: 'space',
        authorityDid,
        spaceType: SPACE_TYPE,
        collection: moodMapMapper.COLLECTION,
        rkey: moodMapMapper.RKEY,
        uri: spaceRecordUri(
          authorityDid,
          moodMapMapper.COLLECTION,
          moodMapMapper.RKEY,
        ),
        localTable: 'Moods',
        localId: null,
        canonical: false,
        lastPulledAt: new Date(),
        syncError: null,
      });
      const payload = await getMoodsPayload(models);
      return { ok: true, source: 'space', payload };
    }

    const payload = await getMoodsPayload(models);
    const out = moodMapMapper.toRecord(payload);
    const res = await putRecord(space, moodMapMapper.COLLECTION, moodMapMapper.RKEY, out);
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: moodMapMapper.COLLECTION,
      rkey: moodMapMapper.RKEY,
      uri: res?.body?.uri || spaceRecordUri(
        authorityDid,
        moodMapMapper.COLLECTION,
        moodMapMapper.RKEY,
      ),
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Moods',
      localId: null,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`seeded moodMap to ${spaceRef(authorityDid)}`);
    return { ok: true, source: 'seeded', payload };
  });
}

async function syncListPrefs({
  accountId, list, models, ctx,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id) throw new Error('list is required for space sync');
  const input = {
    localListId: list.id,
    shareOnPopfeed: list.share_on_popfeed,
    publicListUri: list.public_list_uri,
    position: list.position,
  };
  const record = listPrefsMapper.toRecord(input);
  const rkey = listPrefsMapper.rkeyForLocalListId(list.id);
  const run = async ({ space, authorityDid }) => {
    const res = await putRecord(space, listPrefsMapper.COLLECTION, rkey, record);
    const uri = res?.body?.uri || spaceRecordUri(authorityDid, listPrefsMapper.COLLECTION, rkey);
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: listPrefsMapper.COLLECTION,
      rkey,
      uri,
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Lists',
      localId: list.id,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`synced listPrefs ${list.id} to ${spaceRef(authorityDid)}`);
    return {
      ok: true, collection: listPrefsMapper.COLLECTION, rkey, uri,
    };
  };
  const ctx2 = ctx || await getSpaceContext(accountId);
  return run(ctx2);
}

async function ensureListPrefsProjection({ accountId, list, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id) throw new Error('list is required for space sync');
  const rkey = listPrefsMapper.rkeyForLocalListId(list.id);
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const record = await getRecord(space, listPrefsMapper.COLLECTION, rkey);
    if (record) {
      const mapped = listPrefsMapper.fromRecord(record);
      if (mapped) {
        list.share_on_popfeed = Boolean(mapped.shareOnPopfeed);
        list.public_list_uri = mapped.publicListUri || null;
        if (Number.isFinite(Number(mapped.position))) {
          list.position = Number(mapped.position);
        }
        await list.save();
      }
      await upsertRecordLink(models, {
        location: 'space',
        authorityDid,
        spaceType: SPACE_TYPE,
        collection: listPrefsMapper.COLLECTION,
        rkey,
        uri: spaceRecordUri(authorityDid, listPrefsMapper.COLLECTION, rkey),
        localTable: 'Lists',
        localId: list.id,
        canonical: false,
        lastPulledAt: new Date(),
        syncError: null,
      });
      return { ok: true, source: 'space', list };
    }

    const input = {
      localListId: list.id,
      shareOnPopfeed: list.share_on_popfeed,
      publicListUri: list.public_list_uri,
      position: list.position,
    };
    const out = listPrefsMapper.toRecord(input);
    const res = await putRecord(space, listPrefsMapper.COLLECTION, rkey, out);
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: listPrefsMapper.COLLECTION,
      rkey,
      uri: res?.body?.uri || spaceRecordUri(authorityDid, listPrefsMapper.COLLECTION, rkey),
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'Lists',
      localId: list.id,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
    debug(`seeded listPrefs ${list.id} to ${spaceRef(authorityDid)}`);
    return { ok: true, source: 'seeded', list };
  });
}

async function findRecordLink(models, where) {
  if (!models?.AtRecordLink) return null;
  return models.AtRecordLink.findOne({ where });
}

async function deleteRecordLink(models, where) {
  if (!models?.AtRecordLink) return 0;
  return models.AtRecordLink.destroy({ where });
}

async function publishPublicListRecord({
  session, did, list, existingLink,
}) {
  const record = trackingListMapper.toRecord(list, {
    collection: trackingListMapper.PUBLIC_COLLECTION,
    listType: 'default',
  });
  const repo = did;
  if (existingLink?.rkey) {
    const res = await publicRepo.putRecord(session, {
      repo,
      collection: trackingListMapper.PUBLIC_COLLECTION,
      rkey: existingLink.rkey,
      record,
    });
    return {
      uri: res?.uri || existingLink.uri,
      cid: res?.cid || null,
      rkey: existingLink.rkey,
      record,
    };
  }
  const rkey = tid();
  const res = await publicRepo.createRecord(session, {
    repo,
    collection: trackingListMapper.PUBLIC_COLLECTION,
    rkey,
    record,
  });
  return {
    uri: res?.uri,
    cid: res?.cid || null,
    rkey,
    record,
  };
}

async function deletePublicListRecord({ session, did, link }) {
  if (!link?.rkey) return { deleted: false, reason: 'no-link' };
  try {
    await publicRepo.deleteRecord(session, {
      repo: did,
      collection: trackingListMapper.PUBLIC_COLLECTION,
      rkey: link.rkey,
    });
    return { deleted: true };
  } catch (e) {
    if (isNotFoundError(e)) return { deleted: true, reason: 'already-missing' };
    throw e;
  }
}

async function syncListItems({
  accountId, list, models, ctx,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id) throw new Error('list is required for space sync');
  const ctx2 = ctx || await getSpaceContext(accountId);
  const { session, space } = ctx2;
  const watchables = await models.Watchable.findAll({ where: { list_id: list.id } });
  const results = [];
  for (let i = 0; i < watchables.length; i += 1) {
    const watchable = watchables[i];
    // eslint-disable-next-line no-await-in-loop, no-use-before-define
    results.push(await syncWatchableRecord({
      accountId, list, watchable, models, session, space,
    }));
  }
  return { ok: true, count: results.length };
}

async function syncListRecord({
  accountId, list, models, ctx,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id) throw new Error('list is required for space sync');

  const ctx2 = ctx || await getSpaceContext(accountId);
  const { session, space, did } = ctx2;

  const publicWhere = {
    location: 'public',
    collection: trackingListMapper.PUBLIC_COLLECTION,
    localTable: 'Lists',
    localId: String(list.id),
  };
  const spaceWhere = {
    location: 'space',
    collection: trackingListMapper.SPACE_COLLECTION,
    localTable: 'Lists',
    localId: String(list.id),
  };

  let publicResult = null;
  if (list.share_on_popfeed) {
    const existingPublic = await findRecordLink(models, publicWhere);
    const published = await publishPublicListRecord({
      session, did, list, existingLink: existingPublic,
    });
    publicResult = published;
    await upsertRecordLink(models, {
      ...publicWhere,
      authorityDid: did,
      spaceType: null,
      rkey: published.rkey,
      uri: published.uri,
      cid: published.cid,
      rev: null,
      canonical: true,
      lastPushedAt: new Date(),
      syncError: null,
    });
    if (list.public_list_uri !== published.uri) {
      list.public_list_uri = published.uri;
      await list.save();
    }
  } else {
    const existingPublic = await findRecordLink(models, publicWhere);
    if (existingPublic) {
      await deletePublicListRecord({ session, did, link: existingPublic });
      await deleteRecordLink(models, publicWhere);
    }
    if (list.public_list_uri) {
      list.public_list_uri = null;
      await list.save();
    }
  }

  // Mirror/maintain private space tracking record (public->space when shared).
  const spaceRecord = trackingListMapper.toRecord(list, {
    collection: trackingListMapper.SPACE_COLLECTION,
    listType: list.share_on_popfeed ? 'default' : (list.list_type || 'default'),
  });
  const spaceRkey = trackingListMapper.rkeyForLocalListId(list.id);
  const res = await putRecord(space, trackingListMapper.SPACE_COLLECTION, spaceRkey, spaceRecord);
  const spaceUri = res?.body?.uri || spaceRecordUri(
    did,
    trackingListMapper.SPACE_COLLECTION,
    spaceRkey,
  );
  await upsertRecordLink(models, {
    ...spaceWhere,
    authorityDid: did,
    spaceType: SPACE_TYPE,
    rkey: spaceRkey,
    uri: spaceUri,
    cid: res?.body?.cid || null,
    rev: res?.body?.rev || null,
    canonical: !list.share_on_popfeed,
    lastPushedAt: new Date(),
    syncError: null,
  });

  // Sync list items (publish/mirror when shared; delete public copies when unshared).
  await syncListItems({
    accountId, list, models, ctx: ctx2,
  });

  // Keep listPrefs in sync too.
  await syncListPrefs({
    accountId, list, models, ctx: ctx2,
  });

  return {
    ok: true,
    listId: list.id,
    shared: Boolean(list.share_on_popfeed),
    public: publicResult,
    space: { uri: spaceUri, rkey: spaceRkey },
  };
}

async function publishPublicListItemRecord({
  session, did, list, watchable, existingLink,
}) {
  const record = trackingListItemMapper.toRecord(watchable, {
    collection: trackingListItemMapper.PUBLIC_COLLECTION,
    listUri: list.public_list_uri || '',
    listType: 'default',
  });
  const repo = did;
  if (existingLink?.rkey) {
    const res = await publicRepo.putRecord(session, {
      repo,
      collection: trackingListItemMapper.PUBLIC_COLLECTION,
      rkey: existingLink.rkey,
      record,
    });
    return {
      uri: res?.uri || existingLink.uri, cid: res?.cid || null, rkey: existingLink.rkey, record,
    };
  }
  const rkey = tid();
  const res = await publicRepo.createRecord(session, {
    repo,
    collection: trackingListItemMapper.PUBLIC_COLLECTION,
    rkey,
    record,
  });
  return {
    uri: res?.uri, cid: res?.cid || null, rkey, record,
  };
}

async function deletePublicListItemRecord({ session, did, link }) {
  if (!link?.rkey) return { deleted: false, reason: 'no-link' };
  try {
    await publicRepo.deleteRecord(session, {
      repo: did,
      collection: trackingListItemMapper.PUBLIC_COLLECTION,
      rkey: link.rkey,
    });
    return { deleted: true };
  } catch (e) {
    if (isNotFoundError(e)) return { deleted: true, reason: 'already-missing' };
    throw e;
  }
}

async function syncWatchableLogRecord({
  accountId,
  list,
  watchable,
  models,
  session: existingSession,
  space: existingSpace,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id || !watchable?.id) throw new Error('list and watchable are required');

  // Minimal S5.3: emit a log when there is concrete watched evidence.
  let hasWatchedEvidence = Boolean(watchable.last_played);
  if (!hasWatchedEvidence && models?.Episode && watchable?.id) {
    const watchedCount = await models.Episode.count({
      where: { watchable_id: watchable.id, watched: true },
    });
    hasWatchedEvidence = watchedCount > 0;
  }
  if (!hasWatchedEvidence) {
    return { skipped: true, reason: 'no-watch-evidence' };
  }

  const session = existingSession || await getSessionForAccount(accountId);
  const { did } = session;
  const space = existingSpace || (await openLibrarySpace(session)).space;

  const publicWhere = {
    location: 'public',
    collection: trackingLogMapper.PUBLIC_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchable.id),
  };
  const spaceWhere = {
    location: 'space',
    collection: trackingLogMapper.SPACE_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchable.id),
  };
  const rkey = trackingLogMapper.rkeyForWatchableId(watchable.id);

  let publicResult = null;
  if (list.share_on_popfeed) {
    const existingPublic = await findRecordLink(models, publicWhere);
    const record = trackingLogMapper.toRecord(watchable, {
      collection: trackingLogMapper.PUBLIC_COLLECTION,
    });
    if (existingPublic?.rkey) {
      const res = await publicRepo.putRecord(session, {
        repo: did,
        collection: trackingLogMapper.PUBLIC_COLLECTION,
        rkey: existingPublic.rkey,
        record,
      });
      publicResult = {
        uri: res?.uri || existingPublic.uri,
        cid: res?.cid || null,
        rkey: existingPublic.rkey,
      };
    } else {
      const newRkey = tid();
      const res = await publicRepo.createRecord(session, {
        repo: did,
        collection: trackingLogMapper.PUBLIC_COLLECTION,
        rkey: newRkey,
        record,
      });
      publicResult = { uri: res?.uri, cid: res?.cid || null, rkey: newRkey };
    }
    await upsertRecordLink(models, {
      ...publicWhere,
      authorityDid: did,
      spaceType: null,
      rkey: publicResult.rkey,
      uri: publicResult.uri,
      cid: publicResult.cid,
      rev: null,
      canonical: true,
      lastPushedAt: new Date(),
      syncError: null,
    });
  } else {
    const existingPublic = await findRecordLink(models, publicWhere);
    if (existingPublic) {
      try {
        await publicRepo.deleteRecord(session, {
          repo: did,
          collection: trackingLogMapper.PUBLIC_COLLECTION,
          rkey: existingPublic.rkey,
        });
      } catch (e) {
        if (!isNotFoundError(e)) throw e;
      }
      await deleteRecordLink(models, publicWhere);
    }
  }

  const spaceRecord = trackingLogMapper.toRecord(watchable, {
    collection: trackingLogMapper.SPACE_COLLECTION,
  });
  const res = await putRecord(space, trackingLogMapper.SPACE_COLLECTION, rkey, spaceRecord);
  const spaceUri = res?.body?.uri || spaceRecordUri(did, trackingLogMapper.SPACE_COLLECTION, rkey);
  await upsertRecordLink(models, {
    ...spaceWhere,
    authorityDid: did,
    spaceType: SPACE_TYPE,
    rkey,
    uri: spaceUri,
    cid: res?.body?.cid || null,
    rev: res?.body?.rev || null,
    canonical: !list.share_on_popfeed,
    lastPushedAt: new Date(),
    syncError: null,
  });
  return {
    ok: true,
    watchableId: watchable.id,
    public: publicResult,
    space: { uri: spaceUri, rkey },
  };
}

async function deleteWatchableLogRecord({ accountId, watchableId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  const session = await getSessionForAccount(accountId);
  const { did } = session;
  const { space } = await openLibrarySpace(session);
  const rkey = trackingLogMapper.rkeyForWatchableId(watchableId);
  const locations = ['public', 'space'];
  for (let i = 0; i < locations.length; i += 1) {
    const location = locations[i];
    const where = {
      location,
      collection: location === 'public'
        ? trackingLogMapper.PUBLIC_COLLECTION
        : trackingLogMapper.SPACE_COLLECTION,
      localTable: 'Watchables',
      localId: String(watchableId),
    };
    // eslint-disable-next-line no-await-in-loop
    const link = await findRecordLink(models, where);
    if (link) {
      try {
        if (location === 'public') {
          // eslint-disable-next-line no-await-in-loop
          await publicRepo.deleteRecord(session, {
            repo: did,
            collection: trackingLogMapper.PUBLIC_COLLECTION,
            rkey: link.rkey,
          });
        } else if (typeof space.delete === 'function') {
          // eslint-disable-next-line no-await-in-loop
          await space.delete(trackingLogMapper.SPACE_COLLECTION, { rkey });
        }
      } catch (e) {
        if (!isNotFoundError(e)) throw e;
      }
      // eslint-disable-next-line no-await-in-loop
      await deleteRecordLink(models, where);
    }
  }
  return { ok: true, watchableId };
}

async function syncWatchableRecord({
  accountId, list, watchable, models, session: existingSession, space: existingSpace,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  if (!list?.id || !watchable?.id) throw new Error('list and watchable are required');

  const session = existingSession || await getSessionForAccount(accountId);
  const { did } = session;
  const space = existingSpace || (await openLibrarySpace(session)).space;

  const publicWhere = {
    location: 'public',
    collection: trackingListItemMapper.PUBLIC_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchable.id),
  };
  const spaceWhere = {
    location: 'space',
    collection: trackingListItemMapper.SPACE_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchable.id),
  };
  const spaceRkey = trackingListItemMapper.rkeyForWatchableId(watchable.id);
  const spaceListUri = spaceRecordUri(
    did,
    trackingListMapper.SPACE_COLLECTION,
    trackingListMapper.rkeyForLocalListId(list.id),
  );

  let publicResult = null;
  if (list.share_on_popfeed && list.public_list_uri) {
    const existingPublic = await findRecordLink(models, publicWhere);
    const published = await publishPublicListItemRecord({
      session, did, list, watchable, existingLink: existingPublic,
    });
    publicResult = published;
    await upsertRecordLink(models, {
      ...publicWhere,
      authorityDid: did,
      spaceType: null,
      rkey: published.rkey,
      uri: published.uri,
      cid: published.cid,
      rev: null,
      canonical: true,
      lastPushedAt: new Date(),
      syncError: null,
    });
  } else {
    const existingPublic = await findRecordLink(models, publicWhere);
    if (existingPublic) {
      await deletePublicListItemRecord({ session, did, link: existingPublic });
      await deleteRecordLink(models, publicWhere);
    }
  }

  const spaceRecord = trackingListItemMapper.toRecord(watchable, {
    collection: trackingListItemMapper.SPACE_COLLECTION,
    listUri: list.share_on_popfeed ? (list.public_list_uri || spaceListUri) : spaceListUri,
    listType: list.share_on_popfeed ? 'default' : 'default',
  });
  const res = await putRecord(
    space,
    trackingListItemMapper.SPACE_COLLECTION,
    spaceRkey,
    spaceRecord,
  );
  const spaceUri = res?.body?.uri || spaceRecordUri(
    did,
    trackingListItemMapper.SPACE_COLLECTION,
    spaceRkey,
  );
  await upsertRecordLink(models, {
    ...spaceWhere,
    authorityDid: did,
    spaceType: SPACE_TYPE,
    rkey: spaceRkey,
    uri: spaceUri,
    cid: res?.body?.cid || null,
    rev: res?.body?.rev || null,
    canonical: !list.share_on_popfeed,
    lastPushedAt: new Date(),
    syncError: null,
  });

  let logResult = null;
  try {
    logResult = await syncWatchableLogRecord({
      accountId, list, watchable, models, session, space,
    });
  } catch (e) {
    debug(`watchable log sync failed ${watchable.id}: ${e.message}`);
  }

  return {
    ok: true,
    watchableId: watchable.id,
    public: publicResult,
    space: { uri: spaceUri, rkey: spaceRkey },
    log: logResult,
  };
}

async function deleteWatchableRecord({ accountId, watchableId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const session = await getSessionForAccount(accountId);
  const { did } = session;
  const { space } = await openLibrarySpace(session);

  const publicWhere = {
    location: 'public',
    collection: trackingListItemMapper.PUBLIC_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchableId),
  };
  const spaceWhere = {
    location: 'space',
    collection: trackingListItemMapper.SPACE_COLLECTION,
    localTable: 'Watchables',
    localId: String(watchableId),
  };

  const publicLink = await findRecordLink(models, publicWhere);
  if (publicLink) {
    await deletePublicListItemRecord({ session, did, link: publicLink });
    await deleteRecordLink(models, publicWhere);
  }

  const spaceRkey = trackingListItemMapper.rkeyForWatchableId(watchableId);
  try {
    // delete space record via public_repo-style XRPC is not available; use space.delete if present.
    if (typeof space.delete === 'function') {
      await space.delete(trackingListItemMapper.SPACE_COLLECTION, { rkey: spaceRkey });
    }
  } catch (e) {
    if (!isNotFoundError(e)) throw e;
  }
  await deleteRecordLink(models, spaceWhere);
  try {
    await deleteWatchableLogRecord({ accountId, watchableId, models });
  } catch (e) {
    debug(`watchable log delete failed ${watchableId}: ${e.message}`);
  }
  return { ok: true, watchableId };
}

async function deleteListRecord({ accountId, listId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const session = await getSessionForAccount(accountId);
  const { did } = session;
  const { space } = await openLibrarySpace(session);

  const publicWhere = {
    location: 'public',
    collection: trackingListMapper.PUBLIC_COLLECTION,
    localTable: 'Lists',
    localId: String(listId),
  };
  const spaceWhere = {
    location: 'space',
    collection: trackingListMapper.SPACE_COLLECTION,
    localTable: 'Lists',
    localId: String(listId),
  };
  const prefsWhere = {
    location: 'space',
    collection: listPrefsMapper.COLLECTION,
    localTable: 'Lists',
    localId: String(listId),
  };

  const publicLink = await findRecordLink(models, publicWhere);
  if (publicLink) {
    await deletePublicListRecord({ session, did, link: publicLink });
    await deleteRecordLink(models, publicWhere);
  }

  const spaceRkey = trackingListMapper.rkeyForLocalListId(listId);
  try {
    if (typeof space.delete === 'function') {
      await space.delete(trackingListMapper.SPACE_COLLECTION, { rkey: spaceRkey });
    }
  } catch (e) {
    if (!isNotFoundError(e)) throw e;
  }
  await deleteRecordLink(models, spaceWhere);

  const prefsRkey = listPrefsMapper.rkeyForLocalListId(listId);
  try {
    if (typeof space.delete === 'function') {
      await space.delete(listPrefsMapper.COLLECTION, { rkey: prefsRkey });
    }
  } catch (e) {
    if (!isNotFoundError(e)) throw e;
  }
  await deleteRecordLink(models, prefsWhere);
  return { ok: true, listId };
}

async function moveWatchableToList({
  accountId, watchableId, toListId, models,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const watchable = await models.Watchable.findByPk(watchableId);
  const toList = await models.List.findByPk(toListId);
  if (!watchable || !toList) throw new Error('watchable or list not found');
  const fromListId = watchable.list_id;
  if (Number(fromListId) === Number(toListId)) return { ok: true, moved: false };

  // D5-style: remove old published item records, then sync under new list.
  await deleteWatchableRecord({ accountId, watchableId, models });
  watchable.list_id = toList.id;
  await watchable.save();
  const synced = await syncWatchableRecord({
    accountId, list: toList, watchable, models,
  });
  return {
    ok: true, moved: true, fromListId, toListId: toList.id, synced,
  };
}

async function syncPerson({ accountId, person, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId || !person?.id) throw new Error('accountId and person are required');
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    const rkey = personMapper.rkeyForPersonId(person.id);
    const record = personMapper.toRecord(person);
    const res = await putRecord(space, personMapper.COLLECTION, rkey, record);
    const uri = res?.body?.uri || spaceRecordUri(authorityDid, personMapper.COLLECTION, rkey);
    await upsertRecordLink(models, {
      location: 'space', authorityDid, spaceType: SPACE_TYPE, collection: personMapper.COLLECTION, rkey, uri, cid: res?.body?.cid || null, rev: res?.body?.rev || null, localTable: 'People', localId: person.id, canonical: false, lastPushedAt: new Date(), syncError: null,
    });
    return { ok: true, uri, rkey };
  });
}

async function deletePersonRecord({ accountId, personId, models }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  const { space } = await getSpaceContext(accountId);
  const rkey = personMapper.rkeyForPersonId(personId);
  try { if (typeof space.delete === 'function') await space.delete(personMapper.COLLECTION, { rkey }); } catch (e) { if (!isNotFoundError(e)) throw e; }
  await deleteRecordLink(models, {
    location: 'space', collection: personMapper.COLLECTION, rkey, localTable: 'People', localId: String(personId),
  });
  return { ok: true };
}

async function syncWatchableRecommendations({
  accountId, watchableId, personIds, models,
}) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  const { space, authorityDid } = await getSpaceContext(accountId);
  const watchableUri = spaceRecordUri(
    authorityDid,
    trackingListItemMapper.SPACE_COLLECTION,
    trackingListItemMapper.rkeyForWatchableId(watchableId),
  );
  const ids = Array.isArray(personIds) ? personIds : [];
  for (let i = 0; i < ids.length; i += 1) {
    const personId = ids[i];
    const rkey = recommendationMapper.rkeyFor(watchableId, personId);
    const record = recommendationMapper.toRecord({ watchableId, personId, watchableUri });
    // eslint-disable-next-line no-await-in-loop
    const res = await putRecord(space, recommendationMapper.COLLECTION, rkey, record);
    const uri = res?.body?.uri || spaceRecordUri(
      authorityDid,
      recommendationMapper.COLLECTION,
      rkey,
    );
    // eslint-disable-next-line no-await-in-loop
    await upsertRecordLink(models, {
      location: 'space',
      authorityDid,
      spaceType: SPACE_TYPE,
      collection: recommendationMapper.COLLECTION,
      rkey,
      uri,
      cid: res?.body?.cid || null,
      rev: res?.body?.rev || null,
      localTable: 'WatchablePeople',
      localId: `${watchableId}:${personId}`,
      canonical: false,
      lastPushedAt: new Date(),
      syncError: null,
    });
  }
  return { ok: true, count: ids.length };
}

module.exports = {
  SPACE_TYPE,
  SPACE_SKEY,
  spacesEnabled,
  spaceRef,
  syncSettings,
  syncStreamingPrefs,
  readSettings,
  readStreamingPrefs,
  ensureSettingsProjection,
  ensureStreamingPrefsProjection,
  syncMoodMap,
  ensureMoodMapProjection,
  syncListPrefs,
  ensureListPrefsProjection,
  syncListRecord,
  syncWatchableRecord,
  deleteWatchableRecord,
  syncListItems,
  deleteListRecord,
  syncWatchableLogRecord,
  deleteWatchableLogRecord,
  moveWatchableToList,
  syncPerson,
  deletePersonRecord,
  syncWatchableRecommendations,
};
