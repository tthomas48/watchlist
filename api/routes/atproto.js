const crypto = require('crypto');
const debug = require('debug')('watchlist:atproto');
const { asyncHandler, sendError } = require('../route_helpers');
const ErrorWithStatus = require('../../ErrorWithStatus');
const { createRequireAuth } = require('../auth/require_auth');
const { perAccountLimiter } = require('../rate_limit');
const { metaDb } = require('../meta_db');
const atproto = require('../atproto/oauth');
const { encryptJson } = require('../atproto/crypto');
const { tenantManager } = require('../tenants/manager');

async function ensureDefaultList(accountId) {
  try {
    const tenant = await tenantManager().forAccount(accountId);
    const count = await tenant.models.List.count();
    if (count === 0) {
      await tenant.models.List.create({
        name: 'Watchlist',
        description: null,
        position: 1,
        share_on_popfeed: false,
      });
      debug(`created default Watchlist for account ${accountId}`);
    }
  } catch (e) {
    debug(`default list creation skipped for account ${accountId}: ${e.message}`);
  }
}

function toPublicIdentity(row) {
  if (!row) return null;
  return {
    did: row.did,
    handle: row.handle,
    pdsUrl: row.pds_url,
    scopes: row.scopes,
    claimedAt: row.claimed_at,
    lastVerifiedAt: row.last_verified_at,
    revokedAt: row.revoked_at,
    linked: !row.revoked_at,
  };
}

