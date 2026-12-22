const {
  toRecord, fromRecord, COLLECTION, RKEY,
} = require('./settingsMapper');

describe('settingsMapper', () => {
  test('exports collection/rkey', () => {
    expect(COLLECTION).toBe('app.creditsroll.settings');
    expect(RKEY).toBe('self');
  });

  test('maps local row to record', () => {
    const record = toRecord({ googletv_host: '192.168.1.2', googletv_port: '5555', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(record.$type).toBe(COLLECTION);
    expect(record.googletvHost).toBe('192.168.1.2');
    expect(record.googletvPort).toBe('5555');
    expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(record.updatedAt).toEqual(expect.any(String));
  });

  test('omits empty host/port', () => {
    const record = toRecord({ googletv_host: '', googletv_port: null });
    expect(record.googletvHost).toBeUndefined();
    expect(record.googletvPort).toBeUndefined();
  });

  test('maps record to local fields', () => {
    expect(fromRecord({ googletvHost: 'host', googletvPort: '1234' })).toEqual({
      googletv_host: 'host',
      googletv_port: '1234',
    });
  });

  test('fromRecord returns null for invalid input', () => {
    expect(fromRecord(null)).toBeNull();
    expect(fromRecord('nope')).toBeNull();
  });
});
