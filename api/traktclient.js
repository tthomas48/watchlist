const Trakt = require('trakt.tv');
const TraktImages = require('trakt.tv-images');
const TraktQueued = require('trakt.tv-queued');

/**
 * Trakt read surface (phase 3: read-only via one application-level account —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md). Every user identity concept
 * (OAuth login, per-user tokens, scrobbling, list writes, personalized
 * recommendations) is gone; what remains is search, id resolution, seasons,
 * videos, and images. `api/trakt_app_client.js` wraps this class with the
 * app token, a shared metadata cache, and an outbound budget.
 */
class TraktClient {
  /**
   * @param {string} clientId
   * @param {string} [clientSecret] required for token import/refresh
   * @param {string} [redirectUri] OAuth redirect URI; sent on refresh-token
   *   grants so the app client matches the auth script's flow
   */
  constructor(clientId, clientSecret, redirectUri) {
    this.traktClient = new Trakt({
      client_id: clientId,
      client_secret: clientSecret,
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      plugins: {
        images: TraktImages,
        queued: TraktQueued,
      },
      options: {
        images: {
          smallerImages: true, // reduce image size, save bandwidth. defaults to false.
          cached: true, // requires trakt.tv-cached
        },
        queued: {
          concurrency: 5,
          delay: 0.5,
        },
      },
    }, true);
  }

  /**
   * Resolve a movie or show by Trakt id (for validation / hydration).
   * `extended: full` gives overview/year/trailer/genres for the add-item
   * route's local Watchable (phase 2).
   * @param {'movie'|'show'} mediaType
   * @param {string|number} traktId
   * @returns {Promise<Array>} Trakt search.id rows, e.g. [{ movie: {...} }].
   */
  async searchByTraktId(mediaType, traktId) {
    const id = Number(traktId);
    if (!Number.isFinite(id) || id < 1) {
      throw new Error('invalid trakt id');
    }
    const t = mediaType === 'show' || mediaType === 'movie' ? mediaType : null;
    if (!t) {
      throw new Error('type must be movie or show');
    }
    return this.traktClient.search.id({
      id_type: 'trakt',
      id,
      type: t,
      extended: 'full',
    });
  }

  async getImages(ids) {
    return this.traktClient.images.get(ids);
  }

  async getSeasons(traktId) {
    return this.traktClient.seasons.summary({ id: traktId, extended: 'episodes' });
  }

  /**
   * Trakt text search. `type` e.g. "movie,show" or "person".
   * @param {string} [opts.fields] - Trakt search fields, e.g. "title,overview,people".
   * @param {number} [opts.limit]
   * @param {number} [opts.page]
   * @param {boolean} [opts.pagination] - If true, client wraps response with pagination metadata.
   */
  async searchText(query, type = 'movie,show', opts = {}) {
    const params = {
      query,
      type,
      extended: 'full',
    };
    const fields = opts.fields != null ? String(opts.fields).trim() : '';
    if (fields) {
      params.fields = fields;
    }
    if (opts.limit != null && opts.limit !== '') {
      params.limit = Number(opts.limit);
    }
    if (opts.page != null && opts.page !== '') {
      params.page = Number(opts.page);
    }
    if (opts.pagination === true) {
      params.pagination = true;
    }
    return this.traktClient.search.text(params);
  }

  /**
   * Trakt videos for a movie or show (trailers, teasers, etc.).
   * Not exposed by trakt.tv methods.json yet, so call via _call.
   * @param {'movie'|'show'} mediaType
   * @param {string|number} id - slug or numeric trakt id
   * @returns {Promise<Array>}
   */
  async getVideos(mediaType, id) {
    let collection;
    if (mediaType === 'show') {
      collection = 'shows';
    } else if (mediaType === 'movie') {
      collection = 'movies';
    } else {
      throw new Error('type must be movie or show');
    }
    if (id == null || String(id).trim() === '') {
      throw new Error('invalid id');
    }
    // eslint-disable-next-line no-underscore-dangle
    const videos = await this.traktClient._call({
      opts: {},
      method: 'GET',
      url: `/${collection}/:id/videos`,
    }, { id });
    return Array.isArray(videos) ? videos : [];
  }
}

module.exports = TraktClient;
