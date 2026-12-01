/* eslint no-underscore-dangle: 0 */
const dotenv = require('dotenv');

dotenv.config();

const debug = require('debug')('watchlist:routes');
const fs = require('fs');
const path = require('path');
const express = require('express');
const ViteExpress = require('vite-express');
const cors = require('cors');
const helmet = require('helmet');
const bodyParser = require('body-parser');
const session = require('express-session');
const SequelizeStore = require('connect-session-sequelize')(session.Store);

const { createMetaDb } = require('./models/meta');
const { configureMetaDb } = require('./api/meta_db');
const { configureTenantManager, runPendingMigrations } = require('./api/tenants/manager');
const { receiverRegistry } = require('./api/receivers/registry');
const paths = require('./api/paths');
const {
  isBehindProxy,
  buildSessionSettings,
  buildCorsOptions,
  proxyConfigWarnings,
} = require('./api/session_config');
const AuthProvider = require('./api/auth/auth_provider');
const Api = require('./api/api');

class Server {
  async init(app) {
    this.port = process.env.PORT;
    this.bindHost = process.env.BIND_HOST;

    // Control plane + tenant stores (docs/multitenant/OVERVIEW.md).
    const dataDir = paths.dataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    const meta = createMetaDb({ dataDir });
    configureMetaDb(meta);
    await runPendingMigrations(meta.sequelize, path.resolve(__dirname, 'migrations/meta'));
    configureTenantManager({ dataDir });

    // Optional headless seed: the account's first login arrives by emailed
    // (or console-printed) link — there are no passwords anywhere.
    if (process.env.ADMIN_EMAIL && (await meta.models.Account.count()) === 0) {
      const email = String(process.env.ADMIN_EMAIL).trim().toLowerCase();
      await meta.models.Account.create({ email, role: 'admin' });
      debug(`Seeded admin account for ${email}`);
    }

    // Baseline security headers (phase 4). CSP is deliberately off: the
    // MUI/Emotion CSS-in-JS runtime injects inline <style> elements,
    // which helmet's default CSP blocks — a real nonce/hash-based CSP
    // needs Vite build + index.html plumbing first (see TODO.md).
    // frameguard is off too: the app is deliberately embeddable in
    // third-party iframes (Home Assistant panel — that is what the
    // SameSite=None cookie below exists for); X-Frame-Options
    // SAMEORIGIN would break that. Revisit both with the future CSP.
    app.use(helmet({ contentSecurityPolicy: false, frameguard: false }));
    // CORS is locked to the configured public origin; unset APP_URL
    // means same-origin only (the SPA and vote-join pages are
    // same-site).
    app.use(cors(buildCorsOptions()));
    app.use(express.json());
    app.use(bodyParser.urlencoded({ extended: false }));

    // Trusting X-Forwarded-For must be an explicit deployment choice: a
    // proxy-less production deploy would otherwise make req.ip (and
    // every per-IP rate limit keyed on it) client-spoofable.
    if (isBehindProxy()) {
      app.set('trust proxy', 1); // trust the first proxy hop
    }
    // Misconfiguration early warnings (phase 4 §6): the proxy knob's
    // two silent failure modes.
    proxyConfigWarnings().forEach((line) => {
      // eslint-disable-next-line no-console
      console.warn(`[config] ${line}`);
    });

    const sessionSettings = buildSessionSettings({
      secret: process.env.SESSION_SECRET,
      store: new SequelizeStore({
        db: meta.sequelize,
        tableName: 'Sessions',
      }),
    });
    app.use(session(sessionSettings));

    const authProvider = new AuthProvider();
    authProvider.configure();

    const api = new Api(authProvider, receiverRegistry());
    const apiRouter = new express.Router();
    app.use('/api', api.addRoutes(apiRouter));
  }

  listen(app) {
    const server = app.listen(this.port, this.bindHost, () => {
      debug(`API listening at http://${this.bindHost}:${this.port}`);
    });

    ViteExpress.config({
      mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
      viteConfigFile: 'frontend/vite.config.js',
      base: '/',
      root: `${__dirname}/frontend/`,
    });
    ViteExpress.bind(app, server, async () => {
      const { root, base } = await ViteExpress.getViteConfig();
      debug(`Serving app from root ${root} ${base}`);
      debug(`Server is listening at http://${this.bindHost}:${this.port}`);
    });
  }
}
module.exports = Server;
