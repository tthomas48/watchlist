const crypto = require('crypto');
const debug = require('debug')('watchlist:votes');
const { buildWatchlistWhere } = require('./watchlist_filters');
const {
  serializeRecommenderCamel,
  recommendersInclude,
} = require('./people_service');
const { sha256Hex } = require('./auth/account_tokens');

const SESSION_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const DISPLAY_NAME_MAX = 64;

const STATUS = {
  LOBBY: 'lobby',
  ACTIVE: 'active',
  FINAL: 'final',
  COMPLETE: 'complete',
  CANCELLED: 'cancelled',
};

const PHASE = {
  ROUND1: 'round1',
  ROUND2: 'round2',
};

function generateSessionCode(length = 6) {
  let code = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) {
    code += SESSION_CODE_CHARS[bytes[i] % SESSION_CODE_CHARS.length];
  }
  return code;
}

function buildJoinUrl(code) {
  const base = (process.env.APP_URL || process.env.OAUTH_HOST || '').replace(/\/$/, '');
  return `${base}/vote/${code}`;
}

/**
 * Per-session participant secret (phase 4 §6): join mints it, start/vote
 * must present it. Only its sha256 is stored — same pattern as
 * EmailTokens and ApiTokens.
 * @returns {string}
 */
function generateParticipantToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Per-session write serialization (phase 4 §6): castVote →
 * maybeAdvanceSession is a read-modify-write; two concurrent final votes
 * could otherwise both see the tally complete and both advance
 * (double-advance, duplicated finalists). Module-level because the
 * routes construct a fresh service per request — the lock must outlive
 * them. In-process by design (single-instance assumption,
 * docs/multitenant/OVERVIEW.md non-goals).
 * @type {Map<string, { tail: Promise, waiters: number }>}
 */
const SESSION_WRITE_LOCKS = new Map();