function isSafeReturnTo(value) {
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  // Browsers treat '\' like '/' in special-scheme URLs and strip tab/newline
  // anywhere, so '/\evil.com' or '/\t/evil.com' would redirect off-origin.
  // Only plain same-origin paths are ever legitimate return targets.
  // eslint-disable-next-line no-control-regex -- deliberately matching control chars to reject them
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return false;
  return true;
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function normalizeHandle(value) {
  const raw = String(value || '').trim();
  return raw.replace(/^@/, '').toLowerCase();
}

/**
 * ATProto/Popfeed identity + Atmosphere-only login routes.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object }} deps
 */
function mountAtprotoRoutes(apiRouter, deps) {
  const { authProvider } = deps;
  const requireAuth = createRequireAuth(authProvider);
  const limiter = perAccountLimiter('AUTH_ATPROTO');

  apiRouter.get(
    '/auth/atproto/client-metadata.json',
    asyncHandler(async (req, res) => {
      if (!atproto.atprotoEnabled()) {
        sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
        return;
      }
      res.json(atproto.clientMetadata());
    }),
  );

  apiRouter.get(
    '/auth/atproto/jwks.json',
    asyncHandler(async (req, res) => {
      if (!atproto.atprotoEnabled()) {
        sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
        return;
      }
      const client = await atproto.getClient();
      res.json(client.jwks);
    }),
  );

  // Status is useful for logged-in account settings; unauthenticated callers get enabled flag only.
  apiRouter.get('/auth/atproto/status', asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      res.json({
        enabled: false, linked: false, identity: null, pendingClaim: null,
      });
      return;
    }
    const accountId = req.session?.accountId;
    if (!accountId) {
      res.json({
        enabled: true, linked: false, identity: null, pendingClaim: null,
      });
      return;
    }
    const { AtprotoIdentity } = metaDb().models;
    const row = await AtprotoIdentity.findOne({
      where: { account_id: accountId },
      order: [['updatedAt', 'DESC']],
    });
    res.json({
      enabled: true,
      linked: Boolean(row && !row.revoked_at),
      identity: toPublicIdentity(row),
      pendingClaim: null,
    });
  }));

  // Login/start: unauthenticated is the normal Atmosphere-only login flow.
  // If a session already exists, this links/refreshes that account.
  apiRouter.post('/auth/atproto/start', limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const handle = normalizeHandle(req.body?.handle);
    if (!handle) {
      sendError(res, new ErrorWithStatus('handle is required', 400));
      return;
    }
    const returnTo = isSafeReturnTo(req.body?.returnTo) ? req.body.returnTo : null;
    const accountId = req.session?.accountId || null;
    try {
      const { url } = await atproto.startAuthorization(handle, {
        accountId,
        mode: accountId ? 'link' : 'login',
        returnTo,
      });
      res.json({ authorizationUrl: url });
    } catch (e) {
      debug(`ATProto start failed: ${e.message}`);
      sendError(res, new ErrorWithStatus('Could not start ATProto authorization', 400));
    }
  }));

  apiRouter.get('/auth/atproto/callback', asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    try {
      const params = new URLSearchParams(req.url.split('?')[1] || '');
      const { session, state, did } = await atproto.handleCallback(params);
      const mode = state?.mode || (state?.accountId ? 'link' : 'login');
      const safeReturnTo = isSafeReturnTo(state?.returnTo) ? state.returnTo : null;

      const {
        AtprotoIdentity, Account, AppConfig,
      } = metaDb().models;

      const pending = atproto.consumePendingSession(did);
      let resolved = { handle: null, pdsUrl: null };
      try {
        resolved = await atproto.resolveDidIdentity(did);
      } catch (e) {
        debug(`resolve identity failed for ${did}: ${e.message}`);
      }

      if (mode === 'link') {
        const accountId = Number(state?.accountId);
        if (!accountId) {
          sendError(res, new ErrorWithStatus('Invalid ATProto OAuth state', 400));
          return;
        }
        const account = await Account.findByPk(accountId);
        if (!account || account.status === 'disabled') {
          sendError(res, new ErrorWithStatus('Account not available', 403));
          return;
        }
        const existingForDid = await AtprotoIdentity.findOne({ where: { did } });
        if (existingForDid && existingForDid.account_id !== accountId) {
          sendError(res, new ErrorWithStatus('This DID is already linked to a different account', 409));
          return;
        }
        const row = existingForDid || await AtprotoIdentity.create({
          id: crypto.randomUUID(),
          account_id: accountId,
          did,
        });
        await row.update({
          account_id: accountId,
          did,
          handle: resolved.handle || session?.handle || row.handle || null,
          pds_url: resolved.pdsUrl || row.pds_url || null,
          encrypted_session: pending ? encryptJson(pending) : row.encrypted_session || null,
          scopes: atproto.atprotoScope(),
          claimed_at: row.claimed_at || new Date(),
          last_verified_at: new Date(),
          revoked_at: null,
        });
        // Linking started from a page with a returnTo (e.g. a logged-in user
        // opening /login?returnTo=/activate/<code> for a TV sign-in): send them
        // back there; plain settings-link flows fall back to the banner.
        res.redirect(safeReturnTo || `${atproto.appBaseUrl()}/?atproto=linked`);
        return;
      }

      // Login mode (default): any Atmosphere DID may sign in / create account.
      let identity = await AtprotoIdentity.findOne({ where: { did } });
      let account = identity ? await Account.findByPk(identity.account_id) : null;

      if (account && account.status === 'disabled') {
        sendError(res, new ErrorWithStatus('Account is disabled', 403));
        return;
      }

      if (!account) {
        const accountCount = await Account.count();
        const role = accountCount === 0 ? 'admin' : 'user';
        account = await Account.create({
          email: null,
          display_name: normalizeHandle(resolved.handle || session?.handle || did),
          role,
          email_verified_at: null,
        });
        if (accountCount === 0) {
          await AppConfig.findOrCreate({
            where: { key: 'atproto.claimed_account_id' },
            defaults: { value: String(account.id) },
          });
        }
      }

      if (!identity) {
        identity = await AtprotoIdentity.create({
          id: crypto.randomUUID(),
          account_id: account.id,
          did,
        });
      }

      await identity.update({
        account_id: account.id,
        did,
        handle: resolved.handle || session?.handle || identity.handle || null,
        pds_url: resolved.pdsUrl || identity.pds_url || null,
        encrypted_session: pending ? encryptJson(pending) : identity.encrypted_session || null,
        scopes: atproto.atprotoScope(),
        claimed_at: identity.claimed_at || new Date(),
        last_verified_at: new Date(),
        revoked_at: null,
      });

      await regenerateSession(req);
      req.session.accountId = account.id;
      await ensureDefaultList(account.id);
      debug(`Atmosphere login for account ${account.id} (${did})`);
      res.redirect(safeReturnTo || '/');
    } catch (e) {
      debug(`ATProto callback failed: ${e.message}`);
      res.status(400).send('ATProto authorization failed');
    }
  }));

  // Keep a lightweight authenticated endpoint for debugging/smoke tests.
  apiRouter.post('/auth/atproto/smoke-test', requireAuth, limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const { AtprotoIdentity } = metaDb().models;
    const row = await AtprotoIdentity.findOne({
      where: { account_id: req.account.id },
      order: [['updatedAt', 'DESC']],
    });
    if (!row || row.revoked_at || !row.encrypted_session) {
      sendError(res, new ErrorWithStatus('No linked ATProto identity', 400));
      return;
    }

    const client = await atproto.getClient();
    let session;
    try {
      session = await client.restore(row.did);
    } catch (e) {
      debug(`ATProto restore failed for ${row.did}: ${e.message}`);
      res.status(400).json({ message: `ATProto session restore failed: ${e.message}` });
      return;
    }

    const now = new Date().toISOString();
    const day = now.slice(0, 10);
    async function xrpc(method, body) {
      const response = await session.fetchHandler(`/xrpc/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
      if (!response.ok) {
        const err = new Error(json?.message || json?.error || `XRPC ${method} failed (${response.status})`);
        err.status = response.status;
        err.details = json;
        throw err;
      }
      return json;
    }
    async function del(collection, uri) {
      const rkey = String(uri).split('/').pop();
      return xrpc('com.atproto.repo.deleteRecord', { repo: row.did, collection, rkey });
    }

    const created = {};
    try {
      created.list = await xrpc('com.atproto.repo.createRecord', {
        repo: row.did,
        collection: 'social.popfeed.feed.list',
        record: {
          $type: 'social.popfeed.feed.list',
          name: 'phase0-scope-test (safe to delete)',
          listType: 'default',
          ordered: false,
          createdAt: now,
        },
      });
      created.listItem = await xrpc('com.atproto.repo.createRecord', {
        repo: row.did,
        collection: 'social.popfeed.feed.listItem',
        record: {
          $type: 'social.popfeed.feed.listItem',
          identifiers: { tmdbId: '550', imdbId: 'tt0137523' },
          creativeWorkType: 'movie',
          title: 'Fight Club (scope test)',
          addedAt: now,
          listUri: created.list.uri,
          status: '#backlog',
          listType: 'default',
        },
      });
      created.log = await xrpc('com.atproto.repo.createRecord', {
        repo: row.did,
        collection: 'social.popfeed.feed.log',
        record: {
          $type: 'social.popfeed.feed.log',
          creativeWorkType: 'movie',
          identifiers: { tmdbId: '550', imdbId: 'tt0137523' },
          title: 'Fight Club (scope test)',
          experiencedOn: day,
          createdAt: now,
          historical: true,
          rating: 7,
        },
      });
    } finally {
      const deletions = {};
      const targets = [
        ['log', 'social.popfeed.feed.log'],
        ['listItem', 'social.popfeed.feed.listItem'],
        ['list', 'social.popfeed.feed.list'],
      ];
      await targets.reduce(async (prev, [name, collection]) => {
        await prev;
        const uri = created[name]?.uri;
        if (!uri) return;
        try {
          await del(collection, uri);
          deletions[name] = 'deleted';
        } catch (e) {
          deletions[name] = `delete failed: ${e.message}`;
        }
      }, Promise.resolve());
      created.deletions = deletions;
    }

    res.json({
      ok: true,
      did: row.did,
      created: {
        list: created.list?.uri,
        listItem: created.listItem?.uri,
        log: created.log?.uri,
      },
      deletions: created.deletions,
    });
  }));

  apiRouter.get('/auth/atproto/sync-status', requireAuth, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      res.json({ enabled: false, links: [] });
      return;
    }
    const AtRecordLink = req.models?.AtRecordLink;
    if (!AtRecordLink) {
      res.json({ enabled: true, links: [], message: 'AtRecordLink model not available' });
      return;
    }
    const links = await AtRecordLink.findAll({ order: [['updatedAt', 'DESC']] });
    const byCollection = {};
    links.forEach((link) => {
      const key = String(link.collection || 'unknown');
      byCollection[key] = (byCollection[key] || 0) + 1;
    });
    res.json({
      enabled: true,
      count: links.length,
      byCollection,
      links: links.map((l) => ({
        id: l.id,
        location: l.location,
        authorityDid: l.authorityDid,
        spaceType: l.spaceType,
        collection: l.collection,
        rkey: l.rkey,
        uri: l.uri,
        cid: l.cid,
        rev: l.rev,
        localTable: l.localTable,
        localId: l.localId,
        canonical: l.canonical,
        lastPushedAt: l.lastPushedAt,
        lastPulledAt: l.lastPulledAt,
        syncError: l.syncError,
        updatedAt: l.updatedAt,
      })),
    });
  }));
}

module.exports = mountAtprotoRoutes;
// eslint-disable-next-line no-underscore-dangle
module.exports._test = { toPublicIdentity, isSafeReturnTo };
