const {
  spacesEnabled,
  spaceRef,
  syncSettings,
  syncStreamingPrefs,
  ensureSettingsProjection,
  ensureStreamingPrefsProjection,
  SPACE_TYPE,
} = require('./space_sync');

describe('space_sync', () => {
  const prev = process.env.ATPROTO_SPACES_ENABLED;
  afterEach(() => {
    if (prev === undefined) delete process.env.ATPROTO_SPACES_ENABLED;
    else process.env.ATPROTO_SPACES_ENABLED = prev;
  });

  test('disabled by default', () => {
    delete process.env.ATPROTO_SPACES_ENABLED;
    expect(spacesEnabled()).toBe(false);
  });

  test('enabled via env flag', () => {
    process.env.ATPROTO_SPACES_ENABLED = 'true';
    expect(spacesEnabled()).toBe(true);
  });

  test('spaceRef format', () => {
    expect(spaceRef('did:plc:abc')).toBe(`at:space/did:plc:abc/${SPACE_TYPE}/self`);
  });

  test('syncSettings is no-op when disabled', async () => {
    delete process.env.ATPROTO_SPACES_ENABLED;
    await expect(syncSettings({ row: { googletv_host: 'h' } })).resolves.toEqual({ skipped: true, reason: 'spaces-disabled' });
  });

  test('syncStreamingPrefs is no-op when disabled', async () => {
    delete process.env.ATPROTO_SPACES_ENABLED;
    await expect(syncStreamingPrefs({ row: { country: 'us' } })).resolves.toEqual({ skipped: true, reason: 'spaces-disabled' });
  });

  test('ensureSettingsProjection is no-op when disabled', async () => {
    delete process.env.ATPROTO_SPACES_ENABLED;
    await expect(ensureSettingsProjection({ accountId: 1, models: {} })).resolves.toEqual({ skipped: true, reason: 'spaces-disabled' });
  });

  test('ensureStreamingPrefsProjection is no-op when disabled', async () => {
    delete process.env.ATPROTO_SPACES_ENABLED;
    await expect(ensureStreamingPrefsProjection({ accountId: 1, models: {} })).resolves.toEqual({ skipped: true, reason: 'spaces-disabled' });
  });
});
