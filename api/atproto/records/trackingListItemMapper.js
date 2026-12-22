/**
 * Map local Watchable row <-> Popfeed-shaped listItem record.
 * Used for private space tracking records (app.creditsroll.tracking.listItem)
 * and public social.popfeed.feed.listItem.
 */

const SPACE_COLLECTION = 'app.creditsroll.tracking.listItem';
const PUBLIC_COLLECTION = 'social.popfeed.feed.listItem';

function rkeyForWatchableId(watchableId) {
  return `item-${String(watchableId)}`;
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
  const t = String(watchable?.media_type || watchable?.creativeWorkType || '').toLowerCase();
  if (t === 'movie') return 'movie';
  if (t === 'show' || t === 'tv' || t === 'tv_show') return 'tv_show';
  return t || 'movie';
}

function toRecord(watchable, { collection = SPACE_COLLECTION, listUri, listType } = {}) {
  const now = new Date().toISOString();
  const record = {
    $type: collection,
    identifiers: identifiersForWatchable(watchable),
    creativeWorkType: creativeWorkTypeForWatchable(watchable),
    addedAt: watchable?.added_at ? new Date(watchable.added_at).toISOString() : now,
    listUri: String(listUri || ''),
  };
  if (watchable?.title) record.title = String(watchable.title);
  if (listType) record.listType = String(listType);
  if (Array.isArray(watchable?.genres) && watchable.genres.length) record.genres = watchable.genres;
  if (watchable?.year) record.releaseDate = String(watchable.year);
  if (watchable?.image) record.posterUrl = String(watchable.image);
  return record;
}

function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    identifiers: record.identifiers || {},
    creativeWorkType: record.creativeWorkType || null,
    title: record.title || null,
    listUri: record.listUri || null,
    listType: record.listType || null,
    addedAt: record.addedAt || null,
  };
}

module.exports = {
  SPACE_COLLECTION,
  PUBLIC_COLLECTION,
  rkeyForWatchableId,
  toRecord,
  fromRecord,
  identifiersForWatchable,
};
