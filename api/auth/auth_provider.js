const debug = require('debug')('watchlist:auth');
const { asyncHandler } = require('../route_helpers');
const {
  sha256Hex,
  generateApiToken,
  findAccountByApiToken,
} = require('./account_tokens');
const { parseBearerToken } = require('./require_auth');
const { perAccountLimiter, POLICIES, respondRateLimited } = require('../rate_limit');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');
const { getAppName } = require('../app_name');

/**
 * Atmosphere-first auth provider.
 *
 * - Login identity is ATProto DID (handled by /api/auth/atproto/* routes).
 * - requireLogin resolves account from session or wl_ bearer API token.
 * - Legacy email/passkey/setup/register/link flows were removed (hard cutover).
 */
class AuthProvider {
  constructor() {
    // Per-account budget on the whole authenticated API surface.
    this.apiLimiter = perAccountLimiter('API_ACCOUNT');
  }

  configure() {
    this.requireLogin = this.requireLogin.bind(this);
  }

  /**
   * @param {import('express').Request} req
   * @returns {Promise<object|null>} Account row or null
   */
  async resolveAccount(req) {
    if (req.session?.accountId) {
      return metaDb().models.Account.findByPk(req.session.accountId);
    }
    const token = parseBearerToken(req);
    if (!token) {
      return null;
    }
    const resolved = await findAccountByApiToken(token);
    if (!resolved) {
      return null;
    }
    resolved.tokenRow.update({ last_used_at: new Date() }).catch((e) => debug(e.message));
    return resolved.account;
  }

  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   */
  async requireLogin(req, res, next) {
    try {
      const account = await this.resolveAccount(req);
      if (!account) {
        res.status(401).send('Unauthorized');
        return;
      }
      if (account.status === 'disabled') {
        res.status(403).send('Forbidden');
        return;
      }
      req.account = account;
      const verdict = this.apiLimiter.consume(req);
      if (!verdict.allowed) {
        respondRateLimited(res, verdict, POLICIES.API_ACCOUNT.message);
        return;
      }
      req.tenant = await tenantManager().forAccount(account.id);
      // Transitional aliases.
      req.models = req.tenant.models;
      req.sequelize = req.tenant.sequelize;
      next();
    } catch (e) {
      debug(`requireLogin failed: ${e.message}`);
      res.status(401).send('Unauthorized');
    }
  }

  /**
   * @param {import('express').Router} apiRouter
   */
  addRoutes(apiRouter) {
    const { models } = metaDb();

    apiRouter.get('/auth/status', (req, res) => {
      models.Account.count().then((count) => {
        res.json({ setupRequired: false, hasAccounts: count > 0, appName: getAppName() });
      }).catch(() => res.status(500).json({ message: 'status unavailable' }));
    });

    apiRouter.get('/auth/me', this.requireLogin, asyncHandler(async (req, res) => {
      const { account } = req;
      const identity = await models.AtprotoIdentity.findOne({
        where: { account_id: account.id },
        order: [['updatedAt', 'DESC']],
      }).catch(() => null);
      res.json({
        id: account.id,
        email: account.email,
        displayName: account.display_name,
        role: account.role,
        emailVerified: Boolean(account.email_verified_at),
        atproto: identity ? {
          did: identity.did,
          handle: identity.handle,
          linked: !identity.revoked_at,
        } : null,
      });
    }));

    apiRouter.post('/auth/logout', (req, res) => {
      req.session.destroy(() => {
        res.json({ ok: true });
      });
    });

    // Per-account API tokens (TV/script clients use these as Bearer credentials).
    apiRouter.post('/tokens', this.requireLogin, asyncHandler(async (req, res) => {
      const label = String(req.body?.label || '').trim().slice(0, 64) || 'token';
      const token = generateApiToken();
      const row = await models.ApiToken.create({
        account_id: req.account.id,
        token_hash: sha256Hex(token),
        label,
      });
      res.status(201).json({ id: row.id, label: row.label, token });
    }));

    apiRouter.get('/tokens', this.requireLogin, asyncHandler(async (req, res) => {
      const rows = await models.ApiToken.findAll({
        where: { account_id: req.account.id, revoked_at: null },
        attributes: { exclude: ['token_hash'] },
        order: [['createdAt', 'DESC']],
      });
      res.json(rows);
    }));

    // Revoke the bearer currently authenticating this request.
    apiRouter.delete('/tokens/current', this.requireLogin, asyncHandler(async (req, res) => {
      const raw = parseBearerToken(req);
      if (!raw) {
        res.status(400).json({ message: 'bearer token required' });
        return;
      }
      const resolved = await findAccountByApiToken(raw);
      if (!resolved || resolved.account.id !== req.account.id) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      await resolved.tokenRow.update({ revoked_at: new Date() });
      res.status(204).send();
    }));

    apiRouter.delete('/tokens/:id', this.requireLogin, asyncHandler(async (req, res) => {
      const row = await models.ApiToken.findOne({
        where: {
          id: req.params.id,
          account_id: req.account.id,
          revoked_at: null,
        },
      });
      if (!row) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      await row.update({ revoked_at: new Date() });
      res.status(204).send();
    }));
  }
}

function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

module.exports = AuthProvider;
module.exports.normalizeEmail = normalizeEmail;
