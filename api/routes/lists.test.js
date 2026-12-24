// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
jest.mock('../poster_helper', () => ({
  ...jest.requireActual('../poster_helper'),
  posterUrlForCandidate: jest.fn().mockResolvedValue(null),
}));

jest.mock('../poster_serve', () => ({
  ...jest.requireActual('../poster_serve'),
  downloadPosterToLocal: jest.fn().mockResolvedValue(null),
}));

const path = require('path');
const mountListRoutes = require('./lists');
const Api = require('../api');
const { setupMetaDb, repoRoot } = require('../../tests/db_fixtures');
const {
  configureTenantManager,
} = require('../tenants/manager');
const posterHelper = require('../poster_helper');
const posterServe = require('../poster_serve');

// One real domain migration chain per file; allow generous time under load.
jest.setTimeout(60000);

const TRAKT_MOVIE = {
  type: 'movie',
  movie: {
    ids: { trakt: 42, imdb: 'tt1', tmdb: 7 },
    title: 'Test Movie',
    overview: 'An overview',
    year: 2020,
    genres: ['comedy'],
    trailer: null,
  },
};

let fixture;
let tenants;
let tenant;
let models;
let routes;
let account;
let traktClient;

function makeReq(overrides = {}) {
  return {
    headers: {},
    body: {},
    query: {},
    params: {},
    session: { regenerate(cb) { cb(); }, destroy(cb) { cb(); } },
    ...overrides,
  };
}

function makeRes() {
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const res = {
    statusCode: 200,
    finished,
    status(code) { res.statusCode = code; return res; },
    json(body) { res.body = body; finish(); return res; },
    send(body) { res.body = body; finish(); return res; },
  };
  return res;
}

function makeRouter() {
  const routesByMethod = {
    get: {}, post: {}, patch: {}, delete: {},
  };
  const router = {};
  ['get', 'post', 'patch', 'delete'].forEach((verb) => {
    router[verb] = jest.fn((routePath, ...handlers) => {
      routesByMethod[verb][routePath] = handlers;
    });
  });
  return { router, routesByMethod };
}

/** Run the express middleware chain until it sends a response or exhausts. */
async function callRoute(chain, req, res) {
  let index = 0;
  const pipeline = new Promise((resolve, reject) => {
    let next;
    const run = () => {
      const handler = chain[index];
      try {
        Promise.resolve(handler(req, res, next)).catch(reject);
      } catch (err) {
        reject(err);
      }
    };
    next = (err) => {
      if (err) {
        reject(err);
        return;
      }
      index += 1;
      if (index >= chain.length) {
        resolve();
        return;
      }
      run();
    };
    run();
  });
  await Promise.race([pipeline, res.finished]);
}

async function call(verb, routePath, {
  params = {}, body = {}, query = {},
} = {}) {
  const chain = routes[verb][routePath];
  expect(chain).toBeDefined();
  const res = makeRes();
  await callRoute(chain, makeReq({ params, body, query }), res);
  return res;
}

beforeAll(async () => {
  fixture = await setupMetaDb();
  account = await fixture.meta.models.Account.create({
    email: 'lists-owner@example.com',
    role: 'admin',
  });
  tenants = configureTenantManager({
    dataDir: fixture.dataDir,
    migrationsDir: path.join(repoRoot, 'migrations'),
  });
  tenant = await tenants.forAccount(account.id);
  ({ models } = tenant);

  traktClient = {
    searchByTraktId: jest.fn().mockResolvedValue([TRAKT_MOVIE]),
    getSeasons: jest.fn().mockResolvedValue([]),
  };
  const authProvider = {
    requireLogin: jest.fn((req, res, next) => {
      req.account = account;
      req.tenant = tenant;
      req.models = models;
      // Transitional alias the delete route's transaction uses (set by
      // the real requireLogin).
      req.sequelize = tenant.sequelize;
      next();
    }),
  };
  const api = new Api();
  const captured = makeRouter();
  routes = captured.routesByMethod;
  mountListRoutes(captured.router, {
    authProvider,
    traktClient,
    createWatchable: (domainModels, listId, item, genreMap) => (
      api.createWatchable(domainModels, listId, item, genreMap)
    ),
  });
});

afterAll(async () => {
  await tenants.closeAll();
  await fixture.cleanup();
});

