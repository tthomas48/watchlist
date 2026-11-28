/* eslint no-underscore-dangle: 0 */
const dotenv = require('dotenv');

dotenv.config();

const debug = require('debug')('watchlist:routes');
const fs = require('fs');
const path = require('path');
const express = require('express');
const ViteExpress = require('vite-express');
const cors = require('cors');
const bodyParser = require('body-parser');
const session = require('express-session');
const SequelizeStore = require('connect-session-sequelize')(session.Store);

const { createMetaDb } = require('./models/meta');
const { configureMetaDb } = require('./api/meta_db');
const { configureTenantManager, runPendingMigrations } = require('./api/tenants/manager');
const { receiverRegistry } = require('./api/receivers/registry');
const paths = require('./api/paths');
const TraktOauthProvider = require('./api/auth/trakt_oauth_provider');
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

    app.use(cors());
    app.use(express.json());
    app.use(bodyParser.urlencoded({ extended: false }));
    const sessionSettings = {
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      maxAge: 604800000, // one week
      rolling: true,
      cookie: { secure: 'auto' },
      store: new SequelizeStore({
        db: meta.sequelize,
        tableName: 'Sessions',
      }),
    };

    if (app.get('env') === 'production') {
      app.set('trust proxy', 1); // trust first proxy
      // Embedded contexts (e.g. a Home Assistant panel iframe) are third-party:
      // modern browsers and Android WebView only carry the session cookie there
      // when it is marked SameSite=None; Secure. Anything else is treated as
      // SameSite=Lax and dropped inside the iframe, which 401s the SPA.
      sessionSettings.cookie.secure = true;
      sessionSettings.cookie.sameSite = 'none';
    }
    app.use(session(sessionSettings));

    const traktProvider = new TraktOauthProvider();
    const authProvider = new AuthProvider({ traktProvider });
    authProvider.configure(app);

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
