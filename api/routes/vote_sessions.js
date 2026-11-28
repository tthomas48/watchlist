const { createRequireAuth } = require('../auth/require_auth');
const { metaDb } = require('../meta_db');
const { tenantManager } = require('../tenants/manager');
const { VoteSessionService, sessionAllowsWatchable } = require('../vote_session_service');
const { asyncHandler, sendError } = require('../route_helpers');
const { serveWatchablePoster } = require('../poster_serve');
const { parseBoolFlag } = require('../watchlist_filters');
const { perIpLimiter } = require('../rate_limit');

/**
 * Vote sessions live in the host account's tenant DB. Authenticated routes
 * carry req.tenant; the open-join routes resolve the host through the
 * control-plane VoteCodeIndex (code → account). Code lookup is an
 * indexed DB equality (like every other secret here — hashed tokens,
 * PK codes), so no user-controlled value is ever compared in JS.
 */
async function resolveVoteTenant(req) {
  if (req.tenant) {
    return { models: req.tenant.models, accountId: req.account.id };
  }
  const code = String(req.params.code || '');
  const row = await metaDb().models.VoteCodeIndex.findOne({ where: { code } });
  if (!row) {
    return null;
  }
  if (new Date(row.expires_at) < new Date()) {
    // Sweep-on-access for expired index rows (phase 4 §2).
    await row.destroy();
    return null;
  }
  // Disabled hosts are invisible on the open surface: their codes stop
  // resolving exactly like unknown codes (phase 4 §2).
  const host = await metaDb().models.Account.findByPk(row.account_id);
  if (!host || host.status !== 'active') {
    return null;
  }
  const handle = await tenantManager().forAccount(row.account_id);
  return { models: handle.models, accountId: row.account_id };
}

