require('./instrument');

const express = require('express');
const { Sentry, useSentry } = require('./instrument');
const Server = require('./server');

(async () => {
  try {
    const app = express();
    const server = new Server();
    await server.init(app);
    if (useSentry) {
      Sentry.setupExpressErrorHandler(app);
    }
    server.listen(app);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('server failed to start', e);
    process.exit(1);
  }
})();
