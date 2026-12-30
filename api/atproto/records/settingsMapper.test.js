const {
  toRecord, fromRecord, COLLECTION, RKEY,
} = require('./settingsMapper');

describe('settingsMapper', () => {
  test('exports collection/rkey', () => {
    expect(COLLECTION).toBe('app.creditsroll.settings');
    expect(RKEY).toBe('self');
  });

  test('maps local row to record', () => {
    const record = toRecord({ createdAt: '2026-01-01T00:00:00.000Z' });
    expect(record.$type).toBe(COLLECTION);
    expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(record.updatedAt).toEqual(expect.any(String));
    expect(record).not.toHaveProperty('googletvHost');
    expect(record).not.toHaveProperty('googletvPort');
  });

  test('maps record to local fields (tolerates legacy ADB fields)', () => {
    expect(fromRecord({ googletvHost: 'host', googletvPort: '1234' })).toEqual({});
  });

  test('fromRecord returns null for invalid input', () => {
    expect(fromRecord(null)).toBeNull();
    expect(fromRecord('nope')).toBeNull();
  });
});
