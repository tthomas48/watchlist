// global test, expect, describe, it
const { Op } = require('sequelize');
const {
  remainingPoolIds,
  tallyRound1Votes,
  pickPluralityWinner,
  pickRandomId,
  generateSessionCode,
  generateParticipantToken,
  serializeSessionWrite,
  VoteSessionService,
  serializeWatchable,
  sessionAllowsWatchable,
  visibleWatchablesWhere,
} = require('./vote_session_service');
const { sha256Hex } = require('./auth/account_tokens');

describe('vote_session_service helpers', () => {
  it('generateSessionCode produces requested length', () => {
    expect(generateSessionCode(6)).toHaveLength(6);
  });

  it('remainingPoolIds excludes finalists and excluded', () => {
    const session = {
      pool_ids: [1, 2, 3, 4],
      excluded_ids: [2],
      finalist_ids: [3],
      current_watchable_id: 4,
    };
    expect(remainingPoolIds(session)).toEqual([1]);
  });

  it('tallyRound1Votes requires all participants', () => {
    expect(tallyRound1Votes([], 2)).toEqual({ ready: false });
    expect(tallyRound1Votes([{ vote: 'want' }], 2)).toEqual({ ready: false });
    expect(tallyRound1Votes([{ vote: 'want' }, { vote: 'want' }], 2)).toEqual({
      ready: true,
      unanimousWant: true,
    });
    expect(tallyRound1Votes([{ vote: 'want' }, { vote: 'reject' }], 2)).toEqual({
      ready: true,
      unanimousWant: false,
    });
  });

  it('pickPluralityWinner picks highest count', () => {
    const casts = [
      { vote: 'pick', watchable_id: 10 },
      { vote: 'pick', watchable_id: 10 },
      { vote: 'pick', watchable_id: 20 },
    ];
    expect(pickPluralityWinner(casts, [10, 20])).toBe(10);
  });

  it('pickRandomId returns null for empty', () => {
    expect(pickRandomId([])).toBeNull();
  });

  it('sessionAllowsWatchable permits pool and session watchables only', () => {
    const session = {
      pool_ids: [1, 2, 3],
      finalist_ids: [4],
      excluded_ids: [5],
      current_watchable_id: 6,
      winner_watchable_id: 7,
    };
    expect(sessionAllowsWatchable(session, 1)).toBe(true);
    expect(sessionAllowsWatchable(session, 4)).toBe(true);
    expect(sessionAllowsWatchable(session, 5)).toBe(true);
    expect(sessionAllowsWatchable(session, 6)).toBe(true);
    expect(sessionAllowsWatchable(session, 7)).toBe(true);
    expect(sessionAllowsWatchable(session, 99)).toBe(false);
  });

  it('serializeWatchable uses vote-scoped image URLs when session code provided', () => {
    const watchable = {
      id: 42,
      title: 'Test',
      overview: null,
      year: null,
      rogerebert_url: null,
      web_url: null,
    };
    expect(serializeWatchable(watchable, 'ABC123').imageUrl)
      .toBe('/api/vote-sessions/ABC123/img/42');
    expect(serializeWatchable(watchable).imageUrl).toBe('/api/img/42');
  });

  it('serializeWatchable includes year when present and null when missing', () => {
    expect(serializeWatchable({
      id: 1,
      title: 'With Year',
      year: 2019,
      overview: null,
      rogerebert_url: null,
      web_url: null,
    }).year).toBe(2019);
    expect(serializeWatchable({
      id: 2,
      title: 'No Year',
      overview: null,
      rogerebert_url: null,
      web_url: null,
    }).year).toBeNull();
  });

  it('serializeWatchable includes trailerUrl when present and null when missing', () => {
    expect(serializeWatchable({
      id: 1,
      title: 'With Trailer',
      year: null,
      overview: null,
      rogerebert_url: null,
      trailer_url: 'https://youtu.be/abc',
      web_url: null,
    }).trailerUrl).toBe('https://youtu.be/abc');
    expect(serializeWatchable({
      id: 2,
      title: 'No Trailer',
      year: null,
      overview: null,
      rogerebert_url: null,
      web_url: null,
    }).trailerUrl).toBeNull();
  });

  it('serializeWatchable includes camelCase recommenders', () => {
    expect(serializeWatchable({
      id: 1,
      title: 'T',
      recommenders: [{ id: 9, name: 'Sam', avatar: 'https://example.com/s.jpg' }],
    }).recommenders).toEqual([
      { id: 9, name: 'Sam', avatarUrl: 'https://example.com/s.jpg' },
    ]);
    expect(serializeWatchable({ id: 1, title: 'T' }).recommenders).toEqual([]);
  });
});

