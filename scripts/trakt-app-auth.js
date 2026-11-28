#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * One-shot OAuth for the application-level Trakt account (phase 3 —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §1).
 *
 * Run once per install, from a machine with a browser, against the Trakt
 * account dedicated to this app (NOT a personal watchlist account):
 *
 *   node scripts/trakt-app-auth.js
 *
 * 1. Prints the authorize URL (built from TRAKT_CLIENT_ID with a redirect
 *    URI of http://localhost:17742/callback — add that URI to the Trakt
 *    app settings first).
 * 2. Listens on that port for the OAuth callback.
 * 3. Writes trakt_app.access_token / .refresh_token / .expires_at into
 *    AppConfig (${DATA_DIR}/meta.sqlite).
 *
 * Verify afterwards with GET /api/capabilities → { traktAppConfigured: true }.
 */

const path = require('path');
const http = require('http');
const dotenv = require('dotenv');

dotenv.config();

const Trakt = require('trakt.tv');
const { createMetaDb } = require('../models/meta');
const { configureMetaDb } = require('../api/meta_db');
const { runPendingMigrations } = require('../api/tenants/manager');
const paths = require('../api/paths');
const {
  APP_REDIRECT_URI,
  persistAppToken,
  isTraktAppConfigured,
} = require('../api/trakt_app_client');

const PORT = 17742;
// The authorize URL is opened by a human; if nothing comes back in ten
// minutes, fail loudly instead of hanging a terminal forever.
const CALLBACK_TIMEOUT_MS = 10 * 60 * 1000;

function fail(message) {
  console.error(`Trakt app auth failed: ${message}`);
  process.exit(1);
}

/**
 * Listen for the OAuth callback, exchange the code, persist the token.
 * Rejects on: access denied by the user, a missing/invalid code (400), a
 * token-exchange failure, or the overall timeout.
 * @returns {Promise<{expires: number|null}>}
 */
function waitForCallback(trakt) {
  /** Track the in-flight exchange so the timeout cannot leak it. */
  let pendingExchange = null;
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, APP_REDIRECT_URI);
      if (url.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('expected /callback\n');
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        // The user denied the authorization request in the browser.
        const description = url.searchParams.get('error_description') || error;
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end(`Authorization denied: ${description}\n`);
        reject(new Error(`authorization denied: ${description}`));
        server.closeAllConnections?.();
        server.close();
        return;
      }
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('missing ?code\n');
        return;
      }
      try {
        // exchange_code validates the CSRF state synchronously.
        pendingExchange = trakt.exchange_code(code, state);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end(`Token exchange failed: ${e.message}\n`);
        reject(new Error(`token exchange failed: ${e.message}`));
        server.closeAllConnections?.();
        server.close();
        return;
      }
      pendingExchange
        .then(async () => {
          const token = trakt.export_token();
          await persistAppToken(token);
          const expires = token.expires ? new Date(token.expires).toISOString() : 'unknown';
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`Watchlist app token stored. Expires: ${expires}\n`);
          resolve({ expires: token.expires ?? null });
        })
        .catch((e) => {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end(`Token exchange failed: ${e.message}\n`);
          reject(new Error(`token exchange failed: ${e.message}`));
        })
        .finally(() => {
          server.closeAllConnections?.();
          server.close();
        });
    });
    const timeout = setTimeout(() => {
      reject(new Error(`no OAuth callback within ${CALLBACK_TIMEOUT_MS / 60000} minutes`));
      server.closeAllConnections?.();
      server.close();
    }, CALLBACK_TIMEOUT_MS);
    server.on('error', reject);
    server.on('close', () => clearTimeout(timeout));
    server.listen(PORT, 'localhost');
  });
}

async function main() {
  const clientId = process.env.TRAKT_CLIENT_ID;
  const clientSecret = process.env.TRAKT_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    fail('TRAKT_CLIENT_ID and TRAKT_CLIENT_SECRET must be set (copy .env.example to .env)');
    return;
  }

  const dataDir = paths.dataDir();
  const meta = createMetaDb({ dataDir });
  configureMetaDb(meta);
  try {
    await runPendingMigrations(meta.sequelize, path.resolve(__dirname, '../migrations/meta'));
  } catch (e) {
    fail(`could not run meta migrations against ${dataDir}: ${e.message}`);
    return;
  }

  const trakt = new Trakt({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: APP_REDIRECT_URI,
  });

  console.log('Open this URL in a browser, signed in to the APPLICATION Trakt account:');
  console.log(`  ${trakt.get_url()}`);
  console.log(`Waiting for the OAuth callback on ${APP_REDIRECT_URI} ...`);

  const { expires } = await waitForCallback(trakt);

  // Read the flag while the meta handle is still open (the capabilities
  // route re-reads it at runtime against the live meta DB).
  const configured = await isTraktAppConfigured();
  await meta.sequelize.close();
  console.log(expires
    ? `App token stored in AppConfig (expires ${new Date(expires).toISOString()}).`
    : 'App token stored in AppConfig.');
  console.log(`traktAppConfigured is now ${configured} —`);
  console.log('verify via GET /api/capabilities after (re)starting the server.');
}

main().catch((e) => {
  fail(e.message || e);
});
