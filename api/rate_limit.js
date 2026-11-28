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

  return function rateLimiter(req, res, next) {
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
      res.set('Retry-After', String(retryAfterSec));
      res.status(429).json({ message });
      return;
    }
    next();
  };
}

module.exports = {
  createRateLimiter,
};
