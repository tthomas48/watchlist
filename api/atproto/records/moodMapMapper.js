/**
 * Map local mood/genre mapping state <-> app.creditsroll.moodMap space record.
 * Pure functions; no DB/IO.
 */

const COLLECTION = 'app.creditsroll.moodMap';
const RKEY = 'self';

/**
 * @param {{ moods?: Array, mappings?: Array }} input
 */
function toRecord(input = {}) {
  const now = new Date().toISOString();
  const moods = Array.isArray(input.moods) ? input.moods.map((m) => ({
    slug: String(m.slug || ''),
    label: String(m.label || m.slug || ''),
    sortOrder: Number.isFinite(Number(m.sortOrder ?? m.sort_order))
      ? Number(m.sortOrder ?? m.sort_order)
      : 0,
  })).filter((m) => m.slug) : [];

  const mappings = Array.isArray(input.mappings) ? input.mappings.map((m) => ({
    genreSlug: String(m.genreSlug || m.genre_slug || ''),
    moodSlug: String(m.moodSlug || m.mood_slug || ''),
  })).filter((m) => m.genreSlug && m.moodSlug) : [];

  return {
    $type: COLLECTION,
    moods,
    mappings,
    createdAt: input.createdAt ? new Date(input.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

/** @param {object|null|undefined} record */
function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    moods: Array.isArray(record.moods) ? record.moods.map((m) => ({
      slug: String(m?.slug || ''),
      label: String(m?.label || m?.slug || ''),
      sortOrder: Number.isFinite(Number(m?.sortOrder)) ? Number(m.sortOrder) : 0,
    })).filter((m) => m.slug) : [],
    mappings: Array.isArray(record.mappings) ? record.mappings.map((m) => ({
      genreSlug: String(m?.genreSlug || ''),
      moodSlug: String(m?.moodSlug || ''),
    })).filter((m) => m.genreSlug && m.moodSlug) : [],
  };
}

module.exports = {
  COLLECTION,
  RKEY,
  toRecord,
  fromRecord,
};
