/**
 * Map local list prefs/share state <-> app.creditsroll.listPrefs space record.
 * Pure functions; no DB/IO.
 */

const COLLECTION = 'app.creditsroll.listPrefs';

function rkeyForLocalListId(localListId) {
  return `list-${String(localListId)}`;
}

/**
 * @param {object} input
 */
function toRecord(input = {}) {
  const now = new Date().toISOString();
  return {
    $type: COLLECTION,
    localListId: String(input.localListId),
    shareOnPopfeed: Boolean(input.shareOnPopfeed),
    publicListUri: input.publicListUri ? String(input.publicListUri) : undefined,
    viewMode: input.viewMode ? String(input.viewMode) : undefined,
    videoStoreMode: input.videoStoreMode == null ? undefined : Boolean(input.videoStoreMode),
    sort: input.sort ? String(input.sort) : undefined,
    position: Number.isFinite(Number(input.position)) ? Number(input.position) : undefined,
    createdAt: input.createdAt ? new Date(input.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

/** @param {object|null|undefined} record */
function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    localListId: record.localListId == null ? null : String(record.localListId),
    shareOnPopfeed: Boolean(record.shareOnPopfeed),
    publicListUri: record.publicListUri ? String(record.publicListUri) : null,
    viewMode: record.viewMode ? String(record.viewMode) : null,
    videoStoreMode: record.videoStoreMode == null ? null : Boolean(record.videoStoreMode),
    sort: record.sort ? String(record.sort) : null,
    position: Number.isFinite(Number(record.position)) ? Number(record.position) : null,
  };
}

module.exports = {
  COLLECTION,
  rkeyForLocalListId,
  toRecord,
  fromRecord,
};
