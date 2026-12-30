/**
 * Map local Settings row <-> app.creditsroll.settings space record.
 * Pure functions; no DB/IO.
 */

const COLLECTION = 'app.creditsroll.settings';
const RKEY = 'self';

/** @param {object|null|undefined} row Sequelize Settings row/plain object */
function toRecord(row) {
  const now = new Date().toISOString();
  return {
    $type: COLLECTION,
    createdAt: row?.createdAt ? new Date(row.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

/** @param {object|null|undefined} record */
function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {};
}

module.exports = {
  COLLECTION,
  RKEY,
  toRecord,
  fromRecord,
};
