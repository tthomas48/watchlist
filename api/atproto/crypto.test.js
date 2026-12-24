const { encryptJson, decryptJson } = require('./crypto');

describe('atproto crypto', () => {
  const originalSecret = process.env.SESSION_SECRET;

  beforeEach(() => {
    process.env.SESSION_SECRET = 'test-session-secret';
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSecret;
  });

  test('round-trips JSON payloads', () => {
    const payload = { did: 'did:plc:abc123', tokenSet: { accessJwt: 'secret' } };
    const encrypted = encryptJson(payload);
    expect(encrypted).toMatch(/^v1:/);
    expect(encrypted).not.toContain('secret');
    expect(decryptJson(encrypted)).toEqual(payload);
  });

  test('returns null for null/empty', () => {
    expect(encryptJson(null)).toBeNull();
    expect(decryptJson(null)).toBeNull();
    expect(decryptJson('')).toBeNull();
  });

  test('falls back to legacy plaintext JSON', () => {
    const legacy = JSON.stringify({ did: 'did:plc:abc123' });
    expect(decryptJson(legacy)).toEqual({ did: 'did:plc:abc123' });
  });

  test('fails to decrypt with wrong secret', () => {
    const encrypted = encryptJson({ ok: true });
    process.env.SESSION_SECRET = 'different-secret';
    expect(() => decryptJson(encrypted)).toThrow();
  });
});
