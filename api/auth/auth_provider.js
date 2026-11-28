const debug = require('debug')('watchlist:auth');
const fs = require('fs');
const { asyncHandler } = require('../route_helpers');
const { isSafeReturnTo } = require('./return_to');
const {
  sha256Hex,
  generateApiToken,
  generateLinkToken,
  findAccountByApiToken,
} = require('./account_tokens');
const { parseBearerToken } = require('./require_auth');
const mailer = require('./mailer');
const { createRateLimiter } = require('../rate_limit');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');
const paths = require('../paths');
const {
  convertLegacyInstall,
  defaultLegacyDbPath,
} = require('../migration/convert_legacy');

const LOGIN_LINK_TTL_MS = 15 * 60 * 1000;
const EMAIL_CHANGE_TTL_MS = 60 * 60 * 1000;

/**
 * @param {unknown} raw
 * @returns {string|null} normalized email or null when invalid
 */
function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** @param {string} [raw] */
function normalizeDisplayName(raw) {
  return String(raw || '').trim().slice(0, 64) || null;
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Mint a single-use emailed link and send it. The click is both email
 * verification and login (there are no passwords anywhere in this system).
 * The mail send is fire-and-forget: the latency oracle of an SMTP round
 * trip would otherwise distinguish existing accounts from unknown emails.
 * @param {object} account Account row
 * @param {'login'|'email_change'} type
 * @param {string|null} payload for email_change: the NEW address — the link
 *   goes there, so the click proves control of the new address before the
 *   account email swaps.
 */
async function issueLink(account, type = 'login', payload = null) {
  const token = generateLinkToken();
  const ttl = type === 'email_change' ? EMAIL_CHANGE_TTL_MS : LOGIN_LINK_TTL_MS;
  await metaDb().models.EmailToken.create({
    account_id: account.id,
    token_hash: sha256Hex(token),
    type,
    expires_at: new Date(Date.now() + ttl),
    payload,
  });
  const url = `${mailer.appUrl()}/api/auth/link?token=${token}`;
  const to = type === 'email_change' && payload ? String(payload) : account.email;
  mailer.sendLoginLinkEmail({ ...account.get(), email: to }, url).catch((e) => {
    debug(`mail send failed for account ${account.id} (${type}): ${e.message}`);
  });
  debug(`issued ${type} link for account ${account.id}`);
  return url;
}

/**
 * Passwordless auth provider: single-use email login links + per-account API
 * tokens, with a transitional Trakt OAuth provider (phase 3 removes it).
 * `requireLogin` resolves the account from the session or an `wl_` bearer
 * token, rejects disabled accounts, and attaches `req.account` plus
 * `req.tenant` (with the `req.models` transitional alias).
 */
class AuthProvider {
  /**
   * @param {{ traktProvider?: object|null }} [opts]
   */
  constructor({ traktProvider = null } = {}) {
    this.traktProvider = traktProvider;
  }

  // Transitional: Api builds its TraktClient from these (phase 3 removes).
  getClientId() {
    return process.env.TRAKT_CLIENT_ID;
  }

  getClientSecret() {
    return process.env.TRAKT_CLIENT_SECRET;
  }

  /**
   * @param {import('express').Express} app
   */
  configure(app) {
    if (this.traktProvider) {
      // passport initialize/session + the transitional Trakt strategy;
      // sessions serialize on the Account id.
      this.traktProvider.configure(app);
    }
    // Express strips `this` when the method is passed as middleware.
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
    // Passport session (transitional Trakt login + POST /auth/device):
    // deserializeUser puts the Account on req.user.
    if (req.user?.id) {
      return req.user;
    }
    const token = parseBearerToken(req);
    if (!token) {
      return null;
    }
    const resolved = await findAccountByApiToken(token);
    if (!resolved) {
      return null;
    }
    // Fire-and-forget usage stamp.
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
      req.tenant = await tenantManager().forAccount(account.id);
      // Transitional aliases until the phase-2 route rewrites.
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
    if (this.traktProvider) {
      // GET /login, /auth/trakt(\/callback), POST /auth/device (transitional)
      this.traktProvider.addRoutes(apiRouter);
    }

    const { models } = metaDb();
    const ipLimiter = createRateLimiter({
      windowMs: 5 * 60 * 1000,
      max: 10,
      message: 'Too many auth attempts from this address, try again shortly.',
    });
    const linkEmailLimiter = createRateLimiter({
      windowMs: 60 * 60 * 1000,
      max: 3,
      keyFn: (req) => normalizeEmail(req.body?.email) || 'none',
      message: 'Too many login links requested for this email, try again later.',
    });

    apiRouter.get('/auth/status', (req, res) => {
      models.Account.count().then((count) => {
        const setupRequired = count === 0;
        // First-run wizard conversion variant: a legacy single-user DB at
        // the server-resolved default path (never client-supplied).
        const legacyInstall = setupRequired && fs.existsSync(defaultLegacyDbPath());
        res.json({ setupRequired, legacyInstall });
      }).catch(() => res.status(500).json({ message: 'status unavailable' }));
    });

    // Shared first-run gate: while a conversion (or a setup) is in flight,
    // the sibling route must not race the zero-account check and create a
    // second first account.
    let firstRunInFlight = false;

    // First-run web conversion of a legacy single-user install. Same trust
    // class as /auth/setup: unauthenticated but only while zero accounts
    // exist, 403 forever after (self-disabling). Runs the conversion
    // synchronously (a single-user install is seconds of data); failures
    // clean up after themselves so it is re-runnable. Then issueLink()
    // emails the first login link — no auto-login: the click is both
    // login and email verification, same as /setup.
    apiRouter.post('/auth/migrate', ipLimiter, asyncHandler(async (req, res) => {
      const count = await models.Account.count();
      if (count > 0) {
        res.status(403).json({ message: 'setup already completed' });
        return;
      }
      if (firstRunInFlight) {
        res.status(503).json({ message: 'first-run setup is already in progress' });
        return;
      }
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        res.status(400).json({ message: 'a valid email is required' });
        return;
      }
      const legacyDb = defaultLegacyDbPath();
      if (!fs.existsSync(legacyDb)) {
        res.status(400).json({ message: 'no legacy install found' });
        return;
      }
      firstRunInFlight = true;
      try {
        const result = await convertLegacyInstall({
          dataDir: paths.dataDir(),
          legacyDb,
          email,
          traktNames: true,
          // The server already created meta.sqlite (with zero accounts);
          // force allows the conversion to add this first account to it.
          force: true,
          meta: metaDb(),
        });
        if (result.automationToken) {
          // The minted automation token is a credential — it never goes
          // into an HTTP response. Console only, mirroring the mailer's
          // local fallback for transitional secrets.
          // eslint-disable-next-line no-console
          console.log('[migration] Automation API token minted (replaces AUTOMATION_API_KEY), shown only once:');
          // eslint-disable-next-line no-console
          console.log(`[migration]   ${result.automationToken}`);
        }
      } catch (e) {
        debug(`legacy conversion failed: ${e.message}`);
        // The conversion cleaned up after itself; the owner can re-run.
        // Generic response: the raw error may name server paths.
        res.status(500).json({ message: 'conversion failed — see the server log; you can retry' });
        return;
      } finally {
        firstRunInFlight = false;
      }
      res.status(201).json({ email });
    }));

    // First-run: only valid while no account exists. Creates the admin
    // account and emails its first login link.
    apiRouter.post('/auth/setup', ipLimiter, asyncHandler(async (req, res) => {
      const count = await models.Account.count();
      if (count > 0) {
        res.status(403).json({ message: 'setup already completed' });
        return;
      }
      if (firstRunInFlight) {
        res.status(503).json({ message: 'first-run setup is already in progress' });
        return;
      }
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        res.status(400).json({ message: 'a valid email is required' });
        return;
      }
      let account;
      firstRunInFlight = true;
      try {
        account = await models.Account.create({
          email,
          display_name: normalizeDisplayName(req.body?.displayName),
          role: 'admin',
        });
      } catch (e) {
        // Concurrent setup raced us; only one admin can exist.
        if (e?.name === 'SequelizeUniqueConstraintError') {
          res.status(403).json({ message: 'setup already completed' });
          return;
        }
        throw e;
      } finally {
        firstRunInFlight = false;
      }
      await issueLink(account, 'login');
      res.status(201).json({ email });
    }));

    apiRouter.post('/auth/register', ipLimiter, asyncHandler(async (req, res) => {
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        res.status(400).json({ message: 'a valid email is required' });
        return;
      }
      const existing = await models.Account.findOne({ where: { email } });
      if (!existing) {
        let account;
        try {
          account = await models.Account.create({
            email,
            display_name: normalizeDisplayName(req.body?.displayName),
          });
        } catch (e) {
          // Concurrent duplicate registration — same response as a plain
          // duplicate (no enumeration).
          if (e?.name === 'SequelizeUniqueConstraintError') {
            res.status(201).json({ email });
            return;
          }
          throw e;
        }
        await issueLink(account, 'login');
      }
      // Identical response either way (no account enumeration).
      res.status(201).json({ email });
    }));

    // Always 202; existing accounts receive a single-use login link.
    apiRouter.post(
      '/auth/link-request',
      ipLimiter,
      linkEmailLimiter,
      asyncHandler(async (req, res) => {
        const email = normalizeEmail(req.body?.email);
        if (email) {
          const account = await models.Account.findOne({ where: { email } });
          if (account && account.status === 'active') {
            await issueLink(account, 'login');
          }
        }
        res.status(202).json({ ok: true });
      }),
    );

    // Redeem a single-use link: verifies the email (first click), swaps the
    // address for email_change links, and establishes the session.
    apiRouter.get('/auth/link', ipLimiter, asyncHandler(async (req, res) => {
      const token = String(req.query.token || '');
      const row = token
        ? await models.EmailToken.findOne({ where: { token_hash: sha256Hex(token) } })
        : null;
      if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
        res.redirect('/login?link=invalid');
        return;
      }
      const account = await models.Account.findByPk(row.account_id);
      if (!account || account.status === 'disabled') {
        res.redirect('/login?link=invalid');
        return;
      }
      // Conditional update: concurrent redemptions of the same token cannot
      // both win (single-use enforcement is atomic).
      const [claimed] = await models.EmailToken.update(
        { used_at: new Date() },
        { where: { id: row.id, used_at: null } },
      );
      if (!claimed) {
        res.redirect('/login?link=invalid');
        return;
      }

      if (row.type === 'email_change' && row.payload) {
        await account.update({
          email: String(row.payload).toLowerCase(),
          email_verified_at: new Date(),
        });
      } else if (!account.email_verified_at) {
        await account.update({ email_verified_at: new Date() });
      }

      await regenerateSession(req);
      req.session.accountId = account.id;
      const returnTo = row.type === 'login' && isSafeReturnTo(req.query.returnTo)
        ? req.query.returnTo
        : '/';
      res.redirect(returnTo);
    }));

    apiRouter.get('/auth/me', this.requireLogin, (req, res) => {
      const { account } = req;
      res.json({
        id: account.id,
        email: account.email,
        displayName: account.display_name,
        role: account.role,
        emailVerified: Boolean(account.email_verified_at),
        // Populated by phase 7 (passkeys).
        passkeyCount: null,
      });
    });

    apiRouter.post('/auth/logout', (req, res) => {
      req.session.destroy(() => {
        res.json({ ok: true });
      });
    });

    // Authenticated account-email change: a link is emailed to the new
    // address; the click swaps it (verify-before-switch).
    apiRouter.post('/auth/account/email', this.requireLogin, asyncHandler(async (req, res) => {
      const email = normalizeEmail(req.body?.email);
      if (!email) {
        res.status(400).json({ message: 'a valid email is required' });
        return;
      }
      if (email === req.account.email) {
        res.json({ ok: true, email });
        return;
      }
      const inUse = await models.Account.findOne({ where: { email } });
      if (inUse) {
        res.status(400).json({ message: 'email is already in use' });
        return;
      }
      await issueLink(req.account, 'email_change', email);
      res.json({ ok: true, pendingEmail: email });
    }));

    // Per-account API tokens (TV clients use these as Bearer credentials).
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

module.exports = AuthProvider;
module.exports.normalizeEmail = normalizeEmail;
module.exports.issueLink = issueLink;
module.exports.LOGIN_LINK_TTL_MS = LOGIN_LINK_TTL_MS;
module.exports.EMAIL_CHANGE_TTL_MS = EMAIL_CHANGE_TTL_MS;
