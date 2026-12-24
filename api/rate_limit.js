const debug = require('debug')('watchlist:ratelimit');

/**
 * Tiny in-memory fixed-window rate limiter (single-process deployments —
 * see docs/multitenant/OVERVIEW.md non-goals).
 *
 * @param {object} opts
 * @param {number} opts.windowMs window length in milliseconds
 * @param {number} opts.max max hits per window per key
 * @param {(req: import('express').Request) => string} [opts.keyFn] bucket key
 *   (defaults to the remote IP)
 * @param {string} [opts.message] 429 body message
 * @returns {import('express').RequestHandler}
 */
function createRateLimiter({
  windowMs,
  max,
  keyFn = (req) => String(req.ip ?? 'unknown'),
  message = 'Too many requests, please try again later.',
}) {
  const buckets = new Map();

  function sweep(now) {
    // Opportunistic prune so long-running processes don't accumulate
    // forgotten buckets.
    if (buckets.size < 10000) {
      return;
    }
    buckets.forEach((bucket, key) => {
      if (now - bucket.start >= windowMs) {
        buckets.delete(key);
      }
    });
  }

  /**
   * Record a hit and report whether it is within budget. Exposed on the
   * middleware for inline use (requireLogin consumes the per-account
   * budget mid-middleware rather than chaining a second async hop).
   * @param {import('express').Request} req
   * @returns {{ allowed: boolean, retryAfterSec?: number, key: string }}
   */
  function consume(req) {
    const now = Date.now();
    sweep(now);
    const key = keyFn(req);
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, hits: 0 };
      buckets.set(key, bucket);
    }
    bucket.hits += 1;
    if (bucket.hits > max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000));
      debug(`rate limited key=${key} hits=${bucket.hits}`);
      return { allowed: false, retryAfterSec, key };
    }
    return { allowed: true, key };
  }

  function rateLimiter(req, res, next) {
    const verdict = consume(req);
    if (!verdict.allowed) {
      respondRateLimited(res, verdict, message);
      return;
    }
    next();
  }
  rateLimiter.consume = consume;
  return rateLimiter;
}

/**
 * Write the 429 (+ Retry-After) response for a consumed verdict.
 * @param {import('express').Response} res
 * @param {{ retryAfterSec?: number }} verdict
 * @param {string} message
 */
function respondRateLimited(res, verdict, message) {
  res.set('Retry-After', String(verdict.retryAfterSec));
  res.status(429).json({ message });
}

/**
 * Named policy presets (phase 4 —
 * docs/multitenant/PHASE4_HOSTED_HARDENING.md §1). Every limiter in the
 * app is one of these, so budgets are documented in exactly one place.
 * All are in-memory fixed windows — per-process by design, sanctioned
 * by the single-instance assumption (docs/multitenant/OVERVIEW.md
 * non-goals).
 */
const POLICIES = {
  // Unauthenticated auth-surface routes: register / link-request /
  // setup / migrate / link redemption / device token exchange.
  AUTH_IP: {
    windowMs: 5 * 60 * 1000,
    max: 10,
    message: 'Too many auth attempts from this address, try again shortly.',
  },
  // ATProto OAuth start/callback/disconnect (Phase A).
  AUTH_ATPROTO: {
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Too many ATProto auth attempts, try again shortly.',
  },
  // Stacks on top of AUTH_IP for link-request: one email cannot be used
  // to farm links even across IPs.
  LINK_EMAIL: {
    windowMs: 60 * 60 * 1000,
    max: 3,
    message: 'Too many login links requested for this email, try again later.',
  },
  // Every authenticated /api request (enforced inside requireLogin
  // after account resolution — the one choke point all authed routes
  // pass through).
  API_ACCOUNT: {
    windowMs: 60 * 1000,
    max: 600,
    message: 'Too many requests for this account, slow down.',
  },
  // Open vote-surface mutations (join/start/vote) keyed by IP.
  VOTE_MUTATE_IP: {
    windowMs: 60 * 1000,
    max: 30,
    message: 'Too many vote actions from this address, slow down.',
  },
  // Open vote-surface session-state polls, keyed by IP. Reads are cheap
  // DB lookups; the budget guards hammering, not parties: clients poll
  // every 5s (12/min each) and a party shares one NAT IP, so 300/min
  // ≈ 25 concurrent clients behind one address before tripping.
  VOTE_READ_IP: {
    windowMs: 60 * 1000,
    max: 300,
    message: 'Too many vote requests from this address, slow down.',
  },
  // Open vote-surface posters (fetched on each candidate change). Its
  // own bucket so a burst of image loads cannot crowd out polling.
  VOTE_IMG_IP: {
    windowMs: 60 * 1000,
    max: 120,
    message: 'Too many vote requests from this address, slow down.',
  },
  // Trakt-backed reads (search + episode checks): the app-level Trakt
  // key is shared by every account — this sub-budget keeps one user
  // from draining it for everyone.
  TRAKT_READS_ACCOUNT: {
    windowMs: 60 * 1000,
    max: 30,
    message: 'Too many Trakt lookups right now, try again shortly.',
  },
  // Whole-account data export (phase 4 §4).
  EXPORT_ACCOUNT: {
    windowMs: 60 * 60 * 1000,
    max: 1,
    message: 'Data export can be requested once per hour.',
  },
  // Phase 6 device login-start (code+QR): per-IP budget.
  DEVICE_START_IP: {
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: 'Too many device login attempts from this address, try again later.',
  },
  // Phase 6 device login-request: per-IP (10/hour) stacks with per-email.
  DEVICE_REQUEST_IP: {
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: 'Too many device login attempts from this address, try again later.',
  },
  // Phase 6 device login-request: per-email (3/hour).
  DEVICE_REQUEST_EMAIL: {
    windowMs: 60 * 60 * 1000,
    max: 3,
    message: 'Too many device login emails for this address, try again later.',
  },
  // Phase 6 device poll: clients poll every 5s; budget guards floods.
  DEVICE_POLL_IP: {
    windowMs: 60 * 1000,
    max: 60,
    message: 'Too many device poll requests from this address, slow down.',
  },
};

/** Bucket key for account-scoped policies. */
function accountKey(req) {
  return req.account ? `account:${req.account.id}` : String(req.ip ?? 'unknown');
}

/**
 * Build the named per-IP policy middleware.
 * @param {keyof typeof POLICIES} name
 */
function perIpLimiter(name) {
  const policy = POLICIES[name];
  return createRateLimiter(policy);
}

/**
 * Build the named per-account policy middleware. Only meaningful after
 * requireLogin has attached req.account (falls back to IP otherwise).
 * @param {keyof typeof POLICIES} name
 */
function perAccountLimiter(name) {
  const policy = POLICIES[name];
  return createRateLimiter({ ...policy, keyFn: accountKey });
}

/**
 * Build the named policy with a custom bucket key (e.g. the per-email
 * LINK_EMAIL limiter on link-request).
 * @param {keyof typeof POLICIES} name
 * @param {(req: import('express').Request) => string} keyFn
 */
function keyedLimiter(name, keyFn) {
  const policy = POLICIES[name];
  return createRateLimiter({ ...policy, keyFn });
}

module.exports = {
  createRateLimiter,
  respondRateLimited,
  POLICIES,
  perIpLimiter,
  perAccountLimiter,
  keyedLimiter,
  accountKey,
};