beforeEach(async () => {
  await models.VoteCast.destroy({ where: {} });
  await models.VoteParticipant.destroy({ where: {} });
  await models.VoteSession.destroy({ where: {} });
  await models.Episode.destroy({ where: {} });
  await models.WatchablePerson.destroy({ where: {} });
  await models.Watchable.destroy({ where: {} });
  await models.Notification.destroy({ where: {} });
  await models.List.destroy({ where: {} });
  await models.Person.destroy({ where: {} });
  await fixture.meta.models.VoteCodeIndex.destroy({ where: {} });

  traktClient.searchByTraktId.mockReset().mockResolvedValue([TRAKT_MOVIE]);
  traktClient.getSeasons.mockReset().mockResolvedValue([]);
  posterHelper.posterUrlForCandidate.mockReset().mockResolvedValue(null);
  posterServe.downloadPosterToLocal.mockReset().mockResolvedValue(null);
});

describe('list CRUD', () => {
  it('creates lists with incrementing positions and lists them in order', async () => {
    let res = await call('get', '/lists');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([]);

    res = await call('post', '/lists', { body: { name: '  Second  ', description: '  desc  ' } });
    expect(res.statusCode).toBe(201);
    expect(res.body.name).toBe('Second');
    expect(res.body.description).toBe('desc');
    expect(res.body.position).toBe(1);

    res = await call('post', '/lists', { body: { name: 'First' } });
    expect(res.statusCode).toBe(201);
    expect(res.body.position).toBe(2);
    await call('post', '/lists', { body: { name: 'Alpha' } });

    res = await call('post', '/lists', { body: { name: '   ' } });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'name is required' });
    expect(await models.List.count()).toBe(3);

    res = await call('get', '/lists');
    expect(res.body.map((row) => row.name)).toEqual(['Second', 'First', 'Alpha']);
    expect(res.body.map((row) => row.position)).toEqual([1, 2, 3]);
  });

  it('updates name, description and position and rejects bad patches', async () => {
    const first = await models.List.create({ name: 'One', position: 1 });
    const second = await models.List.create({ name: 'Two', position: 2 });

    let res = await call('patch', '/lists/:id', {
      params: { id: String(first.id) },
      body: { name: ' Renamed ', description: ' new ', position: '3' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.name).toBe('Renamed');
    expect(res.body.description).toBe('new');
    expect(res.body.position).toBe(3);

    res = await call('get', '/lists');
    expect(res.body.map((row) => row.id)).toEqual([second.id, first.id]);

    res = await call('patch', '/lists/:id', {
      params: { id: String(first.id) }, body: { name: '  ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: 'name cannot be empty' });
    expect((await models.List.findByPk(first.id)).name).toBe('Renamed');

    res = await call('patch', '/lists/:id', {
      params: { id: '999999' }, body: { name: 'Nope' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ message: 'list not found' });
  });

  it('requires confirm=true before deleting', async () => {
    const list = await models.List.create({ name: 'Keep me' });
    let res = await call('delete', '/lists/:id', { params: { id: String(list.id) } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/confirm=true/);
    expect(await models.List.findByPk(list.id)).not.toBeNull();

    res = await call('delete', '/lists/:id', {
      params: { id: '999999' }, query: { confirm: 'true' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('cascades contents, cancels vote sessions and clears their code index', async () => {
    const list = await models.List.create({ name: 'Doomed' });
    const watchable = await models.Watchable.create({
      title: 'Doomed Movie', list_id: list.id, web_url: 'https://example.com/d',
    });
    await models.Episode.create({
      watchable_id: watchable.id, season: 1, episode: 1, title: 'S1E1',
    });
    const person = await models.Person.create({ name: 'Jane Doe' });
    await models.WatchablePerson.create({
      watchableId: watchable.id, personId: person.id,
    });
    await models.Notification.create({
      list_id: list.id, watchable_id: watchable.id, message: 'new episodes',
    });
    const expiresAt = new Date(Date.now() + 60_000);
    const session = await models.VoteSession.create({
      code: 'CANCEL01',
      list_id: list.id,
      status: 'active',
      phase: 'voting',
      service_type: 'adb-googletv',
      expires_at: expiresAt,
    });
    await fixture.meta.models.VoteCodeIndex.create({
      code: session.code,
      account_id: account.id,
      vote_session_id: session.id,
      expires_at: expiresAt,
    });

    const res = await call('delete', '/lists/:id', {
      params: { id: String(list.id) }, query: { confirm: 'true' },
    });
    expect(res.statusCode).toBe(204);

    expect(await models.List.count()).toBe(0);
    expect(await models.Watchable.count()).toBe(0);
    expect(await models.Episode.count()).toBe(0);
    expect(await models.WatchablePerson.count()).toBe(0);
    expect(await models.Notification.count()).toBe(0);
    expect(await models.Person.count()).toBe(1);
    const cancelled = await models.VoteSession.findByPk(session.id);
    expect(cancelled.status).toBe('cancelled');
    expect(await fixture.meta.models.VoteCodeIndex.count({
      where: { code: session.code },
    })).toBe(0);
  });
});

describe('GET /lists/:id/items', () => {
  it('404s for an unknown list', async () => {
    const res = await call('get', '/lists/:id/items', { params: { id: '999999' } });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ message: 'list not found' });
  });

  it('defaults to playable rows and widens with video_store=true', async () => {
    const list = await models.List.create({ name: 'Shelf' });
    const playable = await models.Watchable.create({
      title: 'Playable',
      list_id: list.id,
      web_url: 'https://example.com/p',
      media_type: 'movie',
      genres: ['comedy'],
    });
    const unplayable = await models.Watchable.create({
      title: 'Not playable', list_id: list.id, web_url: null, media_type: 'movie',
    });
    await models.Watchable.create({
      title: 'Hidden',
      list_id: list.id,
      web_url: 'https://example.com/h',
      hidden: true,
      media_type: 'movie',
    });

    let res = await call('get', '/lists/:id/items', { params: { id: String(list.id) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.map((row) => row.id)).toEqual([playable.id]);
    expect(res.body[0].title).toBe('Playable');
    expect(res.body[0].recommenders).toEqual([]);

    res = await call('get', '/lists/:id/items', {
      params: { id: String(list.id) }, query: { video_store: 'true' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.map((row) => row.id).sort()).toEqual(
      [playable.id, unplayable.id].sort((a, b) => a - b),
    );

    res = await call('get', '/lists/:id/items', {
      params: { id: String(list.id) },
      query: { video_store: 'true', genre: 'comedy' },
    });
    expect(res.body.map((row) => row.id)).toEqual([playable.id]);
  });
});

describe('POST /lists/:id/items', () => {
  it('hydrates a Trakt item locally and applies recommenders', async () => {
    const list = await models.List.create({ name: 'Movies' });
    const person = await models.Person.create({ name: 'Jane Doe' });

    const res = await call('post', '/lists/:id/items', {
      params: { id: String(list.id) },
      body: { type: 'movie', traktId: 42, personIds: [person.id] },
    });
    expect(res.statusCode).toBe(201);
    expect(traktClient.searchByTraktId).toHaveBeenCalledWith('movie', 42);
    expect(res.body.title).toBe('Test Movie');
    expect(res.body.recommenders.map((row) => row.id)).toEqual([person.id]);

    const stored = await models.Watchable.findByPk(res.body.id);
    expect(stored.list_id).toBe(list.id);
    expect(stored.title).toBe('Test Movie');
    expect(stored.trakt_id).toBe('42');
    expect(stored.overview).toBe('An overview');
    expect(stored.year).toBe(2020);
    expect(stored.genres).toEqual(['comedy']);
    expect(stored.imdb_id).toBe('tt1');
    expect(stored.media_type).toBe('movie');
    expect(await models.WatchablePerson.count({
      where: { watchableId: stored.id, personId: person.id },
    })).toBe(1);

    const duplicate = await call('post', '/lists/:id/items', {
      params: { id: String(list.id) }, body: { type: 'movie', traktId: '42' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.body.message).toBe('Test Movie is already on Movies');
    expect(duplicate.body.watchable.id).toBe(stored.id);
    expect(traktClient.searchByTraktId).toHaveBeenCalledTimes(1);
  });

  it('prefetches the poster into the account cache when the URL resolves', async () => {
    const list = await models.List.create({ name: 'Movies' });
    const posterUrl = 'https://media.trakt.tv/movies/385396/medium/poster.webp';
    posterHelper.posterUrlForCandidate.mockResolvedValueOnce(posterUrl);

    const res = await call('post', '/lists/:id/items', {
      params: { id: String(list.id) }, body: { type: 'movie', traktId: 42 },
    });
    expect(res.statusCode).toBe(201);
    expect(posterHelper.posterUrlForCandidate).toHaveBeenCalledWith(
      traktClient,
      expect.objectContaining({ type: 'movie' }),
    );
    expect(posterServe.downloadPosterToLocal).toHaveBeenCalledTimes(1);
    const [watchableArg, urlArg, accountIdArg] = posterServe
      .downloadPosterToLocal.mock.calls[0];
    expect(watchableArg.id).toBe(res.body.id);
    expect(watchableArg.media_type).toBe('movie');
    expect(urlArg).toBe(posterUrl);
    expect(accountIdArg).toBe(account.id);
  });

  it('still creates the watchable when the poster download fails', async () => {
    const list = await models.List.create({ name: 'Movies' });
    const posterUrl = 'https://media.trakt.tv/movies/385396/medium/poster.webp';
    posterHelper.posterUrlForCandidate.mockResolvedValueOnce(posterUrl);
    posterServe.downloadPosterToLocal.mockRejectedValueOnce(
      new Error('request failed with status code 404'),
    );

    const res = await call('post', '/lists/:id/items', {
      params: { id: String(list.id) }, body: { type: 'movie', traktId: 42 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.title).toBe('Test Movie');
    expect(posterServe.downloadPosterToLocal).toHaveBeenCalledTimes(1);
    expect(await models.Watchable.count({ where: { list_id: list.id } })).toBe(1);
  });

  it('rejects invalid bodies, Trakt misses and unknown lists', async () => {
    const list = await models.List.create({ name: 'Movies' });
    const cases = [
      { body: {}, message: 'body requires type and traktId' },
      { body: { type: 'movie' }, message: 'body requires type and traktId' },
      { body: { type: 'book', traktId: 42 }, message: 'type must be show or movie' },
      { body: { type: 'movie', traktId: 'abc' }, message: 'traktId must be a positive number' },
    ];
    await Promise.all(cases.map(async ({ body, message }) => {
      const res = await call('post', '/lists/:id/items', {
        params: { id: String(list.id) }, body,
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ message });
    }));

    traktClient.searchByTraktId.mockResolvedValueOnce([]);
    let res = await call('post', '/lists/:id/items', {
      params: { id: String(list.id) }, body: { type: 'movie', traktId: 777 },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ message: 'not found on Trakt' });
    expect(await models.Watchable.count()).toBe(0);

    res = await call('post', '/lists/:id/items', {
      params: { id: '999999' }, body: { type: 'movie', traktId: 42 },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /lists/:id/check-episodes', () => {
  it('404s for an unknown list', async () => {
    const res = await call('post', '/lists/:id/check-episodes', {
      params: { id: '999999' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ message: 'list not found' });
  });

  it('checks shows with the configured client and notifies on new episodes', async () => {
    const list = await models.List.create({ name: 'Shows' });
    const show = await models.Watchable.create({
      title: 'Show', list_id: list.id, trakt_id: '77', media_type: 'show',
    });
    await models.Episode.create({
      watchable_id: show.id, season: 1, episode: 1, title: 'S1E1',
    });
    traktClient.getSeasons.mockResolvedValue([{
      season: 1,
      episodes: [
        {
          season: 1, number: 1, ids: { trakt: 11 }, title: 'S1E1',
        },
        {
          season: 1, number: 2, ids: { trakt: 12 }, title: 'S1E2',
        },
      ],
    }]);

    const res = await call('post', '/lists/:id/check-episodes', {
      params: { id: String(list.id) },
    });
    expect(res.statusCode).toBe(200);
    expect(traktClient.getSeasons).toHaveBeenCalledWith('77');
    expect(res.body).toMatchObject({ checked: 1, newNotifications: 1, failures: 0 });
    expect(await models.Episode.count({ where: { watchable_id: show.id } })).toBe(2);
    const notification = await models.Notification.findOne();
    expect(notification.message).toBe('new episodes');
    expect(notification.list_id).toBe(list.id);
  });
});

describe('mountListRoutes', () => {
  it('registers every list route behind the auth guard', () => {
    expect(routes.get['/lists']).toHaveLength(2);
    expect(routes.post['/lists']).toHaveLength(2);
    expect(routes.patch['/lists/:id']).toHaveLength(2);
    expect(routes.delete['/lists/:id']).toHaveLength(2);
    expect(routes.get['/lists/:id/items']).toHaveLength(2);
    expect(routes.post['/lists/:id/items']).toHaveLength(2);
    // check-episodes carries the phase-4 Trakt-read sub-budget too.
    expect(routes.post['/lists/:id/check-episodes']).toHaveLength(3);
  });
});