describe('visibleWatchablesWhere', () => {
  it('includes non-hidden and null hidden watchables', () => {
    const where = visibleWatchablesWhere(123);
    expect(where[Op.and]).toEqual(
      expect.arrayContaining([
        { list_id: 123 },
        { [Op.or]: [{ hidden: false }, { hidden: null }] },
      ]),
    );
  });

  it('defaults to playable-only; video_store shows all', () => {
    const playable = visibleWatchablesWhere(123);
    const all = visibleWatchablesWhere(123, { video_store: true });
    expect(playable[Op.and].length).toBeGreaterThan(all[Op.and].length);
  });

  it('applies mood filter when provided', () => {
    const base = visibleWatchablesWhere(123);
    const filtered = visibleWatchablesWhere(123, { mood: 'comfort' });
    expect(filtered[Op.and].length).toBeGreaterThan(base[Op.and].length);
  });
});

describe('serializeSessionWrite (phase 4 §6)', () => {
  it('runs queued writers one at a time, in arrival order', async () => {
    const events = [];
    let running = 0;
    let peak = 0;
    const writer = (name) => serializeSessionWrite('lock-order-test', async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => { setImmediate(resolve); });
      events.push(name);
      running -= 1;
      return name;
    });

    const results = await Promise.all([writer('a'), writer('b'), writer('c')]);
    expect(results).toEqual(['a', 'b', 'c']);
    expect(events).toEqual(['a', 'b', 'c']);
    expect(peak).toBe(1);
  });

  it('keeps the queue usable after a rejected writer', async () => {
    const boom = serializeSessionWrite('lock-reject-test', async () => {
      throw new Error('boom');
    });
    await expect(boom).rejects.toThrow('boom');
    const ok = await serializeSessionWrite('lock-reject-test', async () => 'fine');
    expect(ok).toBe('fine');
  });
});

