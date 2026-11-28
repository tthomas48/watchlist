// global test, expect, describe, it, jest, afterEach
const { createRateLimiter } = require('./rate_limit');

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
