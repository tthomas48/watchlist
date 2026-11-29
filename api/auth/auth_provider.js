const debug = require('debug')('watchlist:auth');
const fs = require('fs');
const { Op } = require('sequelize');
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
const {
  perIpLimiter, keyedLimiter, perAccountLimiter, POLICIES, respondRateLimited,
} = require('../rate_limit');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');
const paths = require('../paths');
const {
  convertLegacyInstall,
  defaultLegacyDbPath,
  looksLikeLegacyDb,
} = require('../migration/convert_legacy');
const passkeys = require('./passkeys');
const { sendError } = require('../route_helpers');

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

const EMAIL_TOKEN_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
let lastEmailTokenSweepAt = 0;

/**
 * Lazy sweep of expired EmailTokens (phase 4 §3) so the control-plane
 * table stays small without a timer. Time-gated: the hot paths (issue +
 * redeem) call it on every request but pay at most one DELETE per 10
 * minutes.
 * @param {{ force?: boolean }} [opts] tests force the sweep
 */
async function sweepExpiredEmailTokens({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastEmailTokenSweepAt < EMAIL_TOKEN_SWEEP_INTERVAL_MS) {
    return;
  }
  lastEmailTokenSweepAt = now;
  try {
    await metaDb().models.EmailToken.destroy({
      where: { expires_at: { [Op.lt]: new Date() } },
    });
  } catch (e) {
    debug(`email token sweep failed: ${e.message}`);
  }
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
 * @param {{ returnTo?: string }} [opts] optional safe relative path appended
 *   as `returnTo` on login links (e.g. `/activate/{userCode}` for phase 6).
 */
async function issueLink(account, type = 'login', payload = null, opts = {}) {
  await sweepExpiredEmailTokens();
  const token = generateLinkToken();
  const ttl = type === 'email_change' ? EMAIL_CHANGE_TTL_MS : LOGIN_LINK_TTL_MS;
  await metaDb().models.EmailToken.create({
    account_id: account.id,
    token_hash: sha256Hex(token),
    type,
    expires_at: new Date(Date.now() + ttl),
    payload,
  });
  let url = `${mailer.appUrl()}/api/auth/link?token=${token}`;
  if (type === 'login' && isSafeReturnTo(opts.returnTo)) {
    url += `&returnTo=${encodeURIComponent(opts.returnTo)}`;
  }
  const to = type === 'email_change' && payload ? String(payload) : account.email;
  mailer.sendLoginLinkEmail({ ...account.get(), email: to }, url).catch((e) => {
    debug(`mail send failed for account ${account.id} (${type}): ${e.message}`);
  });
  debug(`issued ${type} link for account ${account.id}`);
  return url;
}

/**
 * Passwordless auth provider: single-use email login links + per-account API
 * tokens. The transitional Trakt OAuth login is gone (phase 3): a user has
 * no Trakt identity anywhere in the system. `requireLogin` resolves the
 * account from the session or an `wl_` bearer token, rejects disabled
 * accounts, and attaches `req.account` plus `req.tenant` (with the
 * `req.models` transitional alias).
 */
class AuthProvider {
  constructor() {
    // One in-process bucket map for the whole authenticated API surface
    // (phase 4 §1): 600/min per account, applied inside requireLogin
    // after account resolution so every authed route is covered by
    // construction.
    this.apiLimiter = perAccountLimiter('API_ACCOUNT');
  }

  /**
   * Express strips `this` when the method is passed as middleware.
   */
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
      // Per-account budget on every authenticated request (phase 4 §1),
      // consumed inline so the whole chain stays awaited; a flood is
      // rejected before any tenant DB is opened.
      const verdict = this.apiLimiter.consume(req);
      if (!verdict.allowed) {
        respondRateLimited(res, verdict, POLICIES.API_ACCOUNT.message);
        return;
      }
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
    const { models } = metaDb();
    const ipLimiter = perIpLimiter('AUTH_IP');
    const linkEmailLimiter = keyedLimiter('LINK_EMAIL', (req) => (
      normalizeEmail(req.body?.email) || 'none'
    ));

    apiRouter.get('/auth/status', (req, res) => {
      models.Account.count().then(async (count) => {
        const setupRequired = count === 0;
        // First-run wizard conversion variant: a legacy single-user DB at
        // the server-resolved default path (never client-supplied). The
        // file existing is not enough — anything can leave a stray
        // watchlist.sqlite there (the pre-phase-5 `start` script's
        // sequelize-cli step did exactly that on every fresh install), so
        // require the one table the conversion actually needs. Corrupt or
        // unreadable files resolve to false; the fresh-account path stays
        // reachable and the CLI's --legacy-db covers odd cases.
        const legacyInstall = setupRequired
          && fs.existsSync(defaultLegacyDbPath())
          && (await looksLikeLegacyDb(defaultLegacyDbPath()));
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
            await issueLink(account, 'login', null, { returnTo: req.body?.returnTo });
          }
        }
        res.status(202).json({ ok: true });
      }),
    );

    // Redeem a single-use link: verifies the email (first click), swaps the
    // address for email_change links, creates accounts for type='device'
    // (phase 6), and establishes the session.
    // Comparisons: the presented token is hashed (sha256) and matched by
    // an indexed DB lookup — no user-controlled secret is ever compared
    // in JS, so there is no early-exit comparison to make
    // timing-constant (crypto.timingSafeEqual has no call site by
    // design).
    apiRouter.get('/auth/link', ipLimiter, asyncHandler(async (req, res) => {
      await sweepExpiredEmailTokens();
      const token = String(req.query.token || '');
      const row = token
        ? await models.EmailToken.findOne({ where: { token_hash: sha256Hex(token) } })
        : null;
      if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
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

      let account = row.account_id
        ? await models.Account.findByPk(row.account_id)
        : null;

      if (row.type === 'device') {
        // Phase 6 flow B: account may not exist yet — create on click.
        const email = normalizeEmail(row.payload);
        if (!email) {
          res.redirect('/login?link=invalid');
          return;
        }
        if (!account) {
          account = await models.Account.findOne({ where: { email } });
        }
        if (!account) {
          try {
            account = await models.Account.create({
              email,
              email_verified_at: new Date(),
              role: 'user',
            });
          } catch (e) {
            if (e?.name === 'SequelizeUniqueConstraintError') {
              account = await models.Account.findOne({ where: { email } });
            } else {
              throw e;
            }
          }
        }
        if (!account || account.status === 'disabled') {
          res.redirect('/login?link=invalid');
          return;
        }
        if (!account.email_verified_at) {
          await account.update({ email_verified_at: new Date() });
        }
        await row.update({ account_id: account.id });
        // Lazy require avoids a circular import with the device routes.
        // eslint-disable-next-line global-require
        const { attachAccountFromDeviceLink } = require('../device_login');
        await attachAccountFromDeviceLink(row, account);
      } else {
        if (!account || account.status === 'disabled') {
          res.redirect('/login?link=invalid');
          return;
        }
        if (row.type === 'email_change' && row.payload) {
          const previousEmail = account.email;
          await account.update({
            email: String(row.payload).toLowerCase(),
            email_verified_at: new Date(),
          });
          // Notice to the address being replaced (phase 4 §3 / overview
          // decision 4): email is the recovery root, so a hijacked change
          // must not silently take it over. Fire-and-forget; the mailer
          // skips it when SMTP is unset (local console installs).
          mailer.sendEmailChangeNoticeEmail(previousEmail).catch((e) => {
            debug(`email-change notice failed for account ${account.id}: ${e.message}`);
          });
        } else if (!account.email_verified_at) {
          await account.update({ email_verified_at: new Date() });
        }
      }

      // New-sign-in notification on every link redemption (phase 4 §3):
      // the cheapest early warning that a mailbox has been compromised.
      // Fire-and-forget; the mailer skips it when SMTP is unset.
      mailer.sendLoginNotificationEmail(account).catch((e) => {
        debug(`login notification failed for account ${account.id}: ${e.message}`);
      });

      await regenerateSession(req);
      req.session.accountId = account.id;
      // Soft nudge (phase 7): after a link login, ask the user to add a
      // passkey until one exists. Cleared once passkeyCount > 0 or dismissed.
      req.session.promptPasskey = true;

      // Prefer `next` (phase 6 device links); fall back to `returnTo`
      // (phase 1 login links). Both must pass isSafeReturnTo.
      const destCandidate = req.query.next || req.query.returnTo;
      const allowRedirect = (row.type === 'login' || row.type === 'device')
        && isSafeReturnTo(destCandidate);
      res.redirect(allowRedirect ? destCandidate : '/');
    }));

    // TV transitional (superseded by the phase-6 device flows): exchange a
    // per-account wl_ API token for a browser session. Session-only — no
    // passport anywhere (the Trakt OAuth login is deleted in phase 3).
    // Rate-limited like the rest of the auth surface: it mints sessions
    // from an unauthenticated request.
    apiRouter.post('/auth/device', ipLimiter, asyncHandler(async (req, res) => {
      const raw = String(req.body?.token || '');
      const resolved = raw ? await findAccountByApiToken(raw) : null;
      if (!resolved) {
        res.status(401).json({ ok: false });
        return;
      }
      if (resolved.account.status === 'disabled') {
        res.status(403).json({ ok: false });
        return;
      }
      await resolved.tokenRow.update({ last_used_at: new Date() });
      // Regenerate first (session fixation), then establish the session.
      await regenerateSession(req);
      req.session.accountId = resolved.account.id;
      res.json({ ok: true });
    }));

    apiRouter.get('/auth/me', this.requireLogin, asyncHandler(async (req, res) => {
      const { account } = req;
      const passkeyCount = await passkeys.countActivePasskeys(account.id);
      const promptPasskey = Boolean(req.session?.promptPasskey) && passkeyCount === 0;
      res.json({
        id: account.id,
        email: account.email,
        displayName: account.display_name,
        role: account.role,
        emailVerified: Boolean(account.email_verified_at),
        passkeyCount,
        promptPasskey,
      });
    }));

    // Soft-dismiss the "add a passkey" nudge for this session.
    apiRouter.post('/auth/passkey/prompt-dismiss', this.requireLogin, (req, res) => {
      if (req.session) {
        req.session.promptPasskey = false;
      }
      res.json({ ok: true });
    });

    // Phase 7 passkey registration (authenticated web session).
    apiRouter.post('/auth/passkey/register/options', this.requireLogin, asyncHandler(async (req, res) => {
      const options = await passkeys.registrationOptions(req.account, req);
      res.json(options);
    }));

    apiRouter.post('/auth/passkey/register', this.requireLogin, asyncHandler(async (req, res) => {
      try {
        const row = await passkeys.verifyRegistration(req.account, req, req.body || {});
        if (req.session) {
          req.session.promptPasskey = false;
        }
        res.status(201).json(row);
      } catch (err) {
        sendError(res, err, 400);
      }
    }));

    apiRouter.get('/auth/passkeys', this.requireLogin, asyncHandler(async (req, res) => {
      const rows = await passkeys.listActivePasskeys(req.account.id);
      res.json(rows.map(passkeys.serializePasskey));
    }));

    apiRouter.delete('/auth/passkeys/:id', this.requireLogin, asyncHandler(async (req, res) => {
      const result = await passkeys.revokePasskey(req.account, req.params.id);
      if (!result.ok) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      res.json({ ok: true, lastPasskey: result.lastPasskey });
    }));

    // Phase 7 passkey login (public, enumeration-safe).
    apiRouter.post('/auth/passkey/login/options', ipLimiter, asyncHandler(async (req, res) => {
      const email = normalizeEmail(req.body?.email);
      const options = await passkeys.loginOptions(req, email);
      res.json(options);
    }));

    apiRouter.post('/auth/passkey/login', ipLimiter, asyncHandler(async (req, res) => {
      try {
        const account = await passkeys.verifyLogin(req, req.body?.credential);
        await regenerateSession(req);
        req.session.accountId = account.id;
        req.session.promptPasskey = false;
        res.json({
          ok: true,
          id: account.id,
          email: account.email,
          displayName: account.display_name,
        });
      } catch (err) {
        sendError(res, err, 401);
      }
    }));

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
        // Enumeration-safe (phase 4 §3): an authenticated caller must not
        // be able to probe the account table through this route — the
        // response is identical to the success case and the link is
        // simply never sent.
        res.json({ ok: true, pendingEmail: email });
        return;
      }
      // Fire-and-forget on BOTH branches' terms: awaiting the token
      // insert here would make the conflict path's instant reply a
      // measurable oracle for "is this address registered".
      issueLink(req.account, 'email_change', email).catch((e) => {
        debug(`email-change link issue failed for account ${req.account.id}: ${e.message}`);
      });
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

    // TV "sign out": revoke the bearer currently authenticating this
    // request (phase 6). Must be registered before /tokens/:id so
    // "current" is not parsed as an id.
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

module.exports = AuthProvider;
module.exports.normalizeEmail = normalizeEmail;
module.exports.issueLink = issueLink;
module.exports.sweepExpiredEmailTokens = sweepExpiredEmailTokens;
module.exports.LOGIN_LINK_TTL_MS = LOGIN_LINK_TTL_MS;
module.exports.EMAIL_CHANGE_TTL_MS = EMAIL_CHANGE_TTL_MS;
