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
      // 'auto' lets the cookie follow req.secure: secure behind the TLS
      // proxy (trust proxy makes X-Forwarded-Proto count), plain over a
      // direct http hop.
      secure: 'auto',
      // One-week rolling cookie. A phase-1 audit found maxAge sitting at
      // the top level of the settings object, where express-session
      // silently ignores it.
      maxAge: COOKIE_MAX_AGE_MS,
    },
    store,
  };
  if (behindProxy) {
    // Behind a reverse proxy (the documented hosted shape: TLS
    // terminates at the proxy): SameSite=None keeps the session alive
    // in embedded third-party contexts (Home Assistant panel iframe);
    // pairing it with secure 'auto' yields the required Secure flag
    // via X-Forwarded-Proto. NOTE: a proxy that forwards plain http
    // yields None-without-Secure, which browsers drop — the boot log
    // warns about that combination.
    settings.cookie.sameSite = 'none';
  } else if (env === 'production') {
    // Legacy direct-exposure production shape: SameSite=None; Secure
    // unconditionally, so the HA-panel iframe keeps working when the
    // app itself terminates TLS. (Direct plain-http production was
    // equally broken before phase 4 — browsers reject Secure cookies
    // over http.)
    settings.cookie.secure = true;
    settings.cookie.sameSite = 'none';
  }
  return settings;
}

/**
 * Boot-time sanity warnings for the proxy knob's two failure modes
 * (phase 4 §6): forgetting TRUST_PROXY behind a proxy collapses every
 * per-IP rate budget onto the proxy address, and setting it without TLS
 * makes the SameSite=None cookie unsendable.
 * @returns {string[]} warning lines (empty when the combination is sane)
 */
function proxyConfigWarnings({ behindProxy = isBehindProxy(), env = process.env.NODE_ENV } = {}) {
  const warnings = [];
  const appUrl = String(process.env.APP_URL || process.env.OAUTH_HOST || '');
  if (behindProxy && appUrl && appUrl.startsWith('http://')) {
    warnings.push(
      'TRUST_PROXY is set but APP_URL is plain http:// — the SameSite=None session cookie '
      + 'needs Secure, which browsers only accept over TLS. Terminate TLS at the proxy or '
      + 'unset TRUST_PROXY.',
    );
  }
  if (!behindProxy && env === 'production' && appUrl.startsWith('http://')) {
    warnings.push(
      'NODE_ENV=production with a plain http:// APP_URL: the session cookie is Secure, so '
      + 'browsers will not store it over HTTP (login links redeem then /api/auth/me 401s). '
      + 'Use NODE_ENV=development for local http, or put TLS in front and set TRUST_PROXY=1.',
    );
  } else if (!behindProxy && env === 'production') {
    warnings.push(
      'NODE_ENV=production without TRUST_PROXY: if this instance sits behind a reverse '
      + 'proxy, set TRUST_PROXY=1 — otherwise req.ip (and every per-IP rate limit keyed on '
      + 'it) is the proxy address, shared by all users.',
    );
  }
  return warnings;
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
  proxyConfigWarnings,
};
