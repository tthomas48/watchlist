const {
  toRecord, fromRecord, COLLECTION, rkeyForLocalListId,
} = require('./listPrefsMapper');

describe('listPrefsMapper', () => {
  test('exports collection and rkey helper', () => {
    expect(COLLECTION).toBe('app.creditsroll.listPrefs');
    expect(rkeyForLocalListId(12)).toBe('list-12');
  });

  test('maps list prefs to record', () => {
    const record = toRecord({
      localListId: 7,
      shareOnPopfeed: true,
      publicListUri: 'at://did:plc:x/social.popfeed.feed.list/abc',
      viewMode: 'shelves',
      videoStoreMode: false,
      sort: 'recently_added',
      position: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record.$type).toBe(COLLECTION);
    expect(record.localListId).toBe('7');
    expect(record.shareOnPopfeed).toBe(true);
    expect(record.publicListUri).toContain('feed.list/abc');
  });

  test('fromRecord normalizes defaults', () => {
    expect(fromRecord({ localListId: '7' })).toEqual({
      localListId: '7',
      shareOnPopfeed: false,
      publicListUri: null,
      viewMode: null,
      videoStoreMode: null,
      sort: null,
      position: null,
    });
  });
});
