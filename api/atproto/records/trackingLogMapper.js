/**
 * Map local watch state <-> Popfeed-shaped log record.
 * Minimal S5.3: create/update a single idempotent log per watchable when there
 * is meaningful watched state. No guessed episode dates.
 */

const SPACE_COLLECTION = 'app.creditsroll.tracking.log';
const PUBLIC_COLLECTION = 'social.popfeed.feed.log';

function rkeyForWatchableId(watchableId) {
  return `log-watchable-${String(watchableId)}`;
}

function normalizeImdbId(value) {
  if (value == null || value === '') return undefined;
  const s = String(value).trim();
  if (!s) return undefined;
  if (s.startsWith('tt')) return s;
  if (/^\d+$/.test(s)) return `tt${s.padStart(7, '0')}`;
  return s;
}

function normalizeTmdbId(value) {
  if (value == null || value === '') return undefined;
  const s = String(value).trim();
  return s || undefined;
}

function identifiersForWatchable(watchable) {
  const ids = {};
  const tmdbId = normalizeTmdbId(watchable?.tmdb_id ?? watchable?.tmdbId);
  const imdbId = normalizeImdbId(watchable?.imdb_id ?? watchable?.imdbId);
  if (tmdbId) ids.tmdbId = tmdbId;
  if (imdbId) ids.imdbId = imdbId;
  return ids;
}

function creativeWorkTypeForWatchable(watchable) {
  const t = String(watchable?.media_type || '').toLowerCase();
  if (t === 'movie') return 'movie';
  if (t === 'show' || t === 'tv' || t === 'tv_show') return 'tv_show';
  return t || 'movie';
}

function toRecord(watchable, { collection = SPACE_COLLECTION } = {}) {
  const now = new Date().toISOString();
  const experienced = watchable?.last_played ? new Date(watchable.last_played) : null;
  const experiencedOn = experienced && !Number.isNaN(experienced.getTime())
    ? experienced.toISOString().slice(0, 10)
    : now.slice(0, 10);
  const record = {
    $type: collection,
    creativeWorkType: creativeWorkTypeForWatchable(watchable),
    identifiers: identifiersForWatchable(watchable),
    experiencedOn,
    createdAt: watchable?.last_played ? new Date(watchable.last_played).toISOString() : now,
  };
  if (watchable?.title) record.title = String(watchable.title);
  return record;
}

function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    identifiers: record.identifiers || {},
    creativeWorkType: record.creativeWorkType || null,
    title: record.title || null,
    experiencedOn: record.experiencedOn || null,
  };
}

module.exports = {
  SPACE_COLLECTION,
  PUBLIC_COLLECTION,
  rkeyForWatchableId,
  toRecord,
  fromRecord,
};
