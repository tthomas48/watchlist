// global test, expect, describe, it, jest
const { createRequireAuth, parseBearerToken } = require('./require_auth');

describe('parseBearerToken', () => {
  it('extracts token from Authorization header', () => {
    const req = { headers: { authorization: 'Bearer abc123' } };
    expect(parseBearerToken(req)).toBe('abc123');
  });

  it('returns null when header missing', () => {
    expect(parseBearerToken({ headers: {} })).toBeNull();
  });
});

describe('createRequireAuth', () => {
  it('delegates to the auth provider requireLogin', async () => {
    const requireLogin = jest.fn();
    const authProvider = { requireLogin };
    const requireAuth = createRequireAuth(authProvider);
    const req = { url: '/vote-sessions' };
    const res = {};
    const next = jest.fn();
    await requireAuth(req, res, next);
    expect(requireLogin).toHaveBeenCalledWith(req, res, next);
  });
});
