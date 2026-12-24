jest.mock('../meta_db', () => ({
  metaDb: () => ({
    models: {
      AppConfig: {
        findByPk: jest.fn().mockResolvedValue({ value: JSON.stringify({ kty: 'EC' }) }),
        findOrCreate: jest.fn().mockResolvedValue([{}, false]),
      },
      AtprotoOAuthState: {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        destroy: jest.fn().mockResolvedValue(0),
      },
      AtprotoIdentity: { findOne: jest.fn().mockResolvedValue(null) },
    },
  }),
}));

jest.mock('@atproto/jwk-jose', () => ({
  JoseKey: {
    generate: jest.fn(),
    fromImportable: jest.fn().mockResolvedValue({ fake: 'key' }),
  },
}));

jest.mock('@atproto/oauth-client-node', () => ({
  NodeOAuthClient: jest.fn().mockImplementation(() => ({
    authorize: jest.fn().mockResolvedValue('https://pds.example/oauth/authorize?iss=x'),
  })),
}));

// eslint-disable-next-line import/no-unresolved -- ESM package, resolved at runtime
const { NodeOAuthClient } = require('@atproto/oauth-client-node');
const oauth = require('./oauth');

function decodedStateFromLastAuthorize() {
  const client = NodeOAuthClient.mock.results.at(-1).value;
  const [, opts] = client.authorize.mock.calls.at(-1);
  return JSON.parse(Buffer.from(opts.state, 'base64url').toString('utf8'));
}

describe('atproto oauth startAuthorization', () => {
  test('encodes mode and returnTo into the OAuth state (regression: they were dropped)', async () => {
    const { url } = await oauth.startAuthorization('alice.bsky.social', {
      accountId: null,
      mode: 'login',
      returnTo: '/activate/ABCD1234',
    });
    expect(url).toBe('https://pds.example/oauth/authorize?iss=x');
    expect(decodedStateFromLastAuthorize()).toMatchObject({
      accountId: null,
      mode: 'login',
      returnTo: '/activate/ABCD1234',
    });
  });

  test('encodes link mode with its account id', async () => {
    await oauth.startAuthorization('alice.bsky.social', {
      accountId: 7,
      mode: 'link',
      returnTo: null,
    });
    expect(decodedStateFromLastAuthorize()).toMatchObject({
      accountId: 7,
      mode: 'link',
      returnTo: null,
    });
  });
});
