const crypto = require('crypto');
const debug = require('debug')('watchlist:atproto');
const { asyncHandler, sendError } = require('../route_helpers');
const ErrorWithStatus = require('../../ErrorWithStatus');
const { createRequireAuth } = require('../auth/require_auth');
const { perAccountLimiter } = require('../rate_limit');
const { metaDb } = require('../meta_db');
const atproto = require('../atproto/oauth');
const { encryptJson, decryptJson } = require('../atproto/crypto');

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

/**
 * ATProto/Popfeed identity routes (Phase A).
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

  apiRouter.get('/auth/atproto/status', requireAuth, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      res.json({
        enabled: false, linked: false, identity: null, pendingClaim: null,
      });
      return;
    }
    const { AtprotoIdentity, AtprotoOAuthClaim } = metaDb().models;
    const row = await AtprotoIdentity.findOne({
      where: { account_id: req.account.id },
      order: [['updatedAt', 'DESC']],
    });
    const pending = await AtprotoOAuthClaim.findOne({
      where: { account_id: req.account.id },
      order: [['updatedAt', 'DESC']],
    });
    res.json({
      enabled: true,
      linked: Boolean(row && !row.revoked_at),
      identity: toPublicIdentity(row),
      pendingClaim: pending && pending.expires_at.getTime() > Date.now() ? {
        did: pending.did,
        handle: pending.handle,
        pdsUrl: pending.pds_url,
        expiresAt: pending.expires_at,
      } : null,
    });
  }));

  apiRouter.post('/auth/atproto/disconnect', requireAuth, limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const { AtprotoIdentity } = metaDb().models;
    const row = await AtprotoIdentity.findOne({
      where: { account_id: req.account.id },
      order: [['updatedAt', 'DESC']],
    });
    if (!row) {
      res.json({ ok: true, disconnected: false });
      return;
    }
    await row.update({
      encrypted_session: null,
      revoked_at: new Date(),
    });
    debug(`Disconnected ATProto identity for account ${req.account.id}`);
    res.json({ ok: true, disconnected: true });
  }));

  // Phase 0.2/Phase A verification: create+delete throwaway Popfeed records using
  // the stored OAuth session. Safe to run; it cleans up after itself.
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
      const cause = e?.cause;
      // Safe diagnostics (field names only, no secret values).
      let diag;
      try {
        const stored = decryptJson(row.encrypted_session);
        diag = {
          topLevelKeys: stored && typeof stored === 'object' ? Object.keys(stored) : typeof stored,
          hasDpopJwk: Boolean(stored?.dpopJwk),
          dpopJwkType: typeof stored?.dpopJwk,
          dpopJwkKeys: stored?.dpopJwk && typeof stored.dpopJwk === 'object' ? Object.keys(stored.dpopJwk) : null,
          hasTokenSet: Boolean(stored?.tokenSet),
          tokenSetKeys: stored?.tokenSet && typeof stored.tokenSet === 'object' ? Object.keys(stored.tokenSet) : null,
        };
      } catch (diagErr) {
        diag = { diagError: diagErr.message };
      }
      res.status(400).json({
        message: `ATProto session restore failed: ${e.message}${cause?.message ? ` (${cause.message})` : ''}`,
        diag,
      });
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
          description: 'Temporary OAuth scope verification test',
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
      // Best-effort cleanup.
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

  // Phase A OAuth start (requires logged-in local account).
  apiRouter.post('/auth/atproto/start', requireAuth, limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const handle = String(req.body?.handle || '').trim();
    if (!handle) {
      sendError(res, new ErrorWithStatus('handle is required', 400));
      return;
    }
    try {
      const { url } = await atproto.startAuthorization(handle, { accountId: req.account.id });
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
      const accountId = Number(state?.accountId);
      if (!accountId) {
        sendError(res, new ErrorWithStatus('Invalid ATProto OAuth state', 400));
        return;
      }

      const {
        AtprotoIdentity, AppConfig, Account, AtprotoOAuthClaim,
      } = metaDb().models;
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

      const existingForAccount = await AtprotoIdentity.findOne({
        where: { account_id: accountId },
        order: [['updatedAt', 'DESC']],
      });
      if (existingForAccount && existingForAccount.did !== did && !existingForAccount.revoked_at) {
        sendError(res, new ErrorWithStatus('Account already has a linked ATProto identity', 409));
        return;
      }

      const pending = atproto.consumePendingSession(did);
      let resolved = { handle: null, pdsUrl: null };
      try {
        resolved = await atproto.resolveDidIdentity(did);
      } catch (e) {
        debug(`resolve identity failed for ${did}: ${e.message}`);
      }

      const isRefresh = Boolean(existingForDid && existingForDid.account_id === accountId)
        || Boolean(existingForAccount && existingForAccount.did === did);

      if (isRefresh) {
        const row = existingForDid || existingForAccount;
        const updates = {
          account_id: accountId,
          did,
          handle: resolved.handle || session?.handle || row.handle || null,
          pds_url: resolved.pdsUrl || row.pds_url || null,
          scopes: atproto.atprotoScope(),
          claimed_at: row.claimed_at || new Date(),
          last_verified_at: new Date(),
          revoked_at: null,
        };
        if (pending) updates.encrypted_session = encryptJson(pending);
        await row.update(updates);
        debug(`Refreshed ATProto DID ${did} for account ${accountId}`);
        res.redirect(`${atproto.appBaseUrl()}/?atproto=linked`);
        return;
      }

      // New link: require explicit confirmation (A3).
      const [claimGuard] = await AppConfig.findOrCreate({
        where: { key: 'atproto.claimed_account_id' },
        defaults: { value: String(accountId) },
      });
      if (String(claimGuard.value) !== String(accountId)) {
        sendError(res, new ErrorWithStatus('ATProto identity has already been claimed on this install', 409));
        return;
      }

      const encryptedSession = pending ? encryptJson(pending) : null;
      await AtprotoOAuthClaim.destroy({ where: { account_id: accountId } });
      await AtprotoOAuthClaim.create({
        id: crypto.randomUUID(),
        account_id: accountId,
        did,
        handle: resolved.handle || session?.handle || null,
        pds_url: resolved.pdsUrl || null,
        encrypted_session: encryptedSession,
        scopes: atproto.atprotoScope(),
        expires_at: new Date(Date.now() + 15 * 60 * 1000),
      });
      debug(`Created pending ATProto claim for account ${accountId} (${did})`);
      res.redirect(`${atproto.appBaseUrl()}/?atproto=confirm`);
    } catch (e) {
      debug(`ATProto callback failed: ${e.message}`);
      res.status(400).send('ATProto authorization failed');
    }
  }));

  apiRouter.post('/auth/atproto/claim/confirm', requireAuth, limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const { AtprotoOAuthClaim, AtprotoIdentity, AppConfig } = metaDb().models;
    const claim = await AtprotoOAuthClaim.findOne({
      where: { account_id: req.account.id },
      order: [['updatedAt', 'DESC']],
    });
    if (!claim) {
      sendError(res, new ErrorWithStatus('No pending ATProto claim', 404));
      return;
    }
    if (claim.expires_at.getTime() <= Date.now()) {
      await claim.destroy().catch(() => {});
      sendError(res, new ErrorWithStatus('ATProto claim expired', 400));
      return;
    }

    const existingForDid = await AtprotoIdentity.findOne({ where: { did: claim.did } });
    if (existingForDid && existingForDid.account_id !== req.account.id) {
      await claim.destroy().catch(() => {});
      sendError(res, new ErrorWithStatus('This DID is already linked to a different account', 409));
      return;
    }

    const [claimGuard] = await AppConfig.findOrCreate({
      where: { key: 'atproto.claimed_account_id' },
      defaults: { value: String(req.account.id) },
    });
    if (String(claimGuard.value) !== String(req.account.id)) {
      sendError(res, new ErrorWithStatus('ATProto identity has already been claimed on this install', 409));
      return;
    }

    const row = existingForDid || await AtprotoIdentity.create({
      id: crypto.randomUUID(),
      account_id: req.account.id,
      did: claim.did,
    });
    await row.update({
      account_id: req.account.id,
      did: claim.did,
      handle: claim.handle || row.handle || null,
      pds_url: claim.pds_url || row.pds_url || null,
      encrypted_session: claim.encrypted_session || row.encrypted_session || null,
      scopes: claim.scopes || atproto.atprotoScope(),
      claimed_at: row.claimed_at || new Date(),
      last_verified_at: new Date(),
      revoked_at: null,
    });
    await claim.destroy();
    debug(`Confirmed ATProto claim for account ${req.account.id} (${claim.did})`);
    res.json({ ok: true, linked: true, identity: toPublicIdentity(row) });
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

  apiRouter.post('/auth/atproto/claim/cancel', requireAuth, limiter, asyncHandler(async (req, res) => {
    if (!atproto.atprotoEnabled()) {
      sendError(res, new ErrorWithStatus('ATProto integration is not enabled', 404));
      return;
    }
    const { AtprotoOAuthClaim } = metaDb().models;
    const destroyed = await AtprotoOAuthClaim.destroy({ where: { account_id: req.account.id } });
    res.json({ ok: true, cancelled: destroyed > 0 });
  }));
}

module.exports = mountAtprotoRoutes;
// eslint-disable-next-line no-underscore-dangle
module.exports._test = { toPublicIdentity };
