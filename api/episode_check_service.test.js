const { Sequelize } = require('sequelize');
const { buildTenantModels } = require('../models/tenant');
const {
  configureEpisodeCheckService,
  checkWatchableEpisodes,
  checkListEpisodes,
} = require('./episode_check_service');

jest.setTimeout(30000);

describe('episode_check_service', () => {
  let sequelize;
  let models;
  const getSeasons = jest.fn();

  beforeAll(async () => {
    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    models = buildTenantModels(sequelize);
    await sequelize.sync();
    configureEpisodeCheckService({ traktClient: { getSeasons } });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(async () => {
    getSeasons.mockReset();
    await models.Notification.destroy({ where: {} });
    await models.Episode.destroy({ where: {} });
    await models.Watchable.destroy({ where: {} });
    await models.List.destroy({ where: {} });
  });

  async function seedList(id) {
    await models.List.findOrCreate({ where: { id }, defaults: { name: 'Test List' } });
  }

  async function seedWatchable({
    listId = 1,
    mediaType = 'show',
    traktId = '123',
    title = 'Test Show',
    episodes = [],
  } = {}) {
    if (listId != null) {
      await seedList(listId);
    }
    const watchable = await models.Watchable.create({
      title,
      list_id: listId,
      trakt_id: traktId,
      media_type: mediaType,
    });
    await Promise.all(episodes.map(({ season, episode }) => models.Episode.create({
      watchable_id: watchable.id,
      season,
      episode,
      title: `S${season}E${episode}`,
      watched: false,
    })));
    return watchable;
  }

  function remoteSeason(seasonNumber, episodeNumbers) {
    return {
      number: seasonNumber,
      episodes: episodeNumbers.map((episodeNumber) => ({
        season: seasonNumber,
        number: episodeNumber,
        title: `S${seasonNumber}E${episodeNumber}`,
        ids: { trakt: seasonNumber * 100 + episodeNumber },
      })),
    };
  }

  it('notifies New season. when the remote max season grew', async () => {
    const watchable = await seedWatchable({
      episodes: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }],
    });
    getSeasons.mockResolvedValue([
      remoteSeason(1, [1, 2]),
      remoteSeason(2, [1]),
    ]);

    const result = await checkWatchableEpisodes(models, watchable);

    expect(result.created).toBe(1);
    expect(result.notifications).toEqual(['New season.']);
    const created = await models.Episode.findOne({
      where: { watchable_id: watchable.id, season: 2, episode: 1 },
    });
    expect(created).not.toBeNull();
    const notification = await models.Notification.findOne({
      where: { watchable_id: watchable.id },
    });
    expect(notification.list_id).toBe(1);
    expect(notification.watchable_id).toBe(watchable.id);
    expect(notification.message).toBe('New season.');
  });

  it('notifies New episodes. when the latest season grew', async () => {
    const watchable = await seedWatchable({
      episodes: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }],
    });
    getSeasons.mockResolvedValue([remoteSeason(1, [1, 2, 3])]);

    const result = await checkWatchableEpisodes(models, watchable);

    expect(result.created).toBe(1);
    expect(result.notifications).toEqual(['New episodes.']);
    const created = await models.Episode.findOne({
      where: { watchable_id: watchable.id, season: 1, episode: 3 },
    });
    expect(created).not.toBeNull();
    const notification = await models.Notification.findOne({
      where: { watchable_id: watchable.id },
    });
    expect(notification.message).toBe('New episodes.');
  });

  it('inserts episodes without notifying when local has none', async () => {
    const watchable = await seedWatchable();
    getSeasons.mockResolvedValue([remoteSeason(1, [1, 2])]);

    const result = await checkWatchableEpisodes(models, watchable);

    expect(result.created).toBe(2);
    expect(result.notifications).toEqual([]);
    expect(await models.Episode.count({ where: { watchable_id: watchable.id } })).toBe(2);
    expect(await models.Notification.count()).toBe(0);
  });

  it('does not throw when remote has no episodes', async () => {
    const watchable = await seedWatchable();
    getSeasons.mockResolvedValue([]);

    await expect(checkWatchableEpisodes(models, watchable)).resolves.toEqual({
      created: 0,
      notifications: [],
    });
    expect(await models.Notification.count()).toBe(0);
  });

  it('skips notifications for list-less watchables', async () => {
    const watchable = await seedWatchable({
      listId: null,
      episodes: [{ season: 1, episode: 1 }],
    });
    getSeasons.mockResolvedValue([
      remoteSeason(1, [1]),
      remoteSeason(2, [1]),
    ]);

    const result = await checkWatchableEpisodes(models, watchable);

    expect(result.created).toBe(1);
    expect(await models.Notification.count()).toBe(0);
  });

  it('double-run idempotency (LOAD-BEARING)', async () => {
    const watchable = await seedWatchable({
      episodes: [{ season: 1, episode: 1 }, { season: 1, episode: 2 }],
    });
    getSeasons.mockResolvedValue([
      remoteSeason(1, [1, 2]),
      remoteSeason(2, [1]),
    ]);

    const first = await checkListEpisodes(models, 1);
    expect(first).toEqual({ checked: 1, newNotifications: 1, failures: 0 });

    const second = await checkListEpisodes(models, 1);
    expect(second).toEqual({ checked: 1, newNotifications: 0, failures: 0 });

    expect(await models.Notification.count()).toBe(1);
    expect(await models.Episode.count({ where: { watchable_id: watchable.id } })).toBe(3);

    const [, createdDirectly] = await models.Episode.findOrCreate({
      where: { watchable_id: watchable.id, season: 2, episode: 1 },
      defaults: { title: 'S2E1' },
    });
    expect(createdDirectly).toBe(false);
    expect(await models.Episode.count({ where: { watchable_id: watchable.id } })).toBe(3);
  });

  it('checkListEpisodes only checks shows and reports counts', async () => {
    const show = await seedWatchable({ traktId: '123', title: 'Test Show' });
    await seedWatchable({ traktId: '456', mediaType: 'movie', title: 'Test Movie' });
    getSeasons.mockResolvedValue([remoteSeason(1, [1])]);

    const result = await checkListEpisodes(models, 1);

    expect(result).toEqual({ checked: 1, newNotifications: 0, failures: 0 });
    expect(getSeasons).toHaveBeenCalledTimes(1);
    expect(getSeasons).toHaveBeenCalledWith(show.trakt_id);
  });
});