describe('participant secrets (phase 4 §6)', () => {
  it('generateParticipantToken returns 64 hex chars', () => {
    expect(generateParticipantToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('joinSession stores only the sha256 of the minted token', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'p1' });
    const lobbySession = {
      id: 's1',
      status: 'lobby',
      code: 'ABC123',
      expires_at: new Date(Date.now() + 60_000),
    };
    const service = new VoteSessionService({
      models: {
        VoteSession: {
          findOne: jest.fn().mockResolvedValue(lobbySession),
          // joinSession re-reads under the write lock (phase 4 §6).
          findByPk: jest.fn().mockResolvedValue(lobbySession),
        },
        VoteParticipant: { create },
      },
    });

    const out = await service.joinSession('ABC123', 'Alice');

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      display_name: 'Alice',
      token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
    expect(out.participantToken).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(out.participantToken)).toBe(create.mock.calls[0][0].token_hash);
  });

  it('joinSession caps displayName at 64 characters', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'p2' });
    const lobbySession = {
      id: 's1',
      status: 'lobby',
      code: 'ABC123',
      expires_at: new Date(Date.now() + 60_000),
    };
    const service = new VoteSessionService({
      models: {
        VoteSession: {
          findOne: jest.fn().mockResolvedValue(lobbySession),
          findByPk: jest.fn().mockResolvedValue(lobbySession),
        },
        VoteParticipant: { create },
      },
    });

    await service.joinSession('ABC123', 'x'.repeat(200));

    expect(create.mock.calls[0][0].display_name).toHaveLength(64);
  });

  it('joinSession rejects when a concurrent start moved the session on', async () => {
    const create = jest.fn();
    const service = new VoteSessionService({
      models: {
        VoteSession: {
          findOne: jest.fn().mockResolvedValue({
            id: 's1',
            status: 'lobby',
            code: 'ABC123',
            expires_at: new Date(Date.now() + 60_000),
          }),
          // The under-lock re-read sees the session a concurrent start
          // already activated: the join must not slip a participant in.
          findByPk: jest.fn().mockResolvedValue({ id: 's1', status: 'active' }),
        },
        VoteParticipant: { create },
      },
    });

    await expect(service.joinSession('ABC123', 'Alice')).rejects.toMatchObject({
      message: 'Session is no longer accepting participants',
      status: 400,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('resolveParticipant accepts a matching token and rejects everything else', async () => {
    const session = { id: 's1' };
    const service = new VoteSessionService({
      models: {
        VoteParticipant: {
          findOne: jest.fn()
            .mockResolvedValueOnce({ id: 'p1', token_hash: sha256Hex('secret') })
            .mockResolvedValueOnce({ id: 'p1', token_hash: sha256Hex('secret') })
            // A participant row from before the migration (no stored
            // hash) must never validate.
            .mockResolvedValueOnce({ id: 'p1', token_hash: null })
            .mockResolvedValueOnce(null),
        },
      },
    });

    await expect(service.resolveParticipant(session, 'p1', 'secret'))
      .resolves.toMatchObject({ id: 'p1' });
    await expect(service.resolveParticipant(session, 'p1', 'forged'))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.resolveParticipant(session, 'p1', 'secret'))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.resolveParticipant(session, 'p1', 'secret'))
      .rejects.toMatchObject({ status: 403 });
  });

  it('castVote validates the secret before any write and votes on the fresh current item', async () => {
    const participant = { id: 'p1', token_hash: sha256Hex('secret') };
    // The caller's instance is STALE (current 7); the DB has already
    // advanced to 9. The under-lock re-read is the phase 4 §6 fix.
    const staleSession = { id: 's1', status: 'active', phase: 'round1', current_watchable_id: 7 };
    const freshSession = {
      id: 's1',
      status: 'active',
      phase: 'round1',
      current_watchable_id: 9,
      finalist_ids: [],
      excluded_ids: [],
      pool_ids: [7, 9],
      winner_watchable_id: null,
      update: jest.fn().mockResolvedValue(),
      reload: jest.fn().mockResolvedValue({ id: 's1', status: 'active' }),
    };
    const findOrCreate = jest.fn().mockResolvedValue([{}, true]);
    const service = new VoteSessionService({
      models: {
        VoteParticipant: {
          findOne: jest.fn().mockResolvedValue(participant),
          findAll: jest.fn().mockResolvedValue([]),
        },
        VoteSession: { findByPk: jest.fn().mockResolvedValue(freshSession) },
        VoteCast: {
          findOrCreate,
          findAll: jest.fn().mockResolvedValue([]),
        },
      },
    });

    await service.castVote(staleSession, {
      participantId: 'p1', participantToken: 'secret', vote: 'want',
    });

    expect(findOrCreate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ watchable_id: 9 }),
    }));
  });

  it('castVote rejects a forged token with 403 before touching the DB write path', async () => {
    const service = new VoteSessionService({
      models: {
        VoteParticipant: {
          findOne: jest.fn().mockResolvedValue({ id: 'p1', token_hash: sha256Hex('real') }),
        },
        VoteSession: { findByPk: jest.fn() },
        VoteCast: { findOrCreate: jest.fn() },
      },
    });
    const session = { id: 's1', status: 'active', phase: 'round1', current_watchable_id: 7 };

    await expect(service.castVote(session, {
      participantId: 'p1', participantToken: 'forged', vote: 'want',
    })).rejects.toMatchObject({ status: 403 });
    expect(service.models.VoteSession.findByPk).not.toHaveBeenCalled();
    expect(service.models.VoteCast.findOrCreate).not.toHaveBeenCalled();
  });
});

