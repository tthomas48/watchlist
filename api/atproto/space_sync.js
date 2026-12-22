const debug = require('debug')('watchlist:atproto:space-sync');
const settingsMapper = require('./records/settingsMapper');
const streamingPrefsMapper = require('./records/streamingPrefsMapper');

const SPACE_TYPE = 'app.creditsroll.library';
const SPACE_SKEY = 'self';

function spacesEnabled() {
  return String(process.env.ATPROTO_SPACES_ENABLED || '').trim().toLowerCase() === 'true';
}

/**
 * Spaces are beta; real space XRPC support depends on the user's PDS.
 * This function is a conservative capability gate until S2 probe is implemented.
 */
function isSpaceSyncAvailable() {
  return spacesEnabled();
}

function spaceRef(authorityDid) {
  return `at:space/${authorityDid}/${SPACE_TYPE}/${SPACE_SKEY}`;
}

async function publishRecord(/* { session, authorityDid, collection, rkey, record } */) {
  // S2/S3 TODO: implement real space write once PDS space APIs are confirmed.
  // Intentionally not implemented to avoid writing to unsupported endpoints.
  throw new Error('ATProto Spaces sync is not implemented yet');
}

async function readRecord(/* { session, authorityDid, collection, rkey } */) {
  throw new Error('ATProto Spaces sync is not implemented yet');
}

async function syncSettings({ row, session, authorityDid }) {
  if (!isSpaceSyncAvailable()) return { skipped: true, reason: 'spaces-disabled' };
  const record = settingsMapper.toRecord(row);
  try {
    await publishRecord({
      session,
      authorityDid,
      collection: settingsMapper.COLLECTION,
      rkey: settingsMapper.RKEY,
      record,
    });
    return { ok: true, collection: settingsMapper.COLLECTION, rkey: settingsMapper.RKEY };
  } catch (e) {
    debug(`settings sync failed: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

async function syncStreamingPrefs({ row, session, authorityDid }) {
  if (!isSpaceSyncAvailable()) return { skipped: true, reason: 'spaces-disabled' };
  const record = streamingPrefsMapper.toRecord(row);
  try {
    await publishRecord({
      session,
      authorityDid,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
      record,
    });
    return {
      ok: true,
      collection: streamingPrefsMapper.COLLECTION,
      rkey: streamingPrefsMapper.RKEY,
    };
  } catch (e) {
    debug(`streamingPrefs sync failed: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

module.exports = {
  SPACE_TYPE,
  SPACE_SKEY,
  spacesEnabled,
  isSpaceSyncAvailable,
  spaceRef,
  syncSettings,
  syncStreamingPrefs,
  // exported for future S2/S3 implementation/testing
  publishRecord,
  readRecord,
};
