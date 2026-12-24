/**
 * Map local UserStreamingAccess row <-> app.creditsroll.streamingPrefs space record.
 * Pure functions; no DB/IO.
 */

const COLLECTION = 'app.creditsroll.streamingPrefs';
const RKEY = 'self';

function parseJsonArray(value) {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** @param {object|null|undefined} row */
function toRecord(row) {
  const now = new Date().toISOString();
  return {
    $type: COLLECTION,
    country: String(row?.country || 'us'),
    directServiceIds: parseJsonArray(row?.directServiceIds ?? row?.direct_service_ids),
    addonsByHost: parseJsonObject(row?.addonsByHost ?? row?.addons_by_host),
    receiversEnabled: parseJsonObject(row?.receiversEnabled ?? row?.receivers_enabled),
    createdAt: row?.createdAt ? new Date(row.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

/** @param {object|null|undefined} record */
function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const directServiceIds = Array.isArray(record.directServiceIds)
    ? record.directServiceIds.map((v) => String(v))
    : [];
  const addonsByHost = record.addonsByHost
    && typeof record.addonsByHost === 'object'
    && !Array.isArray(record.addonsByHost)
    ? record.addonsByHost
    : {};
  const receiversEnabled = record.receiversEnabled
    && typeof record.receiversEnabled === 'object'
    && !Array.isArray(record.receiversEnabled)
    ? record.receiversEnabled
    : {};
  return {
    country: String(record.country || 'us'),
    directServiceIds: JSON.stringify(directServiceIds),
    addonsByHost: JSON.stringify(addonsByHost),
    receiversEnabled: JSON.stringify(receiversEnabled),
  };
}

module.exports = {
  COLLECTION,
  RKEY,
  toRecord,
  fromRecord,
};