describe('cancelSession under the write lock (phase 4 §6)', () => {
  it('re-reads status under the lock and refuses a completed session', async () => {
    const update = jest.fn().mockResolvedValue();
    const service = new VoteSessionService({
      models: {
        VoteSession: {
          findByPk: jest.fn().mockResolvedValue({
            id: 's1', status: 'complete', update,
            reload: jest.fn(),
          }),
        },
      },
    });

    await expect(service.cancelSession({ id: 's1', status: 'active' }))
      .rejects.toMatchObject({ message: 'Cannot cancel a completed session', status: 400 });
    expect(update).not.toHaveBeenCalled();
  });

  it('cancels through the locked re-read', async () => {
    const update = jest.fn().mockResolvedValue();
    const fresh = { id: 's1', status: 'active', update, reload: jest.fn().mockResolvedValue({ id: 's1', status: 'cancelled' }) };
    const service = new VoteSessionService({
      models: {
        VoteSession: { findByPk: jest.fn().mockResolvedValue(fresh) },
      },
    });

    const out = await service.cancelSession({ id: 's1', status: 'active' });
    expect(update).toHaveBeenCalledWith({ status: 'cancelled' });
    expect(out.status).toBe('cancelled');
  });
});

describe('VoteSessionService.createSession', () => {
  it('builds pool from watchables with null hidden', async () => {
    const findAll = jest.fn().mockResolvedValue([
      { id: 1 },
      { id: 2 },
    ]);
    const create = jest.fn().mockResolvedValue({ id: 99, code: 'ABCDEF' });
    const findOne = jest.fn().mockResolvedValue(null);
    const service = new VoteSessionService({
      models: {
        Watchable: { findAll },
        VoteSession: { findOne, create },
      },
    });

    await service.createSession({
      hostUserId: 1,
      listId: 555,
    });

    expect(findAll).toHaveBeenCalledWith({
      where: visibleWatchablesWhere(555),
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      pool_ids: [1, 2],
      list_id: 555,
    }));
  });

  it('subsets pool when use_list_filters and mood are set', async () => {
    const findAll = jest.fn().mockResolvedValue([{ id: 7 }]);
    const create = jest.fn().mockResolvedValue({ id: 99, code: 'ABCDEF' });
    const findOne = jest.fn().mockResolvedValue(null);
    const service = new VoteSessionService({
      models: {
        Watchable: { findAll },
        VoteSession: { findOne, create },
      },
    });

    await service.createSession({
      hostUserId: 1,
      listId: 555,
      use_list_filters: true,
      mood: 'comfort',
      genre: 'comedy',
    });

    expect(findAll).toHaveBeenCalledWith({
      where: visibleWatchablesWhere(555, { mood: 'comfort', genre: 'comedy' }),
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      pool_ids: [7],
    }));
  });

  it('subsets pool when use_list_filters and personId are set', async () => {
    const findAll = jest.fn().mockResolvedValue([{ id: 3 }]);
    const create = jest.fn().mockResolvedValue({ id: 99, code: 'ABCDEF' });
    const findOne = jest.fn().mockResolvedValue(null);
    const service = new VoteSessionService({
      models: {
        Watchable: { findAll },
        VoteSession: { findOne, create },
      },
    });

    await service.createSession({
      hostUserId: 1,
      listId: 555,
      use_list_filters: true,
      personId: 12,
    });

    expect(findAll).toHaveBeenCalledWith({
      where: visibleWatchablesWhere(555, { personId: 12 }),
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      pool_ids: [3],
    }));
  });

  it('rejects when no visible watchables exist', async () => {
    const service = new VoteSessionService({
      models: {
        Watchable: { findAll: jest.fn().mockResolvedValue([]) },
        VoteSession: { findOne: jest.fn(), create: jest.fn() },
      },
    });

    await expect(service.createSession({
      hostUserId: 1,
      listId: 123,
    })).rejects.toMatchObject({
      message: 'No watchables available for voting on this list',
      status: 400,
    });
  });

  it('rejects with filter message when filtered pool is empty', async () => {
    const service = new VoteSessionService({
      models: {
        Watchable: { findAll: jest.fn().mockResolvedValue([]) },
        VoteSession: { findOne: jest.fn(), create: jest.fn() },
      },
    });

    await expect(service.createSession({
      hostUserId: 1,
      listId: 123,
      use_list_filters: true,
      mood: 'scary',
    })).rejects.toMatchObject({
      message: 'No watchables match the selected filters for voting',
      status: 400,
    });
  });
});
