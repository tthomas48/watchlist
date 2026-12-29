require('./instrument');

const express = require('express');
const { Sentry, useSentry } = require('./instrument');
const Server = require('./server');
const { startNgrokTunnel, stopNgrokTunnel } = require('./api/dev/ngrok_tunnel');

(async () => {
  try {
    const port = process.env.PORT;
    const tunnelUrl = await startNgrokTunnel({ port });
    if (tunnelUrl) {
      const configured = String(process.env.APP_URL || '').trim().replace(/\/$/, '');
      if (!configured) {
        process.env.APP_URL = tunnelUrl;
      } else if (configured !== tunnelUrl) {
        // eslint-disable-next-line no-console
        console.warn(`[tunnel] APP_URL (${configured}) differs from ngrok URL (${tunnelUrl}); keeping APP_URL`);
      }
    }

    const app = express();
    const server = new Server();
    await server.init(app);
    if (useSentry) {
      Sentry.setupExpressErrorHandler(app);
    }
    server.listen(app);

    const shutdown = async () => {
      await stopNgrokTunnel();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (e) {
    await stopNgrokTunnel().catch(() => {});
    // eslint-disable-next-line no-console
    console.error('server failed to start', e);
    process.exit(1);
  }
})();