/**
 * Serialize mutations of one vote session; queued work runs strictly in
 * the order it arrived. A rejected fn never wedges the queue (the gate
 * releases in `finally`), and the entry is dropped once the last waiter
 * settles so idle sessions don't accumulate entries.
 * @template T
 * @param {string} sessionId
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function serializeSessionWrite(sessionId, fn) {
  let entry = SESSION_WRITE_LOCKS.get(sessionId);
  if (!entry) {
    entry = { tail: Promise.resolve(), waiters: 0 };
    SESSION_WRITE_LOCKS.set(sessionId, entry);
  }
  entry.waiters += 1;
  const prev = entry.tail;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  // The next waiter chains on our gate, not on fn, so a rejection here
  // cannot poison the chain.
  entry.tail = prev.then(() => gate);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    entry.waiters -= 1;
    if (entry.waiters === 0) {
      SESSION_WRITE_LOCKS.delete(sessionId);
    }
  }
}

function parseJsonIds(value) {
  if (Array.isArray(value)) {
    return value.map((id) => Number(id));
  }
  return [];
}

function remainingPoolIds(session) {
  const pool = parseJsonIds(session.pool_ids);
  const excluded = new Set(parseJsonIds(session.excluded_ids));
  const finalists = new Set(parseJsonIds(session.finalist_ids));
  const current = session.current_watchable_id;
  return pool.filter((id) => !excluded.has(id) && !finalists.has(id) && id !== current);
}

function pickRandomId(ids) {
  if (!ids.length) {
    return null;
  }
  const idx = crypto.randomInt(0, ids.length);
  return ids[idx];
}

function tallyRound1Votes(casts, participantCount) {
  if (casts.length < participantCount || participantCount === 0) {
    return { ready: false };
  }
  const wants = casts.filter((c) => c.vote === 'want').length;
  const rejects = casts.filter((c) => c.vote === 'reject').length;
  if (wants + rejects < participantCount) {
    return { ready: false };
  }
  return {
    ready: true,
    unanimousWant: rejects === 0 && wants === participantCount,
  };
}

function pickPluralityWinner(casts, finalistIds) {
  const counts = new Map();
  finalistIds.forEach((id) => counts.set(id, 0));
  casts.forEach((c) => {
    if (c.vote === 'pick' && counts.has(c.watchable_id)) {
      counts.set(c.watchable_id, counts.get(c.watchable_id) + 1);
    }
  });
  let max = 0;
  const tied = [];
  counts.forEach((count, id) => {
    if (count > max) {
      max = count;
      tied.length = 0;
      tied.push(id);
    } else if (count === max && count > 0) {
      tied.push(id);
    }
  });
  if (!tied.length) {
    return finalistIds.length ? pickRandomId(finalistIds) : null;
  }
  return pickRandomId(tied);
}

function visibleWatchablesWhere(listId, filters = {}) {
  return buildWatchlistWhere({
    listId,
    showHidden: false,
    genre: filters.genre ?? null,
    mood: filters.mood ?? null,
    decade: filters.decade ?? null,
    media_type: filters.media_type ?? null,
    q: filters.q ?? null,
    personId: filters.personId ?? null,
    video_store: filters.video_store === true || filters.videoStore === true,
  });
}

function sessionAllowsWatchable(session, watchableId) {
  const id = Number(watchableId);
  if (Number.isNaN(id)) {
    return false;
  }
  if (session.current_watchable_id === id) {
    return true;
  }
  if (session.winner_watchable_id === id) {
    return true;
  }
  const poolIds = [
    ...parseJsonIds(session.pool_ids),
    ...parseJsonIds(session.finalist_ids),
    ...parseJsonIds(session.excluded_ids),
  ];
  return poolIds.includes(id);
}

function serializeWatchable(w, sessionCode) {
  if (!w) {
    return null;
  }
  const imageUrl = sessionCode
    ? `/api/vote-sessions/${sessionCode}/img/${w.id}`
    : `/api/img/${w.id}`;
  const recommendersRaw = w.recommenders || [];
  return {
    id: w.id,
    title: w.title,
    imageUrl,
    overview: w.overview || null,
    year: w.year ?? null,
    rogerebertUrl: w.rogerebert_url || null,
    trailerUrl: w.trailer_url || null,
    webUrl: w.web_url || null,
    recommenders: recommendersRaw.map(serializeRecommenderCamel),
  };
}

class VoteSessionService {
  constructor({ models }) {
    this.models = models;
  }

  async expireIfNeeded(session) {
    if (!session) {
      return null;
    }
    if (session.status === STATUS.COMPLETE || session.status === STATUS.CANCELLED) {
      return session;
    }
    if (session.expires_at && new Date(session.expires_at) < new Date()) {
      // Status writes go through the same per-session lock as votes
      // (phase 4 §6): a cancel racing an in-flight castVote must land
      // either before its under-lock re-read (which then rejects) or
      // after its advance — never overwritten by it.
      await serializeSessionWrite(session.id, async () => {
        await session.update({ status: STATUS.CANCELLED });
      });
      // Sweep the control-plane code row too (phase 4 §2): an expired
      // session's join code stops resolving immediately instead of
      // lingering for its index TTL. Completed sessions keep theirs —
      // participants poll the read route to see the winner.
      try {
        // Lazy require: the meta DB is a separate control-plane
        // connection, and service unit tests run on bare tenant models.
        // eslint-disable-next-line global-require
        const { metaDb } = require('./meta_db');
        await metaDb().models.VoteCodeIndex.destroy({ where: { code: session.code } });
      } catch (e) {
        debug(`vote code index cleanup failed for ${session.code}: ${e.message}`);
      }
    }
    return session;
  }

  async findByCode(code) {
    const session = await this.models.VoteSession.findOne({ where: { code } });
    return this.expireIfNeeded(session);
  }

  async createSession({
    listId, serviceType = 'adb-googletv',
    genre = null, mood = null, decade = null, media_type: mediaType = null, q = null,
    personId = null,
    video_store: videoStore = false,
    use_list_filters: useListFilters = false,
  }) {
    // Always apply video_store (default playable-only). Facets only when use_list_filters.
    const filters = useListFilters
      ? {
        genre, mood, decade, media_type: mediaType, q, personId, video_store: videoStore,
      }
      : { video_store: videoStore };
    const watchables = await this.models.Watchable.findAll({
      where: visibleWatchablesWhere(listId, filters),
    });
    const poolIds = watchables.map((w) => w.id);
    if (!poolIds.length) {
      const hasFacets = Boolean(
        genre || mood || decade != null || mediaType || q || personId != null,
      );
      const err = new Error(
        useListFilters && hasFacets
          ? 'No watchables match the selected filters for voting'
          : 'No watchables available for voting on this list',
      );
      err.status = 400;
      throw err;
    }
    let code;
    let existing;
    do {
      code = generateSessionCode();
      // eslint-disable-next-line no-await-in-loop
      existing = await this.models.VoteSession.findOne({ where: { code } });
    } while (existing);

    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const session = await this.models.VoteSession.create({
      code,
      list_id: Number(listId),
      status: STATUS.LOBBY,
      phase: null,
      service_type: serviceType,
      current_watchable_id: null,
      finalist_ids: [],
      excluded_ids: [],
      pool_ids: poolIds,
      winner_watchable_id: null,
      expires_at: expiresAt,
    });
    return session;
  }

  async joinSession(code, displayName) {
    const session = await this.findByCode(code);
    if (!session) {
      const err = new Error('Session not found');
      err.status = 404;
      throw err;
    }
    const name = String(displayName || '').trim();
    if (!name) {
      const err = new Error('displayName is required');
      err.status = 400;
      throw err;
    }
    // Unauthenticated input: cap it (phase 4 §2).
    const participantToken = generateParticipantToken();
    // Under the write lock: a join that raced a concurrent start must
    // not slip a participant into an already-active session (the
    // all-must-vote tally would then never complete).
    return serializeSessionWrite(session.id, async () => {
      const fresh = await this.models.VoteSession.findByPk(session.id);
      if (!fresh) {
        const err = new Error('Session not found');
        err.status = 404;
        throw err;
      }
      if (fresh.status !== STATUS.LOBBY) {
        const err = new Error('Session is no longer accepting participants');
        err.status = 400;
        throw err;
      }
      const participant = await this.models.VoteParticipant.create({
        vote_session_id: fresh.id,
        display_name: name.slice(0, DISPLAY_NAME_MAX),
        joined_at: new Date(),
        token_hash: sha256Hex(participantToken),
      });
      return { participant, session: fresh, participantToken };
    });
  }

  /**
   * Validate a participant's per-session secret (phase 4 §6): any code
   * holder can see participant ids, so the id alone must never be enough
   * to vote as someone else. The check is a hashed DB lookup — no JS
   * comparison of user-controlled secrets.
   * @param {object} session
   * @param {string} participantId
   * @param {string} participantToken
   * @returns {Promise<object>} participant row
   */
  async resolveParticipant(session, participantId, participantToken) {
    const participant = await this.models.VoteParticipant.findOne({
      where: { id: participantId, vote_session_id: session.id },
    });
    if (
      !participant
      || !participant.token_hash
      || participant.token_hash !== sha256Hex(String(participantToken || ''))
    ) {
      const err = new Error('Invalid participant credentials');
      err.status = 403;
      throw err;
    }
    return participant;
  }

  async startSession(session) {
    // Fast-fail on the caller's instance before queuing behind the lock.
    if (session.status !== STATUS.LOBBY) {
      const err = new Error('Session has already started');
      err.status = 400;
      throw err;
    }
    return serializeSessionWrite(session.id, async () => {
      // Re-read under the lock: the caller's instance may predate
      // another participant's start (phase 4 §6 race).
      const fresh = await this.models.VoteSession.findByPk(session.id);
      if (!fresh) {
        const err = new Error('Session not found');
        err.status = 404;
        throw err;
      }
      if (fresh.status !== STATUS.LOBBY) {
        const err = new Error('Session has already started');
        err.status = 400;
        throw err;
      }
      const participants = await this.models.VoteParticipant.findAll({
        where: { vote_session_id: fresh.id },
      });
      if (!participants.length) {
        const err = new Error('At least one participant is required to start');
        err.status = 400;
        throw err;
      }
      const remaining = remainingPoolIds(fresh);
      const nextId = pickRandomId(remaining);
      if (!nextId) {
        const err = new Error('No candidates available');
        err.status = 400;
        throw err;
      }
      await fresh.update({
        status: STATUS.ACTIVE,
        phase: PHASE.ROUND1,
        current_watchable_id: nextId,
      });
      return fresh.reload();
    });
  }

  async cancelSession(session) {
    // Under the write lock so a cancel racing an in-flight vote can
    // never be resurrected by the vote's advance write (phase 4 §6).
    return serializeSessionWrite(session.id, async () => {
      const fresh = await this.models.VoteSession.findByPk(session.id);
      if (!fresh) {
        const err = new Error('Session not found');
        err.status = 404;
        throw err;
      }
      if (fresh.status === STATUS.COMPLETE) {
        const err = new Error('Cannot cancel a completed session');
        err.status = 400;
        throw err;
      }
      await fresh.update({ status: STATUS.CANCELLED });
      return fresh.reload();
    });
  }

  async castVote(session, {
    participantId, participantToken, vote, watchableId,
  }) {
    // Read-only membership check; participant rows are immutable after
    // join, so it does not need the write lock.
    await this.resolveParticipant(session, participantId, participantToken);
    return serializeSessionWrite(session.id, async () => {
      // Re-read under the lock: the caller's instance may predate
      // another participant's advancing write, and voting on a stale
      // current_watchable_id is exactly the double-advance bug phase 4
      // exists to close.
      const fresh = await this.models.VoteSession.findByPk(session.id);
      if (!fresh) {
        const err = new Error('Session not found');
        err.status = 404;
        throw err;
      }
      if (fresh.status === STATUS.LOBBY) {
        const err = new Error('Session has not started');
        err.status = 400;
        throw err;
      }
      if (fresh.status === STATUS.COMPLETE || fresh.status === STATUS.CANCELLED) {
        const err = new Error('Session is finished');
        err.status = 400;
        throw err;
      }

      const { phase } = fresh;
      let targetWatchableId = watchableId;

      if (phase === PHASE.ROUND1) {
        if (vote !== 'want' && vote !== 'reject') {
          const err = new Error('Round 1 vote must be want or reject');
          err.status = 400;
          throw err;
        }
        targetWatchableId = fresh.current_watchable_id;
        if (!targetWatchableId) {
          const err = new Error('No candidate is being voted on');
          err.status = 400;
          throw err;
        }
      } else if (phase === PHASE.ROUND2) {
        if (vote !== 'pick') {
          const err = new Error('Round 2 vote must be pick');
          err.status = 400;
          throw err;
        }
        const finalists = parseJsonIds(fresh.finalist_ids);
        if (!finalists.includes(Number(targetWatchableId))) {
          const err = new Error('Invalid finalist selection');
          err.status = 400;
          throw err;
        }
      } else {
        const err = new Error('Invalid session phase');
        err.status = 400;
        throw err;
      }

      const [cast, created] = await this.models.VoteCast.findOrCreate({
        where: {
          vote_session_id: fresh.id,
          participant_id: participantId,
          phase,
          watchable_id: targetWatchableId,
        },
        defaults: {
          vote,
        },
      });
      if (!created) {
        await cast.update({ vote });
      }

      await this.maybeAdvanceSession(fresh);
      return fresh.reload();
    });
  }

  async maybeAdvanceSession(session) {
    const participants = await this.models.VoteParticipant.findAll({
      where: { vote_session_id: session.id },
    });
    const participantCount = participants.length;

    if (session.phase === PHASE.ROUND1 && session.current_watchable_id) {
      const casts = await this.models.VoteCast.findAll({
        where: {
          vote_session_id: session.id,
          phase: PHASE.ROUND1,
          watchable_id: session.current_watchable_id,
        },
      });
      const tally = tallyRound1Votes(casts, participantCount);
      if (!tally.ready) {
        return session;
      }

      const finalists = parseJsonIds(session.finalist_ids);
      const excluded = parseJsonIds(session.excluded_ids);
      const currentId = session.current_watchable_id;

      if (tally.unanimousWant) {
        finalists.push(currentId);
      } else {
        excluded.push(currentId);
      }

      const updates = {
        current_watchable_id: null,
        finalist_ids: finalists,
        excluded_ids: excluded,
      };

      if (finalists.length >= 3) {
        updates.status = STATUS.FINAL;
        updates.phase = PHASE.ROUND2;
        return session.update(updates);
      }

      const remaining = remainingPoolIds({ ...session.get(), finalist_ids: finalists, excluded_ids: excluded });
      if (!remaining.length) {
        updates.status = STATUS.FINAL;
        updates.phase = PHASE.ROUND2;
        return session.update(updates);
      }

      updates.current_watchable_id = pickRandomId(remaining);
      return session.update(updates);
    }

    if (session.phase === PHASE.ROUND2) {
      const finalists = parseJsonIds(session.finalist_ids);
      const casts = await this.models.VoteCast.findAll({
        where: {
          vote_session_id: session.id,
          phase: PHASE.ROUND2,
        },
      });
      const picks = casts.filter((c) => c.vote === 'pick');
      if (picks.length < participantCount) {
        return session;
      }
      const winnerId = pickPluralityWinner(casts, finalists);
      return session.update({
        status: STATUS.COMPLETE,
        phase: PHASE.ROUND2,
        winner_watchable_id: winnerId,
        current_watchable_id: null,
      });
    }

    return session;
  }

  async buildSessionResponse(session) {
    const participants = await this.models.VoteParticipant.findAll({
      where: { vote_session_id: session.id },
      order: [['joined_at', 'ASC']],
    });

    const peopleInclude = this.models.Person
      ? [recommendersInclude(this.models)]
      : [];

    let currentCandidate = null;
    if (session.current_watchable_id) {
      const w = await this.models.Watchable.findByPk(session.current_watchable_id, {
        include: peopleInclude,
      });
      currentCandidate = serializeWatchable(w, session.code);
    }

    const finalistIds = parseJsonIds(session.finalist_ids);
    const finalists = finalistIds.length
      ? await this.models.Watchable.findAll({
        where: { id: finalistIds },
        include: peopleInclude,
      })
      : [];
    const finalistById = new Map(finalists.map((w) => [w.id, w]));
    const serializedFinalists = finalistIds
      .map((id) => serializeWatchable(finalistById.get(id), session.code))
      .filter(Boolean);

    let winner = null;
    if (session.winner_watchable_id) {
      const w = await this.models.Watchable.findByPk(session.winner_watchable_id, {
        include: peopleInclude,
      });
      winner = serializeWatchable(w, session.code);
    }

    let voteProgress = { submitted: 0, required: participants.length };
    if (session.phase === PHASE.ROUND1 && session.current_watchable_id) {
      const casts = await this.models.VoteCast.findAll({
        where: {
          vote_session_id: session.id,
          phase: PHASE.ROUND1,
          watchable_id: session.current_watchable_id,
        },
      });
      voteProgress = { submitted: casts.length, required: participants.length };
    } else if (session.phase === PHASE.ROUND2) {
      const casts = await this.models.VoteCast.findAll({
        where: {
          vote_session_id: session.id,
          phase: PHASE.ROUND2,
          vote: 'pick',
        },
      });
      voteProgress = { submitted: casts.length, required: participants.length };
    }

    return {
      id: session.id,
      code: session.code,
      joinUrl: buildJoinUrl(session.code),
      status: session.status,
      phase: session.phase,
      serviceType: session.service_type,
      participants: participants.map((p) => ({
        id: p.id,
        displayName: p.display_name,
      })),
      currentCandidate,
      finalists: serializedFinalists,
      voteProgress,
      winner,
    };
  }
}

module.exports = {
  VoteSessionService,
  generateSessionCode,
  generateParticipantToken,
  serializeSessionWrite,
  buildJoinUrl,
  remainingPoolIds,
  pickRandomId,
  tallyRound1Votes,
  pickPluralityWinner,
  serializeWatchable,
  sessionAllowsWatchable,
  visibleWatchablesWhere,
  STATUS,
  PHASE,
};