function mountVoteSessionRoutes(apiRouter, deps) {
  const {
    authProvider,
    // App-level Trakt client (phase 3): poster backfills on open-join
    // routes use the shared identity, never a per-user token.
    traktClient = null,
    playWatchable,
  } = deps;
  const requireAuth = createRequireAuth(authProvider);

  // Open vote surface (phase 4 §1): mutations are tight; session reads
  // carry the 5s polling cadence of the host/phone clients (a party
  // shares one NAT IP), posters get their own bucket.
  const voteReadLimiter = perIpLimiter('VOTE_READ_IP');
  const voteImgLimiter = perIpLimiter('VOTE_IMG_IP');
  const voteMutateLimiter = perIpLimiter('VOTE_MUTATE_IP');

  const getService = async (req) => {
    const tenant = await resolveVoteTenant(req);
    if (!tenant) {
      return null;
    }
    return {
      service: new VoteSessionService({ models: tenant.models }),
      accountId: tenant.accountId,
    };
  };

  apiRouter.post(
    '/vote-sessions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const reqBody = req.body || {};
      const {
        list_id: listId,
        service_type: serviceType,
        genre,
        mood,
        decade,
        media_type: mediaType,
        q,
        personId,
        video_store: videoStoreSnake,
        videoStore: videoStoreCamel,
        use_list_filters: useListFilters,
      } = reqBody;
      const parsedListId = Number(listId);
      if (!Number.isFinite(parsedListId) || parsedListId < 1) {
        res.status(400).json({ message: 'list_id is required' });
        return;
      }
      const list = await req.tenant.models.List.findByPk(parsedListId);
      if (!list) {
        res.status(404).json({ message: 'list not found' });
        return;
      }
      let parsedPersonId = null;
      if (personId != null && personId !== '') {
        const n = Number(personId);
        if (Number.isFinite(n) && n > 0) {
          parsedPersonId = Math.trunc(n);
        }
      }
      const videoStoreRaw = videoStoreSnake != null ? videoStoreSnake : videoStoreCamel;
      const service = new VoteSessionService({ models: req.tenant.models });
      const session = await service.createSession({
        listId: parsedListId,
        serviceType: serviceType || 'adb-googletv',
        genre: genre || null,
        mood: mood || null,
        decade: decade != null && decade !== '' ? Number(decade) : null,
        media_type: mediaType || null,
        q: q || null,
        personId: parsedPersonId,
        video_store: parseBoolFlag(videoStoreRaw),
        use_list_filters: Boolean(useListFilters),
      });
      // Index the code in the control plane so open joins can find the host.
      // Create only — never destroy an existing row: a unique violation means
      // another account owns this code, so cancel and let the host retry
      // rather than steal their index entry.
      const { models: metaModels } = metaDb();
      try {
        await metaModels.VoteCodeIndex.create({
          code: session.code,
          account_id: req.account.id,
          vote_session_id: session.id,
          expires_at: session.expires_at,
        });
      } catch (e) {
        if (e?.name === 'SequelizeUniqueConstraintError') {
          await session.update({ status: 'cancelled' });
          res.status(503).json({ message: 'vote code collision, please try again' });
          return;
        }
        throw e;
      }
      const sessionBody = await service.buildSessionResponse(session);
      res.json({
        id: session.id,
        code: session.code,
        joinUrl: sessionBody.joinUrl,
      });
    }),
  );

  apiRouter.get(
    '/vote-sessions/:code',
    voteReadLimiter,
    asyncHandler(async (req, res) => {
      const resolved = await getService(req);
      if (!resolved) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const session = await resolved.service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      res.json(await resolved.service.buildSessionResponse(session));
    }),
  );

  apiRouter.get(
    '/vote-sessions/:code/img/:watchableId',
    voteImgLimiter,
    asyncHandler(async (req, res) => {
      const resolved = await getService(req);
      if (!resolved) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const { service, accountId } = resolved;
      const session = await service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      if (!sessionAllowsWatchable(session, req.params.watchableId)) {
        res.status(403).json({ message: 'Watchable not in this session' });
        return;
      }
      await serveWatchablePoster(res, {
        models: service.models,
        watchableId: req.params.watchableId,
        traktClient,
        accountId,
      });
    }),
  );

  apiRouter.post(
    '/vote-sessions/:code/join',
    voteMutateLimiter,
    asyncHandler(async (req, res) => {
      const resolved = await getService(req);
      if (!resolved) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      try {
        const { displayName } = req.body || {};
        const { participant, session, participantToken } = await resolved.service.joinSession(
          req.params.code,
          displayName,
        );
        res.json({
          participantId: participant.id,
          // Per-participant secret (phase 4 §6): presented alongside
          // participantId on start/vote, so a code holder cannot vote
          // as someone else. Returned once, never stored client-side
          // beyond the voting page's sessionStorage.
          participantToken,
          session: await resolved.service.buildSessionResponse(session),
        });
      } catch (e) {
        sendError(res, e, 500);
      }
    }),
  );

  apiRouter.post(
    '/vote-sessions/:code/start',
    voteMutateLimiter,
    asyncHandler(async (req, res) => {
      const resolved = await getService(req);
      if (!resolved) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const { service } = resolved;
      const session = await service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const { participantId, participantToken } = req.body || {};
      if (!participantId || !participantToken) {
        res.status(400).json({ message: 'participantId and participantToken are required' });
        return;
      }
      try {
        await service.resolveParticipant(session, participantId, participantToken);
        const updated = await service.startSession(session);
        res.json(await service.buildSessionResponse(updated));
      } catch (e) {
        sendError(res, e, 500);
      }
    }),
  );

  apiRouter.post(
    '/vote-sessions/:code/vote',
    voteMutateLimiter,
    asyncHandler(async (req, res) => {
      const resolved = await getService(req);
      if (!resolved) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const { service } = resolved;
      const session = await service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      const {
        participantId, participantToken, vote, watchableId,
      } = req.body || {};
      if (!participantId || !participantToken || !vote) {
        res.status(400).json({ message: 'participantId, participantToken and vote are required' });
        return;
      }
      try {
        const updated = await service.castVote(session, {
          participantId,
          participantToken,
          vote,
          watchableId: watchableId != null ? Number(watchableId) : undefined,
        });
        res.json(await service.buildSessionResponse(updated));
      } catch (e) {
        sendError(res, e, 500);
      }
    }),
  );

  apiRouter.post(
    '/vote-sessions/:code/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      const service = new VoteSessionService({ models: req.tenant.models });
      const session = await service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      try {
        const updated = await service.cancelSession(session);
        // The caller's own tenant DB hosts this session, so the caller is
        // the host — release the control-plane code entry.
        const { models: metaModels } = metaDb();
        await metaModels.VoteCodeIndex.destroy({ where: { code: session.code } });
        res.json(await service.buildSessionResponse(updated));
      } catch (e) {
        sendError(res, e, 500);
      }
    }),
  );

  apiRouter.post(
    '/vote-sessions/:code/play-winner',
    requireAuth,
    asyncHandler(async (req, res) => {
      const service = new VoteSessionService({ models: req.tenant.models });
      const session = await service.findByCode(req.params.code);
      if (!session) {
        res.status(404).json({ message: 'Session not found' });
        return;
      }
      if (session.status !== 'complete' || !session.winner_watchable_id) {
        res.status(400).json({ message: 'Session has no winner yet' });
        return;
      }
      const watchable = await req.tenant.models.Watchable.findByPk(session.winner_watchable_id);
      if (!watchable?.web_url) {
        res.status(400).json({ message: `No playable URL for ${watchable?.title || 'winner'}` });
        return;
      }
      const result = await playWatchable(req, session.service_type, watchable);
      res.json(result);
    }),
  );
}

module.exports = mountVoteSessionRoutes;
