const {
  toRecord, fromRecord, COLLECTION, RKEY,
} = require('./moodMapMapper');

describe('moodMapMapper', () => {
  test('exports collection/rkey', () => {
    expect(COLLECTION).toBe('app.creditsroll.moodMap');
    expect(RKEY).toBe('self');
  });

  test('maps moods and mappings to record', () => {
    const record = toRecord({
      moods: [{ slug: 'cozy', label: 'Cozy', sortOrder: 1 }],
      mappings: [{ genreSlug: 'comedy', moodSlug: 'cozy' }],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(record.$type).toBe(COLLECTION);
    expect(record.moods).toEqual([{ slug: 'cozy', label: 'Cozy', sortOrder: 1 }]);
    expect(record.mappings).toEqual([{ genreSlug: 'comedy', moodSlug: 'cozy' }]);
  });

  test('fromRecord normalizes shape', () => {
    expect(fromRecord({ moods: [{ slug: 'x' }], mappings: [] })).toEqual({
      moods: [{ slug: 'x', label: 'x', sortOrder: 0 }],
      mappings: [],
    });
  });
});
