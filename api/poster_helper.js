const debug = require('debug')('watchlist:api:poster');
const { getTraktId } = require('./helpers');

/**
 * Best-effort poster URL from Trakt search/list item with extended: full.
 */
function posterFromExtendedItem(item) {
  const t = item?.type;
  const entity = t ? item[t] : null;
  const poster = entity?.images?.poster;
  const normalized = normalizePosterValue(poster);
  if (normalized) {
    debug(
      'embedded poster hit type=%s traktId=%s rawType=%s url=%s',
      t,
      entity?.ids?.trakt ?? 'unknown',
      Array.isArray(poster) ? 'array' : typeof poster,
      normalized,
    );
  } else if (poster != null) {
    debug(
      'embedded poster present but unusable type=%s traktId=%s rawType=%s raw=%o',
      t,
      entity?.ids?.trakt ?? 'unknown',
      Array.isArray(poster) ? 'array' : typeof poster,
      poster,
    );
  } else {
    debug('embedded poster missing type=%s traktId=%s', t, entity?.ids?.trakt ?? 'unknown');
  }
  return normalized;
}

function normalizePosterValue(poster) {
  if (!poster) {
    return null;
  }
  if (typeof poster === 'string') {
    const s = poster.trim();
    if (!s) {
      return null;
    }
    if (s.startsWith('//')) {
      const url = `https:${s}`;
      return /^https?:\/\//i.test(url) ? url : null;
    }
    // Trakt CDN paths without scheme (e.g. media.trakt.tv/movies/385396/medium/poster.webp).
    // Anchored to a trakt.tv host so a string that merely CONTAINS ".trakt.tv/"
    // (e.g. evil.example/proxy?u=.trakt.tv/) cannot smuggle a non-Trakt host
    // past this branch — the old unanchored substring match did exactly that.
    // Keep the .webp suffix: the extensionless path 404s on the CDN (verified
    // Dec 2026). Stripping used to expose a working .../file.jpg when Trakt's
    // URLs had a real extension underneath, but the current extensionless
    // sources serve only the .webp file.
    if (/^(?:[a-z0-9-]+\.)+trakt\.tv\//i.test(s) && !/^https?:\/\//i.test(s)) {
      return `https://${s}`;
    }
    // Never return non-URL-ish strings; avoid <img src="[object Object]"> etc.
    return /^https?:\/\//i.test(s) ? s : null;
  }
  if (Array.isArray(poster) && poster.length) {
    // Trakt ships arrays; the tail is the preferred size but may be
    // unusable — fall back through earlier entries instead of dropping
    // the poster entirely.
    for (let i = poster.length - 1; i >= 0; i -= 1) {
      const out = normalizePosterValue(poster[i]);
      if (out) {
        return out;
      }
    }
    return null;
  }
  // Poster objects (e.g. { full, medium, thumb }) carry size variants.
  if (typeof poster === 'object') {
    const preferred = [poster.full, poster.medium, poster.thumb, poster.small];
    for (let i = 0; i < preferred.length; i += 1) {
      if (typeof preferred[i] === 'string' && preferred[i]) {
        return normalizePosterValue(preferred[i]);
      }
    }
    const vals = Object.values(poster);
    for (let i = 0; i < vals.length; i += 1) {
      if (typeof vals[i] === 'string' && vals[i]) {
        return normalizePosterValue(vals[i]);
      }
    }
  }
  return null;
}

async function posterUrlForCandidate(traktClient, item) {
  const id = getTraktId(item);
  const type = item?.type;
  const title = item?.[type]?.title || null;
  debug('poster lookup start type=%s traktId=%s title=%j', type, id, title);

  const direct = posterFromExtendedItem(item);
  if (direct) {
    debug('poster lookup resolved from embedded image type=%s traktId=%s', type, id);
    return direct;
  }
  if (!id || !type) {
    debug('poster lookup skipped missing id/type type=%s traktId=%s', type, id);
    return null;
  }

  const idNum = Number(id);

  // The trakt.tv-images plugin fallback (fanart/omdb/tmdb/tvdb lookups) was
  // removed: it was dead in this deployment (no API keys configured, omdb
  // requires a key) and Trakt search rows embed images now.

  try {
    debug('poster lookup requesting search.id extended=full type=%s traktId=%s', type, id);
    // Through the caller's client method (the app-level client in phase 3)
    // so this fallback is meta-cached and budgeted like every other call,
    // never a raw lib call.
    const items = await traktClient.searchByTraktId(type, idNum);
    const entity = items?.[0]?.[type];
    const images = entity?.images;
    debug(
      'poster lookup search response type=%s traktId=%s hasPoster=%s posterRaw=%o',
      type,
      id,
      Boolean(images?.poster),
      images?.poster,
    );
    const out = normalizePosterValue(images?.poster) || null;
    if (out) {
      debug('poster lookup normalized success type=%s traktId=%s url=%s', type, id, out);
    } else {
      debug('poster lookup normalized empty type=%s traktId=%s', type, id);
    }
    return out;
  } catch (e) {
    debug(
      'poster lookup search error type=%s traktId=%s name=%s message=%s',
      type,
      id,
      e?.name || 'Error',
      e?.message || e,
    );
    return null;
  }
}

module.exports = {
  posterFromExtendedItem,
  posterUrlForCandidate,
  normalizePosterValue,
};
