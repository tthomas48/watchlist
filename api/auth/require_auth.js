/**
 * Extract a Bearer token from the Authorization header.
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function parseBearerToken(req) {
  const header = req.headers?.authorization || req.headers?.Authorization;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token || null;
}

/**
 * Route guard for the vote-session host routes. Authentication semantics
 * (session or `wl_` API bearer, account status, tenant resolution) live on
 * the auth provider's requireLogin.
 * @param {{ requireLogin: (req: any, res: any, next: any) => void }} authProvider
 * @returns {import('express').RequestHandler}
 */
function createRequireAuth(authProvider) {
  return async function requireAuth(req, res, next) {
    return authProvider.requireLogin(req, res, next);
  };
}

module.exports = { createRequireAuth, parseBearerToken };
