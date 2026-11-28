const debug = require('debug')('watchlist:server-config');

/**
 * Server-level wiring knobs worth unit-testing independently of the
 * Express app: the session cookie config, the proxy gate and the CORS
 * origin lock (phase 4 hardening —
 * docs/multitenant/PHASE4_HOSTED_HARDENING.md §2 and the phase-1 audit
 * fixes it defers).
 */

const COOKIE_MAX_AGE_MS = 604800000; // one week, rolling

/**
 * TRUST_PROXY gates `app.set('trust proxy')`. Keying it on
 * NODE_ENV=production (the phase-1 behavior) meant a production deploy
 * *without* a reverse proxy trusted client-supplied X-Forwarded-For —
 * making req.ip spoofable and with it every per-IP rate limit.
 * @returns {boolean} true when the app runs behind a reverse proxy
 */
function isBehindProxy() {
  return ['1', 'true', 'yes', 'on']
    .includes(String(process.env.TRUST_PROXY || '').trim().toLowerCase());
}

/**
 * @param {object} opts
 * @param {string} opts.secret SESSION_SECRET
 * @param {object} opts.store connect-session-sequelize store (meta DB)
 * @param {string} [opts.env] NODE_ENV (defaults to the real one)
 * @param {boolean} [opts.behindProxy] TRUST_PROXY semantics (defaults to
 *   the real env)
 * @returns {object} express-session settings
 */
function buildSessionSettings({
  secret,
  store,
  env = process.env.NODE_ENV,
  behindProxy = isBehindProxy(),
}) {
  const settings = {
    secret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      secure: 'auto',
      // One-week rolling cookie. A phase-1 audit found maxAge sitting at
      // the top level of the settings object, where express-session
      // silently ignores it.
      maxAge: COOKIE_MAX_AGE_MS,
    },
    store,
  };
  if (env === 'production' || behindProxy) {
    // Embedded contexts (e.g. a Home Assistant panel iframe) are
    // third-party: modern browsers and Android WebView only carry the
    // session cookie there when it is marked SameSite=None; Secure.
    settings.cookie.secure = true;
    settings.cookie.sameSite = 'none';
  }
  return settings;
}

/**
 * CORS: locked to the configured public origin (APP_URL, legacy
 * OAUTH_HOST alias accepted). Unset or unparsable means same-origin
 * only — the SPA, the vote-join page and the activation pages are all
 * same-site, so no cross-origin access is needed. `origin: false`
 * makes the cors middleware emit no CORS headers at all.
 * @param {string} [appUrl] override for testability
 * @returns {{ origin: string|false, credentials: boolean }}
 */
function buildCorsOptions(appUrl = process.env.APP_URL || process.env.OAUTH_HOST || '') {
  const raw = String(appUrl || '').trim();
  if (!raw) {
    return { origin: false, credentials: true };
  }
  try {
    return { origin: new URL(raw).origin, credentials: true };
  } catch (e) {
    debug(`APP_URL is not a parsable URL (${raw}) — CORS stays same-origin: ${e.message}`);
    return { origin: false, credentials: true };
  }
}

module.exports = {
  COOKIE_MAX_AGE_MS,
  isBehindProxy,
  buildSessionSettings,
  buildCorsOptions,
};
