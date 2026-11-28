// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
const { getCapabilities, isStreamingEnabled } = require('./capabilities');
const { persistAppToken } = require('./trakt_app_client');
const { setupMetaDb } = require('../tests/db_fixtures');

jest.setTimeout(30000);

describe('capabilities', () => {
  let fixture;
  let savedRapidKey;

  beforeAll(async () => {
    savedRapidKey = process.env.RAPIDAPI_KEY;
    fixture = await setupMetaDb();
  });

  afterAll(async () => {
    process.env.RAPIDAPI_KEY = savedRapidKey;
    await fixture.cleanup();
  });

  beforeEach(async () => {
    delete process.env.RAPIDAPI_KEY;
    await fixture.meta.models.AppConfig.destroy({ where: {} });
  });

  it('reports streaming only when RAPIDAPI_KEY is set', () => {
    expect(isStreamingEnabled()).toBe(false);
    process.env.RAPIDAPI_KEY = 'some-key';
    expect(isStreamingEnabled()).toBe(true);
  });

  it('reports traktAppConfigured from the AppConfig token rows', async () => {
    await expect(getCapabilities()).resolves.toEqual({
      streamingEnabled: false,
      traktAppConfigured: false,
    });

    await persistAppToken({
      access_token: 'app-access',
      refresh_token: 'app-refresh',
      expires: 4102444800000,
    });

    await expect(getCapabilities()).resolves.toEqual({
      streamingEnabled: false,
      traktAppConfigured: true,
    });
  });
});
