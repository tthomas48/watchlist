const QRCode = require('qrcode');
const { asyncHandler } = require('../route_helpers');
const { createRequireAuth } = require('../auth/require_auth');
const {
  perIpLimiter, keyedLimiter,
} = require('../rate_limit');
const { normalizeEmail } = require('../auth/auth_provider');
const {
  startDeviceLogin,
  requestDeviceLogin,
  pollDeviceLogin,
  findByUserCode,
  approveDeviceLogin,
  denyDeviceLogin,
  serializeDeviceLogin,
  activationUrlFor,
} = require('../device_login');

/**
 * Phase 6 device/TV login protocol
 * (docs/multitenant/PHASE6_DEVICE_LOGIN.md).
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object }} deps
 */
function mountDeviceRoutes(apiRouter, deps) {
  const { authProvider } = deps;
  const requireAuth = createRequireAuth(authProvider);

  const startIpLimiter = perIpLimiter('DEVICE_START_IP');
  const requestIpLimiter = perIpLimiter('DEVICE_REQUEST_IP');
  const requestEmailLimiter = keyedLimiter('DEVICE_REQUEST_EMAIL', (req) => {
    const email = normalizeEmail(req.body?.email);
    return email ? `device-email:${email}` : `device-email-ip:${req.ip ?? 'unknown'}`;
  });
  const pollIpLimiter = perIpLimiter('DEVICE_POLL_IP');

  apiRouter.post('/device/login-start', startIpLimiter, asyncHandler(async (req, res) => {
    const payload = await startDeviceLogin(req.body || {});
    res.status(201).json(payload);
  }));

  // Always 202 with an identical shape — well-formed emails get a real
  // pending row + mail; malformed ones get a disposable stub so the
  // response is byte-identical either way (no account enumeration).
  apiRouter.post(
    '/device/login-request',
    requestIpLimiter,
    requestEmailLimiter,
    asyncHandler(async (req, res) => {
      const email = normalizeEmail(req.body?.email);
      if (email) {
        const payload = await requestDeviceLogin({
          email,
          deviceName: req.body?.deviceName,
          clientType: req.body?.clientType,
        });
        res.status(202).json(payload);
        return;
      }
      // Malformed email: still 202 with a throwaway-looking payload so
      // clients can't tell the difference. No DeviceLogin row is created.
      res.status(202).json({
        deviceId: '00000000-0000-0000-0000-000000000000',
        userCode: 'INVALID0',
        pollIntervalSec: 5,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      });
    }),
  );

  apiRouter.post('/device/login-poll', pollIpLimiter, asyncHandler(async (req, res) => {
    const result = await pollDeviceLogin(req.body || {});
    if (result.kind === 'pending') {
      res.json({ status: 'pending' });
      return;
    }
    if (result.kind === 'approved') {
      res.json(result.payload);
      return;
    }
    res.status(result.httpStatus || 410).json({ status: result.status });
  }));

  apiRouter.get(
    '/device/:userCode',
    requireAuth,
    asyncHandler(async (req, res) => {
      const row = await findByUserCode(req.params.userCode);
      if (!row) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      res.json(serializeDeviceLogin(row));
    }),
  );

  apiRouter.post(
    '/device/:userCode/approve',
    requireAuth,
    asyncHandler(async (req, res) => {
      const row = await findByUserCode(req.params.userCode);
      if (!row) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      const result = await approveDeviceLogin(row, req.account);
      if (!result.ok) {
        res.status(409).json({ message: `device login is ${result.reason}` });
        return;
      }
      res.json({ ok: true, status: 'approved' });
    }),
  );

  apiRouter.post(
    '/device/:userCode/deny',
    requireAuth,
    asyncHandler(async (req, res) => {
      const row = await findByUserCode(req.params.userCode);
      if (!row) {
        res.status(404).json({ message: 'not found' });
        return;
      }
      const result = await denyDeviceLogin(row);
      if (!result.ok) {
        res.status(409).json({ message: `device login is ${result.reason}` });
        return;
      }
      res.json({ ok: true, status: 'denied' });
    }),
  );

  apiRouter.get('/device/:userCode/qrcode.png', asyncHandler(async (req, res) => {
    const row = await findByUserCode(req.params.userCode);
    if (!row || row.status === 'expired') {
      res.status(404).json({ message: 'not found' });
      return;
    }
    const png = await QRCode.toBuffer(activationUrlFor(row.user_code), {
      type: 'png',
      width: 320,
      margin: 2,
    });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  }));
}

module.exports = mountDeviceRoutes;
