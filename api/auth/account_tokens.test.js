// global test, expect, describe, it, jest, beforeAll, afterAll, beforeEach
const { setupMetaDb } = require('../../tests/db_fixtures');
// Meta migrations run per file; allow generous time under load.
jest.setTimeout(60000);

const {
  sha256Hex,
  generateApiToken,
  generateLinkToken,
  findAccountByApiToken,
} = require('./account_tokens');

let fixture;
let models;

beforeAll(async () => {
  fixture = await setupMetaDb();
  ({ models } = fixture.meta);
});

afterAll(async () => {
  await fixture.cleanup();
});

beforeEach(async () => {
  await models.ApiToken.destroy({ where: {} });
  await models.EmailToken.destroy({ where: {} });
  await models.Account.destroy({ where: {} });
});

describe('sha256Hex', () => {
  it('matches the known SHA-256 vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('stringifies non-string inputs before hashing', () => {
    expect(sha256Hex(123)).toBe(sha256Hex('123'));
  });
});

describe('token generators', () => {
  it('generates wl_ prefixed tokens with 64 hex chars', () => {
    expect(generateApiToken()).toMatch(/^wl_[0-9a-f]{64}$/);
  });

  it('generates unique API tokens across calls', () => {
    const tokens = new Set(Array.from({ length: 25 }, () => generateApiToken()));
    expect(tokens.size).toBe(25);
  });

  it('generates opaque single-use link tokens', () => {
    const token = generateLinkToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toBe(generateLinkToken());
  });
});

describe('findAccountByApiToken', () => {
  let account;
  let rawToken;

  beforeEach(async () => {
    account = await models.Account.create({ email: 'holder@example.com' });
    rawToken = generateApiToken();
    await models.ApiToken.create({
      account_id: account.id,
      token_hash: sha256Hex(rawToken),
      label: 'test',
    });
  });

  it('resolves the account and token row for a valid token', async () => {
    const found = await findAccountByApiToken(rawToken);
    expect(found).not.toBeNull();
    expect(found.account.id).toBe(account.id);
    expect(found.account.email).toBe('holder@example.com');
    expect(found.tokenRow.token_hash).toBe(sha256Hex(rawToken));
  });

  it('returns null for an unknown or empty token', async () => {
    expect(await findAccountByApiToken(generateApiToken())).toBeNull();
    expect(await findAccountByApiToken('')).toBeNull();
  });

  it('returns null when the token row was revoked', async () => {
    const row = await models.ApiToken.findOne({ where: { token_hash: sha256Hex(rawToken) } });
    await row.update({ revoked_at: new Date() });
    expect(await findAccountByApiToken(rawToken)).toBeNull();
  });

  it('still resolves a token whose owning account is disabled (caller decides)', async () => {
    await account.update({ status: 'disabled' });
    const resolved = await findAccountByApiToken(rawToken);
    expect(resolved?.account?.id).toBe(account.id);
    expect(resolved?.account?.status).toBe('disabled');
  });

  it('returns null when the owning account is gone', async () => {
    await account.destroy();
    expect(await findAccountByApiToken(rawToken)).toBeNull();
  });
});
