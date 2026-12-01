const Sentry = require('@sentry/node');
const Api = require('./api');

describe('api', () => {
  describe('createWatchable', () => {
    const genreMap = { comedy: ['light'], romance: ['date_night', 'comfort'] };

    it.each([
      [{
        type: 'movie',
        movie: {
          ids: { imdb: 'tt1234', tmdb: '2343', trakt: '1111' },
          title: 'A Movie',
          homepage: 'https://example.com',
          year: 2021,
        },
      }, {
        homepage: 'https://example.com',
        overview: null,
        year: 2021,
        trailer_url: null,
        genres: null,
        moods: null,
        genres_locked: false,
        imdb_id: 'tt1234',
        media_type: 'movie',
        title: 'A Movie',
        tmdb_id: '2343',
        trakt_id: '1111',
        list_id: 5,
        web_url: null,
        streaming_service_id: null,
        streaming_addon_id: null,
      }],
      [{}, {
        homepage: undefined,
        overview: null,
        year: null,
        trailer_url: null,
        genres: null,
        moods: null,
        genres_locked: false,
        imdb_id: undefined,
        media_type: undefined,
        title: null,
        tmdb_id: undefined,
        trakt_id: undefined,
        list_id: 5,
        web_url: null,
        streaming_service_id: null,
        streaming_addon_id: null,
      }],
    ])('should return a promise for creating the watchable', (input, toSave) => {
      const api = new Api();
      const models = {
        Watchable: { create: jest.fn().mockReturnValue(Promise.resolve({})) },
        WatchableUrl: { },
      };
      const output = api.createWatchable(models, 5, input, genreMap);
      expect(output).not.toBeNull();
      expect(models.Watchable.create).toHaveBeenCalledWith(toSave);
    });

    it('persists trailer_url from Trakt full payload when present', () => {
      const api = new Api();
      const models = {
        Watchable: { create: jest.fn().mockReturnValue(Promise.resolve({})) },
        WatchableUrl: { },
      };
      api.createWatchable(models, 5, {
        type: 'movie',
        movie: {
          ids: { trakt: '1111' },
          title: 'A Movie',
          trailer: 'https://youtube.com/watch?v=abc',
        },
      }, genreMap);
      expect(models.Watchable.create).toHaveBeenCalledWith(
        expect.objectContaining({ trailer_url: 'https://youtube.com/watch?v=abc' }),
      );
    });

    it('persists added_at from Trakt listed_at', () => {
      const api = new Api();
      const models = {
        Watchable: { create: jest.fn().mockReturnValue(Promise.resolve({})) },
        WatchableUrl: { },
      };
      api.createWatchable(models, 5, {
        type: 'movie',
        listed_at: '2024-06-01T12:00:00.000Z',
        movie: {
          ids: { trakt: '1111' },
          title: 'A Movie',
        },
      }, genreMap);
      expect(models.Watchable.create).toHaveBeenCalledWith(
        expect.objectContaining({
          added_at: new Date('2024-06-01T12:00:00.000Z'),
        }),
      );
    });

    it('persists genres and derived moods from Trakt full payload', () => {
      const api = new Api();
      const models = {
        Watchable: { create: jest.fn().mockReturnValue(Promise.resolve({})) },
        WatchableUrl: { },
      };
      api.createWatchable(models, 5, {
        type: 'movie',
        movie: {
          ids: { trakt: '1111' },
          title: 'A Movie',
          genres: ['Comedy', 'Romance'],
        },
      }, genreMap);
      expect(models.Watchable.create).toHaveBeenCalledWith(
        expect.objectContaining({
          genres: ['comedy', 'romance'],
          moods: expect.arrayContaining(['light', 'date_night', 'comfort']),
        }),
      );
    });
  });

  describe('handleError', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('sends err.status and does not report 4xx to Sentry', () => {
      jest.spyOn(Sentry, 'captureException').mockImplementation(() => {});
      const api = new Api();
      const res = { status: jest.fn(() => res), send: jest.fn(() => res) };
      const err = new Error('Unsupported streaming URL: https://example.com/video');
      err.status = 400;
      api.handleError(res, err);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send).toHaveBeenCalled();
      expect(Sentry.captureException).not.toHaveBeenCalled();
    });

    it('sends 500 and reports to Sentry when status is missing', () => {
      jest.spyOn(Sentry, 'captureException').mockImplementation(() => {});
      const api = new Api();
      const res = { status: jest.fn(() => res), send: jest.fn(() => res) };
      const err = new Error('boom');
      api.handleError(res, err);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(Sentry.captureException).toHaveBeenCalledWith(err);
    });

    describe('production gating (phase 4)', () => {
      const savedEnv = process.env.NODE_ENV;

      afterEach(() => {
        process.env.NODE_ENV = savedEnv;
      });

      it('hides 5xx details and stacks in production', () => {
        process.env.NODE_ENV = 'production';
        jest.spyOn(Sentry, 'captureException').mockImplementation(() => {});
        const api = new Api();
        const res = { status: jest.fn(() => res), json: jest.fn(() => res), send: jest.fn(() => res) };
        const err = new Error('sqlite path leak /var/data/tenants/3/watchlist.sqlite');
        api.handleError(res, err);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ message: 'Internal server error' });
        expect(res.json.mock.calls[0][0].message).not.toContain('sqlite');
        expect(res.send).not.toHaveBeenCalled();
      });

      it('keeps the intended message for client errors in production', () => {
        process.env.NODE_ENV = 'production';
        const api = new Api();
        const res = { status: jest.fn(() => res), json: jest.fn(() => res), send: jest.fn(() => res) };
        const err = new Error('type must be show or movie');
        err.status = 400;
        api.handleError(res, err);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ message: 'type must be show or movie' });
      });
    });
  });
});
