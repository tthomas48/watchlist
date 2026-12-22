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

async function getRecord(space, collection, rkey) {
  const res = await space.getRecord(collection, rkey);
  return res?.body?.value ?? res?.value ?? null;
}

async function syncSettings({ accountId, row }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const record = settingsMapper.toRecord(row);
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    await putRecord(space, settingsMapper.COLLECTION, settingsMapper.RKEY, record);
    debug(`synced settings to ${spaceRef(authorityDid)}`);
    return { ok: true, collection: settingsMapper.COLLECTION, rkey: settingsMapper.RKEY };
  });
}

async function syncStreamingPrefs({ accountId, row }) {
  if (!spacesEnabled()) return { skipped: true, reason: 'spaces-disabled' };
  if (!accountId) throw new Error('accountId is required for space sync');
  const record = streamingPrefsMapper.toRecord(row);
  return withLibrarySpace(accountId, async ({ space, authorityDid }) => {
    await putRecord(
      space,
      streamingPrefsMapper.COLLECTION,
      streamingPrefsMapper.RKEY,
      record,
    );
    debug(`synced streamingPrefs to ${spaceRef(authorityDid)}`);
    return {
      ok: true,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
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

module.exports = {
  SPACE_TYPE,
  SPACE_SKEY,
  spacesEnabled,
  spaceRef,
  syncSettings,
  syncStreamingPrefs,
  readSettings,
  readStreamingPrefs,
};
