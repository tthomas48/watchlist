const {
  normalizePosterValue,
  posterFromExtendedItem,
  posterUrlForCandidate,
} = require('./poster_helper');

describe('poster_helper', () => {
  describe('normalizePosterValue', () => {
    it('prefixes https for Trakt CDN host path with trailing .webp, keeping .webp', () => {
      // The extensionless path 404s on Trakt's CDN; only .../poster.webp serves.
      const raw =
        'media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg.webp';
      expect(normalizePosterValue(raw)).toBe(
        'https://media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg.webp',
      );
    });

    it('adds https for Trakt CDN path without .webp', () => {
      const raw =
        'media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg';
      expect(normalizePosterValue(raw)).toBe(
        'https://media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg',
      );
    });

    it('leaves full https URLs unchanged', () => {
      const url = 'https://example.com/poster.png';
      expect(normalizePosterValue(url)).toBe(url);
    });

    it('normalizes protocol-relative URLs', () => {
      expect(normalizePosterValue('//cdn.example/x.jpg')).toBe('https://cdn.example/x.jpg');
    });

    it('normalizes last element of array (Trakt shape)', () => {
      const raw = [
        'media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg.webp',
      ];
      expect(normalizePosterValue(raw)).toBe(
        'https://media.trakt.tv/images/movies/001/333/279/posters/medium/d2d3cfc787.jpg.webp',
      );
    });

    it('serves the live Trakt CDN shape without stripping .webp (regression)', () => {
      // Shape returned by /search/trakt/:id?extended=full as of Dec 2026:
      // https://media.trakt.tv/movies/385396/medium/poster -> 404,
      // .../poster.webp -> 200 image/webp.
      expect(
        normalizePosterValue(['media.trakt.tv/movies/385396/medium/poster.webp']),
      ).toBe('https://media.trakt.tv/movies/385396/medium/poster.webp');
    });

    it('keeps .webp through protocol-relative Trakt URLs', () => {
      expect(
        normalizePosterValue('//media.trakt.tv/movies/385396/medium/poster.webp'),
      ).toBe('https://media.trakt.tv/movies/385396/medium/poster.webp');
    });

    it('rejects non-Trakt hosts that merely contain ".trakt.tv/"', () => {
      // The match is anchored to a trakt.tv host: a smuggled marker in a
      // path or query string must not yield a fetchable poster URL.
      expect(normalizePosterValue('evil.example/proxy?u=.trakt.tv/')).toBe(null);
      expect(normalizePosterValue('169.254.169.254/latest/meta-data/.trakt.tv/x')).toBe(null);
      expect(normalizePosterValue('ftp://media.trakt.tv/x.webp')).toBe(null);
    });

    it('accepts multi-label Trakt subdomain hosts', () => {
      expect(normalizePosterValue('cdn.media.trakt.tv/movies/1/medium/poster.webp')).toBe(
        'https://cdn.media.trakt.tv/movies/1/medium/poster.webp',
      );
    });

    it('falls back through array entries when the tail is unusable', () => {
      const raw = ['https://good.example/a.webp', 'not a url'];
      expect(normalizePosterValue(raw)).toBe('https://good.example/a.webp');
    });

    it('prefers full on poster objects', () => {
      expect(
        normalizePosterValue({
          full: 'https://tmdb.org/poster.jpg',
          medium: 'ignored',
        }),
      ).toBe('https://tmdb.org/poster.jpg');
    });

    it('returns null for non-URL garbage strings', () => {
      expect(normalizePosterValue('not a url')).toBe(null);
    });
  });

  describe('posterFromExtendedItem', () => {
    it('reads nested movie images.poster Trakt path', () => {
      const item = {
        type: 'movie',
        movie: {
          ids: { trakt: 1333279 },
          images: {
            poster: [
              'media.trakt.tv/images/movies/001/333/279/posters/medium/x.jpg.webp',
            ],
          },
        },
      };
      expect(posterFromExtendedItem(item)).toBe(
        'https://media.trakt.tv/images/movies/001/333/279/posters/medium/x.jpg.webp',
      );
    });
  });

  describe('posterUrlForCandidate', () => {
    const embeddedUrl =
      'https://media.trakt.tv/images/movies/001/333/279/posters/medium/x.jpg.webp';

    it('returns embedded list poster without calling getImages or search', async () => {
      const traktClient = {
        getImages: jest.fn(),
        searchByTraktId: jest.fn(),
      };
      const item = {
        type: 'movie',
        movie: {
          ids: { trakt: 42 },
          images: {
            poster: ['media.trakt.tv/images/movies/001/333/279/posters/medium/x.jpg.webp'],
          },
        },
      };
      await expect(posterUrlForCandidate(traktClient, item)).resolves.toBe(embeddedUrl);
      expect(traktClient.getImages).not.toHaveBeenCalled();
      expect(traktClient.searchByTraktId).not.toHaveBeenCalled();
    });

    it('falls back to the client search when the embedded poster is missing', async () => {
      // The trakt.tv-images plugin chain is gone: getImages must never be
      // called, even when the client still exposes the method.
      const traktClient = {
        getImages: jest.fn(),
        searchByTraktId: jest.fn().mockResolvedValue([
          {
            movie: {
              images: {
                poster: [
                  'media.trakt.tv/images/movies/000/000/001/posters/medium/y.jpg.webp',
                ],
              },
            },
          },
        ]),
      };
      const item = {
        type: 'movie',
        movie: { ids: { trakt: 1 }, title: 'No Images' },
      };
      await expect(posterUrlForCandidate(traktClient, item)).resolves.toBe(
        'https://media.trakt.tv/images/movies/000/000/001/posters/medium/y.jpg.webp',
      );
      expect(traktClient.getImages).not.toHaveBeenCalled();
      expect(traktClient.searchByTraktId).toHaveBeenCalledWith('movie', 1);
    });

    it('returns null when the search fallback has no poster either', async () => {
      const traktClient = {
        getImages: jest.fn().mockResolvedValue({ poster: 'https://ignored.example/x.jpg' }),
        searchByTraktId: jest.fn().mockResolvedValue([{ movie: {} }]),
      };
      const item = {
        type: 'movie',
        movie: { ids: { trakt: 7 } },
      };
      await expect(posterUrlForCandidate(traktClient, item)).resolves.toBe(null);
      expect(traktClient.getImages).not.toHaveBeenCalled();
      expect(traktClient.searchByTraktId).toHaveBeenCalledWith('movie', 7);
    });
  });
});
