const debug = require('debug')('watchlist:auth:trakt');
const passport = require('passport');
const TraktStrategy = require('passport-trakt').Strategy;
const { asyncHandler } = require('../route_helpers');
const { isSafeReturnTo } = require('./return_to');
const { findAccountByApiToken } = require('./account_tokens');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');

/**
 * TRANSITIONAL (removed in phase 3 — docs/multitenant/PHASE3_TRAKT_READ_ONLY.md):
 * Trakt OAuth login. The verify callback find-or-creates a control-plane
 * Account keyed by trakt_id (email stays null until the owner adds one via
 * POST /api/auth/account/email) and ensures the tenant DB exists.
 * Passwordless email links and wl_ API tokens live on AuthProvider.
 */
class TraktOauthProvider {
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
    const oauthHost = process.env.APP_URL || process.env.OAUTH_HOST;

    passport.serializeUser((account, next) => {
      next(null, account.id);
    });
    passport.deserializeUser((req, accountId, next) => {
      metaDb().models.Account.findByPk(accountId)
        .then((account) => next(null, account))
        .catch((err) => next(err));
    });

    app.use(passport.initialize());
    app.use(passport.session());
    passport.use(new TraktStrategy(
      {
        clientID: this.getClientId(),
        clientSecret: this.getClientSecret(),
        callbackURL: `${oauthHost}/api/auth/trakt/callback`,
      },
      (async (accessToken, refreshToken, params, profile, done) => {
        // passport does not await this callback; an unhandled rejection
        // here would kill the process, so every failure goes to done().
        try {
          const { models } = metaDb();
          let account = await models.Account.findOne({
            where: { trakt_id: String(profile.id) },
          });
          if (!account) {
            account = await models.Account.create({
              trakt_id: String(profile.id),
              // eslint-disable-next-line no-underscore-dangle
              trakt_username: profile.username || profile._json?.login || null,
              // eslint-disable-next-line no-underscore-dangle
              display_name: profile._json?.name || profile.username || null,
              trakt_access_token: accessToken,
              trakt_refresh_token: refreshToken,
            });
          } else {
            await account.update({
              trakt_access_token: accessToken,
              trakt_refresh_token: refreshToken,
              trakt_username: profile.username || account.trakt_username,
            });
          }
          // Ensure the tenant DB exists before the first request resolves it.
          await tenantManager().forAccount(account.id);
          debug(`trakt login for account ${account.id}`);
          return done(null, account);
        } catch (e) {
          return done(e);
        }
      }),
    ));
    this.callback = this.callback.bind(this);
  }

  redirect(req, res) {
    const { returnTo } = req.query || {};
    if (isSafeReturnTo(returnTo)) {
      req.session.returnTo = returnTo;
    }
    res.redirect('/api/auth/trakt');
  }

  callback(req, res) {
    if (req.session.returnTo) {
      const destination = req.session.returnTo;
      delete req.session.returnTo;
      res.redirect(destination);
      return;
    }
    // go somewhere bogus
    res.redirect('/');
  }

  /**
   * @param {import('express').Router} apiRouter
   */
  addRoutes(apiRouter) {
    apiRouter.get('/login', this.redirect);

    apiRouter.get(
      '/auth/trakt',
      passport.authenticate('trakt'),
      () => {
        // The request will be redirected to Trakt for authentication, so this
        // function will not be called.
      },
    );

    apiRouter.get(
      '/auth/trakt/callback',
      passport.authenticate('trakt', { failureRedirect: '/login' }),
      this.callback,
    );

    // TV transitional: exchange a per-account wl_ API token for a browser
    // session (Flutter web cannot store bearer state as easily). Superseded
    // by the phase-6 device flows.
    apiRouter.post('/auth/device', asyncHandler(async (req, res) => {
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
      // Regenerate first (session fixation), then log in.
      await new Promise((resolve, reject) => {
        req.session.regenerate((err) => (err ? reject(err) : resolve()));
      });
      await new Promise((resolve, reject) => {
        req.login(resolved.account, (err) => (err ? reject(err) : resolve()));
      });
      res.json({ ok: true });
    }));
  }
}
module.exports = TraktOauthProvider;
module.exports.isSafeReturnTo = isSafeReturnTo;
