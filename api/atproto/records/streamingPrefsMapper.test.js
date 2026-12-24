const {
  toRecord, fromRecord, COLLECTION, RKEY,
} = require('./streamingPrefsMapper');

describe('streamingPrefsMapper', () => {
  test('exports collection/rkey', () => {
    expect(COLLECTION).toBe('app.creditsroll.streamingPrefs');
    expect(RKEY).toBe('self');
  });

  test('maps local row to record', () => {
    const record = toRecord({
      country: 'us',
      directServiceIds: '["netflix","hulu"]',
      addonsByHost: '{"prime":["channel1"]}',
      receiversEnabled: '{"adb-googletv":true}',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record.$type).toBe(COLLECTION);
    expect(record.country).toBe('us');
    expect(record.directServiceIds).toEqual(['netflix', 'hulu']);
    expect(record.addonsByHost).toEqual({ prime: ['channel1'] });
    expect(record.receiversEnabled).toEqual({ 'adb-googletv': true });
    expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  test('handles malformed JSON gracefully', () => {
    const record = toRecord({
      country: 'ca',
      directServiceIds: '{bad',
      addonsByHost: 'nope',
      receiversEnabled: null,
    });
    expect(record.country).toBe('ca');
    expect(record.directServiceIds).toEqual([]);
    expect(record.addonsByHost).toEqual({});
    expect(record.receiversEnabled).toEqual({});
  });

  test('maps record to local fields', () => {
    expect(fromRecord({
      country: 'gb',
      directServiceIds: ['netflix'],
      addonsByHost: { prime: ['a'] },
      receiversEnabled: { x: true },
    })).toEqual({
      country: 'gb',
      directServiceIds: '["netflix"]',
      addonsByHost: '{"prime":["a"]}',
      receiversEnabled: '{"x":true}',
    });
  });

  test('fromRecord returns null for invalid input', () => {
    expect(fromRecord(undefined)).toBeNull();
  });
});
