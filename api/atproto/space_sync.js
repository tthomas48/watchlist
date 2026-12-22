const debug = require('debug')('watchlist:atproto:space-sync');
const { metaDb } = require('../meta_db');
const atproto = require('./oauth');
const settingsMapper = require('./records/settingsMapper');
const streamingPrefsMapper = require('./records/streamingPrefsMapper');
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

async function withLibrarySpace(accountId, fn) {
  const session = await getSessionForAccount(accountId);
  const { space } = await openLibrarySpace(session);
  return fn({ session, space, authorityDid: session.did });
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
};
