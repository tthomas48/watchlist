const TraktClient = require('./traktclient');

describe('TraktClient', () => {
  describe('searchText', () => {
    it('builds the search.text call with normalized params', async () => {
      const text = jest.fn().mockResolvedValue([]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { search: { text } };

      await client.searchText('batman', 'movie,show', {
        fields: ' title,overview ',
        limit: '5',
        page: '2',
        pagination: true,
      });

      expect(text).toHaveBeenCalledWith({
        query: 'batman',
        type: 'movie,show',
        extended: 'full',
        fields: 'title,overview',
        limit: 5,
        page: 2,
        pagination: true,
      });
    });

    it('omits optional params when not provided', async () => {
      const text = jest.fn().mockResolvedValue([]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { search: { text } };

      await client.searchText('batman');

      expect(text).toHaveBeenCalledWith({
        query: 'batman',
        type: 'movie,show',
        extended: 'full',
      });
    });
  });

  describe('searchByTraktId', () => {
    it('resolves via search.id with extended full', async () => {
      const id = jest.fn().mockResolvedValue([]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { search: { id } };

      await client.searchByTraktId('show', 42);

      expect(id).toHaveBeenCalledWith({
        id_type: 'trakt',
        id: 42,
        type: 'show',
        extended: 'full',
      });
    });

    it('rejects invalid ids and types', async () => {
      const client = new TraktClient('id', 'secret');
      client.traktClient = { search: { id: jest.fn() } };

      await expect(client.searchByTraktId('movie', 'abc')).rejects.toThrow('invalid trakt id');
      await expect(client.searchByTraktId('book', 42)).rejects.toThrow('type must be movie or show');
      expect(client.traktClient.search.id).not.toHaveBeenCalled();
    });
  });

  describe('getSeasons', () => {
    it('calls seasons.summary with extended episodes', async () => {
      const summary = jest.fn().mockResolvedValue([]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { seasons: { summary } };

      await client.getSeasons(77);

      expect(summary).toHaveBeenCalledWith({ id: 77, extended: 'episodes' });
    });
  });

  describe('getImages', () => {
    it('delegates to the images plugin', async () => {
      const get = jest.fn().mockResolvedValue({ poster: 'https://img/x.jpg' });
      const client = new TraktClient('id', 'secret');
      client.traktClient = { images: { get } };

      await client.getImages({ trakt: 1, type: 'movie' });

      expect(get).toHaveBeenCalledWith({ trakt: 1, type: 'movie' });
    });
  });

  describe('getVideos', () => {
    it('calls movies videos endpoint', async () => {
      const call = jest.fn().mockResolvedValue([{ type: 'trailer', url: 'https://youtu.be/x' }]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { _call: call };

      const videos = await client.getVideos('movie', 123);
      expect(videos).toHaveLength(1);
      expect(call).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', url: '/movies/:id/videos' }),
        { id: 123 },
      );
    });

    it('calls shows videos endpoint', async () => {
      const call = jest.fn().mockResolvedValue([]);
      const client = new TraktClient('id', 'secret');
      client.traktClient = { _call: call };

      await client.getVideos('show', 'slug');
      expect(call).toHaveBeenCalledWith(
        expect.objectContaining({ url: '/shows/:id/videos' }),
        { id: 'slug' },
      );
    });

    it('rejects non-movie/show types and empty ids', async () => {
      const client = new TraktClient('id', 'secret');
      client.traktClient = { _call: jest.fn() };

      await expect(client.getVideos('book', 1)).rejects.toThrow('type must be movie or show');
      await expect(client.getVideos('movie', '  ')).rejects.toThrow('invalid id');
      // eslint-disable-next-line no-underscore-dangle
      expect(client.traktClient._call).not.toHaveBeenCalled();
    });
  });

  describe('constructor', () => {
    it('forwards the redirect URI to the raw lib', () => {
      const client = new TraktClient('id', 'secret', 'http://localhost:17742/callback');
      // eslint-disable-next-line no-underscore-dangle
      expect(client.traktClient._settings.redirect_uri).toBe('http://localhost:17742/callback');
    });

    it('keeps the lib default redirect when none is given', () => {
      const client = new TraktClient('id', 'secret');
      // eslint-disable-next-line no-underscore-dangle
      expect(client.traktClient._settings.redirect_uri).toBe('urn:ietf:wg:oauth:2.0:oob');
    });
  });
});
