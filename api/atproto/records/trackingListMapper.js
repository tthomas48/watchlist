/**
 * Map local List row <-> Popfeed-shaped list record.
 * Used for private space tracking records (app.creditsroll.tracking.list)
 * and as the base shape for public social.popfeed.feed.list.
 */

const SPACE_COLLECTION = 'app.creditsroll.tracking.list';
const PUBLIC_COLLECTION = 'social.popfeed.feed.list';

function rkeyForLocalListId(localListId) {
  return `list-${String(localListId)}`;
}

function toRecord(list, { collection = SPACE_COLLECTION, listType } = {}) {
  const now = new Date().toISOString();
  const record = {
    $type: collection,
    name: String(list?.name || 'Untitled list'),
    createdAt: list?.createdAt ? new Date(list.createdAt).toISOString() : now,
  };
  if (list?.description) record.description = String(list.description);
  const lt = listType || (list?.share_on_popfeed ? 'default' : 'default');
  if (lt) record.listType = String(lt);
  record.ordered = false;
  return record;
}

function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    name: record.name == null ? null : String(record.name),
    description: record.description == null ? null : String(record.description),
    listType: record.listType == null ? null : String(record.listType),
    ordered: Boolean(record.ordered),
  };
}

module.exports = {
  SPACE_COLLECTION,
  PUBLIC_COLLECTION,
  rkeyForLocalListId,
  toRecord,
  fromRecord,
};
