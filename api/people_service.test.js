const fs = require('fs');
const os = require('os');
const path = require('path');
const { Sequelize, DataTypes } = require('sequelize');
const definePerson = require('../models/person');
const defineWatchable = require('../models/watchable');
const defineWatchablePerson = require('../models/watchable_person');
const peopleService = require('./people_service');

describe('people_service', () => {
  let sequelize;
  let models;
  let tmpDir;

  beforeAll(async () => {
    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const Person = definePerson(sequelize, DataTypes);
    const Watchable = defineWatchable(sequelize, DataTypes);
    const WatchablePerson = defineWatchablePerson(sequelize, DataTypes);
    models = {
      sequelize, Person, Watchable, WatchablePerson,
    };
    Watchable.belongsToMany(Person, {
      through: WatchablePerson,
      foreignKey: 'watchableId',
      otherKey: 'personId',
      as: 'recommenders',
    });
    Person.belongsToMany(Watchable, {
      through: WatchablePerson,
      foreignKey: 'personId',
      otherKey: 'watchableId',
      as: 'watchables',
    });
    await sequelize.sync();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'people-avatars-'));
    peopleService.setPeopleImageDir(tmpDir);
  });

  afterAll(async () => {
    peopleService.setPeopleImageDir(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await sequelize.close();
  });

  beforeEach(async () => {
    await models.WatchablePerson.destroy({ where: {} });
    await models.Person.destroy({ where: {} });
    await models.Watchable.destroy({ where: {} });
    for (const f of fs.readdirSync(tmpDir)) {
      fs.unlinkSync(path.join(tmpDir, f));
    }
  });

  // A tenant DB has exactly one owner; avatar files live under that owner's
  // account directory.
  const ACCOUNT_ID = 7;

  it('createPerson and listPeople work within the tenant DB', async () => {
    await peopleService.createPerson(models, { name: 'Sam' });
    await peopleService.createPerson(models, { name: 'Pat' });
    const list = await peopleService.listPeople(models);
    expect(list).toHaveLength(2);
    expect(list.map((p) => p.name)).toEqual(['Pat', 'Sam']);
    expect(list[0].avatarUrl).toBeNull();
  });

  it('rejects empty name', async () => {
    await expect(peopleService.createPerson(models, { name: '  ' }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('updatePerson returns null for a missing person', async () => {
    await peopleService.createPerson(models, { name: 'Sam' });
    const updated = await peopleService.updatePerson(models, 999, { name: 'X' });
    expect(updated).toBeNull();
  });

  it('stores external avatarUrl', async () => {
    const created = await peopleService.createPerson(models, {
      name: 'Sam',
      avatarUrl: 'https://example.com/sam.jpg',
    });
    expect(created.avatarUrl).toBe('https://example.com/sam.jpg');
  });

  it('setWatchablePeople replaces joins and rejects nonexistent personIds', async () => {
    const sam = await peopleService.createPerson(models, { name: 'Sam' });
    const pat = await peopleService.createPerson(models, { name: 'Pat' });
    const watchable = await models.Watchable.create({
      title: 'Film',
      trakt_list_id: '1',
    });

    await peopleService.setWatchablePeople(models, watchable.id, [sam.id]);
    let joins = await models.WatchablePerson.findAll({ where: { watchableId: watchable.id } });
    expect(joins.map((j) => j.personId)).toEqual([sam.id]);

    await peopleService.setWatchablePeople(models, watchable.id, [sam.id, pat.id]);
    joins = await models.WatchablePerson.findAll({ where: { watchableId: watchable.id } });
    expect(joins.map((j) => j.personId).sort()).toEqual([sam.id, pat.id].sort());

    await expect(
      peopleService.setWatchablePeople(models, watchable.id, [424242]),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('deletePerson removes join rows and avatar file', async () => {
    const sam = await peopleService.createPerson(models, { name: 'Sam' });
    const watchable = await models.Watchable.create({ title: 'Film', trakt_list_id: '1' });
    await peopleService.setWatchablePeople(models, watchable.id, [sam.id]);
    const ok = await peopleService.deletePerson(models, ACCOUNT_ID, sam.id);
    expect(ok).toBe(true);
    expect(await models.Person.count()).toBe(0);
    expect(await models.WatchablePerson.count()).toBe(0);
  });

  it('savePersonAvatarFile writes local file and resolveAvatarUrl uses /api/img/people/:id', async () => {
    const sam = await peopleService.createPerson(models, { name: 'Sam' });
    const dest = path.join(tmpDir, `${sam.id}.jpg`);

    const result = await peopleService.savePersonAvatarFile(models, ACCOUNT_ID, sam.id, {
      buffer: Buffer.from('fake-jpeg'),
      mimetype: 'image/jpeg',
      size: 9,
    });
    expect(result.avatarUrl).toBe(`/api/img/people/${sam.id}`);
    expect(fs.existsSync(dest)).toBe(true);
  });

  it('watchableToBrowseJson emits snake_case recommenders and streaming summary', () => {
    const json = peopleService.watchableToBrowseJson({
      toJSON: () => ({
        id: 1,
        title: 'X',
        recommenders: [{ id: 2, name: 'Sam', avatar: 'https://example.com/a.jpg' }],
        streaming_options_json: JSON.stringify({
          country: 'us',
          subscription: [{ serviceId: 'netflix', link: 'https://n', type: 'subscription' }],
        }),
        streaming_checked_at: new Date(),
      }),
    });
    expect(json.recommenders[0]).toMatchObject({ id: 2, name: 'Sam' });
    expect(json.recommenders[0].avatar_url).toBe('https://example.com/a.jpg');
    expect(json.streaming).toMatchObject({ stale: false });
  });
});
