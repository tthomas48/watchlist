// global test, expect, describe, it, jest, afterEach
const {
  createRateLimiter,
  POLICIES,
  perIpLimiter,
  perAccountLimiter,
  keyedLimiter,
} = require('./rate_limit');

afterEach(() => {
  jest.useRealTimers();
});

function invoke(limiter, req = { ip: '1.2.3.4' }) {
  const res = {
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  const next = jest.fn();
  limiter(req, res, next);
  return { res, next };
}

describe('createRateLimiter', () => {
  it('passes requests through up to the configured maximum', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
    expect(invoke(limiter).next).toHaveBeenCalledTimes(1);
    expect(invoke(limiter).next).toHaveBeenCalledTimes(1);
    const third = invoke(limiter);
    expect(third.next).not.toHaveBeenCalled();
    expect(third.res.statusCode).toBe(429);
    expect(third.res.body).toEqual({ message: 'Too many requests, please try again later.' });
    expect(Number(third.res.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect(Number(third.res.headers['Retry-After'])).toBeLessThanOrEqual(60);
  });

  it('uses a custom 429 message', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 0, message: 'slow down' });
    const { res, next } = invoke(limiter);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ message: 'slow down' });
  });

  it('buckets by a custom keyFn instead of IP', () => {
    const limiter = createRateLimiter({
      windowMs: 60_000,
      max: 1,
      keyFn: (req) => req.tenantId,
    });
    expect(invoke(limiter, { ip: '1.2.3.4', tenantId: 'a' }).next).toHaveBeenCalledTimes(1);
    const blocked = invoke(limiter, { ip: '9.9.9.9', tenantId: 'a' });
    expect(blocked.next).not.toHaveBeenCalled();
    expect(blocked.res.statusCode).toBe(429);
    expect(invoke(limiter, { ip: '1.2.3.4', tenantId: 'b' }).next).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh window once windowMs has elapsed', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const limiter = createRateLimiter({ windowMs: 1000, max: 1 });
    const req = { ip: '5.6.7.8' };

    expect(invoke(limiter, req).next).toHaveBeenCalledTimes(1);
    expect(invoke(limiter, req).res.statusCode).toBe(429);

    jest.advanceTimersByTime(1000);
    expect(invoke(limiter, req).next).toHaveBeenCalledTimes(1);
  });

  it('keeps separate buckets for different IPs with the default keyFn', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
    expect(invoke(limiter, { ip: 'a' }).next).toHaveBeenCalledTimes(1);
    expect(invoke(limiter, { ip: 'a' }).res.statusCode).toBe(429);
    expect(invoke(limiter, { ip: 'b' }).next).toHaveBeenCalledTimes(1);
  });
});

describe('named policy factories (phase 4 §1)', () => {
  it('perIpLimiter uses the policy budget and message', () => {
    const limiter = perIpLimiter('VOTE_MUTATE_IP');
    const policy = POLICIES.VOTE_MUTATE_IP;
    let last;
    for (let i = 0; i < policy.max + 1; i += 1) {
      last = invoke(limiter, { ip: '9.8.7.6' });
    }
    expect(last.next).not.toHaveBeenCalled();
    expect(last.res.statusCode).toBe(429);
    expect(last.res.body).toEqual({ message: policy.message });
  });

  it('perAccountLimiter buckets by account, not by IP', () => {
    const limiter = perAccountLimiter('TRAKT_READS_ACCOUNT');
    const policy = POLICIES.TRAKT_READS_ACCOUNT;
    const reqFor = (accountId) => ({ ip: `10.0.${accountId}.1`, account: { id: accountId } });

    // The whole budget from one IP is fine…
    let blocked;
    for (let i = 0; i < policy.max + 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      blocked = invoke(limiter, reqFor(1));
    }
    expect(blocked.res.statusCode).toBe(429);
    // …and a different account on that same IP is untouched.
    expect(invoke(limiter, reqFor(2)).next).toHaveBeenCalledTimes(1);
  });

  it('perAccountLimiter falls back to IP before requireLogin attaches an account', () => {
    const limiter = perAccountLimiter('EXPORT_ACCOUNT');
    expect(invoke(limiter, { ip: '4.4.4.4' }).next).toHaveBeenCalledTimes(1);
    expect(invoke(limiter, { ip: '4.4.4.4' }).res.statusCode).toBe(429);
    expect(invoke(limiter, { ip: '5.5.5.5' }).next).toHaveBeenCalledTimes(1);
  });

  it('keyedLimiter takes a custom bucket key (per-email links)', () => {
    const limiter = keyedLimiter('LINK_EMAIL', (req) => req.body?.email || 'none');
    const policy = POLICIES.LINK_EMAIL;
    let blocked;
    for (let i = 0; i < policy.max + 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      blocked = invoke(limiter, { ip: 'different-each-time', body: { email: 'same@example.com' } });
    }
    expect(blocked.res.statusCode).toBe(429);
    expect(invoke(limiter, { ip: 'x', body: { email: 'other@example.com' } }).next)
      .toHaveBeenCalledTimes(1);
  });

  it('export policy allows one hit per hour and reports a long Retry-After', () => {
    const policy = POLICIES.EXPORT_ACCOUNT;
    expect(policy.max).toBe(1);
    expect(policy.windowMs).toBe(60 * 60 * 1000);
    const limiter = perAccountLimiter('EXPORT_ACCOUNT');
    const req = { ip: '7.7.7.7', account: { id: 3 } };
    expect(invoke(limiter, req).next).toHaveBeenCalledTimes(1);
    const blocked = invoke(limiter, req);
    expect(blocked.res.statusCode).toBe(429);
    expect(Number(blocked.res.headers['Retry-After'])).toBeLessThanOrEqual(3600);
    expect(Number(blocked.res.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });
});
