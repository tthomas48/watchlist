// global test, expect, describe, it, jest, beforeEach, afterEach
const path = require('path');
const {
  dataDir,
  metaDbPath,
  tenantDir,
  tenantDbPath,
  tenantLocalImgDir,
  tenantPeopleImgDir,
  traktImgDir,
} = require('./paths');

const originalDataDir = process.env.DATA_DIR;

afterEach(() => {
  if (originalDataDir === undefined) {
    delete process.env.DATA_DIR;
  } else {
    process.env.DATA_DIR = originalDataDir;
  }
});

describe('paths with DATA_DIR unset', () => {
  beforeEach(() => {
    delete process.env.DATA_DIR;
  });

  it('uses the "data" default for every path', () => {
    expect(dataDir()).toBe('data');
    expect(metaDbPath()).toBe(path.join('data', 'meta.sqlite'));
    expect(tenantDir(12)).toBe(path.join('data', 'tenants', '12'));
    expect(tenantDbPath(12)).toBe(path.join('data', 'tenants', '12', 'watchlist.sqlite'));
    expect(tenantLocalImgDir(12)).toBe(path.join('data', 'tenants', '12', 'img', 'local'));
    expect(tenantPeopleImgDir(12)).toBe(path.join('data', 'tenants', '12', 'img', 'people'));
    expect(traktImgDir()).toBe(path.join('data', 'img', 'trakt'));
  });
});

describe('paths with DATA_DIR set', () => {
  beforeEach(() => {
    process.env.DATA_DIR = '/tmp/custom-watchlist-data';
  });

  it('composes all paths under the configured directory', () => {
    const root = '/tmp/custom-watchlist-data';
    expect(dataDir()).toBe(root);
    expect(metaDbPath()).toBe(path.join(root, 'meta.sqlite'));
    expect(tenantDir(7)).toBe(path.join(root, 'tenants', '7'));
    expect(tenantDbPath(7)).toBe(path.join(root, 'tenants', '7', 'watchlist.sqlite'));
    expect(tenantLocalImgDir(7)).toBe(path.join(root, 'tenants', '7', 'img', 'local'));
    expect(tenantPeopleImgDir(7)).toBe(path.join(root, 'tenants', '7', 'img', 'people'));
    expect(traktImgDir()).toBe(path.join(root, 'img', 'trakt'));
  });

  it('stringifies non-numeric account ids', () => {
    expect(tenantDbPath('abc')).toBe(
      path.join('/tmp/custom-watchlist-data', 'tenants', 'abc', 'watchlist.sqlite'),
    );
  });
});
