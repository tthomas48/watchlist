/**
 * Map local Settings row <-> app.creditsroll.settings space record.
 * Pure functions; no DB/IO.
 */

const COLLECTION = 'app.creditsroll.settings';
const RKEY = 'self';

/** @param {object|null|undefined} row Sequelize Settings row/plain object */
function toRecord(row) {
  const now = new Date().toISOString();
  const googletvHost = row?.googletv_host ?? row?.googletvHost ?? null;
  const googletvPort = row?.googletv_port ?? row?.googletvPort ?? null;
  return {
    $type: COLLECTION,
    googletvHost: googletvHost == null || googletvHost === '' ? undefined : String(googletvHost),
    googletvPort: googletvPort == null || googletvPort === '' ? undefined : String(googletvPort),
    createdAt: row?.createdAt ? new Date(row.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

/** @param {object|null|undefined} record */
function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    googletv_host: record.googletvHost == null ? null : String(record.googletvHost),
    googletv_port: record.googletvPort == null ? null : String(record.googletvPort),
  };
}

module.exports = {
  COLLECTION,
  RKEY,
  toRecord,
  fromRecord,
};
